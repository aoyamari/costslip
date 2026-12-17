// costslip doctor [--fix] [--json]
// Runs static config checks + one real headless turn through Nexus Auto.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { redactText } from "./redact.js";

const apiBase = () => process.env.COSTSLIP_API_BASE || "https://api.fireworks.ai";
const PINNED_MODEL = "glm-5p3";

const settingsPath = (home) => path.join(home, ".claude", "settings.json");
const nexusConfigPath = (home) => path.join(home, ".nexus", "config.json");
const backupDir = (home) => path.join(home, ".costslip", "backups");

function backupFile(home, file) {
  if (!fs.existsSync(file)) return null;
  const dir = backupDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dst = path.join(dir, `${path.basename(file)}.${stamp}.bak`);
  fs.copyFileSync(file, dst);
  return dst;
}

function readSettings(home) {
  const p = settingsPath(home);
  if (!fs.existsSync(p)) return { exists: false, path: p };
  const raw = fs.readFileSync(p);
  const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  const text = (hasBom ? raw.subarray(3) : raw).toString("utf8");
  try {
    return { exists: true, path: p, raw, hasBom, json: JSON.parse(text), parseError: null };
  } catch (e) {
    return { exists: true, path: p, raw, hasBom, json: null, parseError: e.message };
  }
}

function getKey(home, settings) {
  try {
    if (settings?.json?.apiKeyHelper) {
      const r = spawnSync("/bin/sh", ["-c", settings.json.apiKeyHelper], { encoding: "utf8", timeout: 15000, env: process.env });
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  } catch {}
  try {
    const r = spawnSync("nexus", ["key", "export"], { encoding: "utf8", timeout: 15000, env: { ...process.env, HOME: home } });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {}
  return null;
}

function checkSettingsJson(home) {
  const s = readSettings(home);
  if (!s.exists) return { id: "settings-json", status: "fail", detail: `${s.path} not found`, fixable: true, fix: "settings-bom" };
  if (s.hasBom) return { id: "settings-json", status: "fail", detail: "settings.json starts with a UTF-8 BOM — Claude Code rejects it (nexus-cli #73)", fixable: true, fix: "settings-bom" };
  if (s.parseError) return { id: "settings-json", status: "fail", detail: `settings.json is not valid JSON: ${redactText(s.parseError)}`, fixable: false };
  return { id: "settings-json", status: "ok", detail: "valid JSON, no BOM" };
}

function checkAuthSetup(home) {
  const s = readSettings(home);
  if (!s.exists || !s.json) return { id: "auth-setup", status: "fail", detail: "settings.json missing/unreadable; run `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`", fixable: true, fix: "auth-setup" };
  const env = s.json.env || {};
  const baseUrl = env.ANTHROPIC_BASE_URL || "";
  const hasHelper = !!s.json.apiKeyHelper;
  const hasPlainKey = !!env.ANTHROPIC_API_KEY || !!env.ANTHROPIC_AUTH_TOKEN;
  const problems = [];
  if (!baseUrl) problems.push("ANTHROPIC_BASE_URL missing");
  if (!hasHelper) problems.push("apiKeyHelper missing (setup may print ✓ yet Claude Code refuses: 'Not logged in' without a Claude login, F-11)");
  if (hasPlainKey) problems.push("plaintext key in env (ANTHROPIC_API_KEY/AUTH_TOKEN)");
  if (problems.length) {
    const fixable = !baseUrl || !hasHelper;
    return { id: "auth-setup", status: "fail", detail: problems.join("; "), fixable, fix: fixable ? "auth-setup" : undefined };
  }
  return { id: "auth-setup", status: "ok", detail: `base URL ${baseUrl}; apiKeyHelper configured; model ${s.json.model || "(default)"}` };
}

function checkOpenOnly(home) {
  const p = nexusConfigPath(home);
  if (!fs.existsSync(p)) return { id: "open-only", status: "fail", detail: ".nexus/config.json not found (Nexus not set up in this HOME?)", fixable: false };
  let j;
  try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return { id: "open-only", status: "fail", detail: `cannot parse .nexus/config.json: ${redactText(e.message)}`, fixable: false }; }
  const provs = j?.auto?.providers;
  if (Array.isArray(provs) && provs.includes("fireworks") && provs.length === 1) {
    return { id: "open-only", status: "ok", detail: "Providers: fireworks (open-only active)" };
  }
  return { id: "open-only", status: "fail", detail: `open-only NOT active (auto.providers=${JSON.stringify(provs ?? null)})`, fixable: true, fix: "open-only" };
}

function checkTty() {
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  return tty
    ? { id: "tty", status: "ok", detail: "interactive TTY available" }
    : { id: "tty", status: "warn", detail: "no TTY (headless): interactive /login impossible; headless turn still tested with key helper" };
}

async function checkPinned403(home) {
  const s = readSettings(home);
  const key = getKey(home, s);
  if (!key) return { id: "pin-model-403", status: "warn", detail: "no API key available (apiKeyHelper / nexus key export) — pinned-model check skipped" };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    const r = await fetch(`${apiBase()}/inference/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: PINNED_MODEL, max_tokens: 8, messages: [{ role: "user", content: "hi" }] }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (r.status === 403) return { id: "pin-model-403", status: "ok", detail: `pinned model ${PINNED_MODEL} rejected with 403 (expected on Nexus open-only)` };
    if (r.status === 200) return { id: "pin-model-403", status: "fail", detail: `pinned model ${PINNED_MODEL} was ACCEPTED (200) — open-only not enforced` };
    return { id: "pin-model-403", status: "warn", detail: `pinned model ${PINNED_MODEL} returned HTTP ${r.status} (expected 403)` };
  } catch (e) {
    return { id: "pin-model-403", status: "warn", detail: `request failed: ${redactText(e.message)}` };
  }
}

function checkHeadlessTurn(home) {
  const args = ["-p", "Reply with exactly: pong", "--output-format", "json"];
  const r = spawnSync("claude", args, {
    encoding: "utf8",
    timeout: 90000,
    cwd: os.tmpdir(),
    env: { ...process.env, HOME: home, NEXUS_CLAUDE_KEY_HELPER: process.env.NEXUS_CLAUDE_KEY_HELPER || "always" },
  });
  const out = (r.stdout || "").trim();
  const err = redactText((r.stderr || "").trim());
  const combined = out + "\n" + err;
  if (r.error) {
    if (r.error.code === "ENOENT") return { id: "headless-turn", status: "fail", detail: "claude binary not found in PATH" };
    if (r.error.code === "ETIMEDOUT") return { id: "headless-turn", status: "fail", detail: "headless turn timed out after 90s" };
    return { id: "headless-turn", status: "fail", detail: `failed to run claude: ${redactText(r.error.message)}` };
  }
  if (/Not logged in/i.test(combined)) {
    return { id: "headless-turn", status: "fail", detail: "Claude Code says 'Not logged in · Please run /login' even though setup looks ✓ (no Claude login + no key helper, F-11)", fixable: true, fix: "auth-setup" };
  }
  if (/\b403\b|FORBIDDEN/i.test(combined) && /model|plan/i.test(combined)) {
    return { id: "headless-turn", status: "fail", detail: `headless turn hit 403 (pinned model?): ${redactText(combined.slice(0, 200))}` };
  }
  let parsed = null;
  for (const line of out.split("\n").reverse()) {
    try { parsed = JSON.parse(line); break; } catch {}
  }
  if (r.status !== 0 || !parsed || parsed.is_error) {
    return { id: "headless-turn", status: "fail", detail: `headless turn failed (exit ${r.status}): ${redactText((combined || "no output").slice(0, 240))}` };
  }
  const result = typeof parsed.result === "string" ? parsed.result.trim() : "";
  const models = parsed.modelUsage ? Object.keys(parsed.modelUsage).join(",") : "";
  const note = /unrecognized_model/.test(err) ? " (benign unrecognized_model warning on stderr)" : "";
  return { id: "headless-turn", status: "ok", detail: `exit 0, reply ${JSON.stringify(result.slice(0, 60))}${models ? `, model ${models}` : ""}, ${parsed.duration_ms ?? "?"} ms${note}` };
}

function applyFix(home, fixId) {
  if (fixId === "settings-bom") {
    const p = settingsPath(home);
    if (!fs.existsSync(p)) return { id: fixId, ok: false, detail: "settings.json not found; run nexus claude on first" };
    const bak = backupFile(home, p);
    const raw = fs.readFileSync(p);
    const stripped = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? raw.subarray(3) : raw;
    fs.writeFileSync(p, stripped);
    return { id: fixId, ok: true, detail: "stripped UTF-8 BOM from settings.json", backup: bak, undo: `cp "${bak}" "${p}"` };
  }
  if (fixId === "auth-setup") {
    const p = settingsPath(home);
    const bak = backupFile(home, p);
    const r = spawnSync("nexus", ["claude", "on"], {
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, HOME: home, NEXUS_CLAUDE_KEY_HELPER: "always" },
    });
    if (r.error) return { id: fixId, ok: false, detail: `nexus not runnable: ${redactText(r.error.message)}` };
    if (r.status !== 0) return { id: fixId, ok: false, detail: `nexus claude on failed (exit ${r.status}): ${redactText((r.stderr || r.stdout || "").slice(0, 200))}` };
    return { id: fixId, ok: true, detail: "ran `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`", backup: bak, undo: bak ? `cp "${bak}" "${p}"` : "re-run nexus claude on" };
  }
  if (fixId === "open-only") {
    const p = nexusConfigPath(home);
    const bak = backupFile(home, p);
    const r = spawnSync("nexus", ["auto", "--providers", "fireworks"], {
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, HOME: home },
    });
    if (r.error) return { id: fixId, ok: false, detail: `nexus not runnable: ${redactText(r.error.message)}` };
    if (r.status !== 0) return { id: fixId, ok: false, detail: `nexus auto failed (exit ${r.status}): ${redactText((r.stderr || r.stdout || "").slice(0, 200))}` };
    return { id: fixId, ok: true, detail: "ran `nexus auto --providers fireworks`", backup: bak, undo: "nexus auto --reset (or restore backup config.json)" };
  }
  return { id: fixId, ok: false, detail: `unknown fix ${fixId}` };
}

async function runChecks(home) {
  const checks = [];
  checks.push(checkSettingsJson(home));
  checks.push(checkAuthSetup(home));
  checks.push(checkOpenOnly(home));
  checks.push(checkTty());
  checks.push(await checkPinned403(home));
  checks.push(checkHeadlessTurn(home));
  return checks;
}

export async function doctor(argv = [], { home = process.env.HOME } = {}) {
  let fix = false, json = false;
  for (const a of argv) {
    if (a === "--fix") fix = true;
    else if (a === "--json") json = true;
    else throw new Error(`unknown option for doctor: ${a} (use: costslip doctor [--fix] [--json])`);
  }
  let checks = await runChecks(home);
  const fixes = [];
  if (fix) {
    const seen = new Set();
    for (const c of checks) {
      if (c.status === "fail" && c.fixable && c.fix && !seen.has(c.fix)) {
        seen.add(c.fix);
        fixes.push(applyFix(home, c.fix));
      }
    }
    if (fixes.length) checks = await runChecks(home);
  }
  const ok = checks.every((c) => c.status !== "fail");
  const result = { home, ok, checks, fixes };
  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    const icon = { ok: "✓", fail: "✗", warn: "!", skip: "-" };
    process.stdout.write(`costslip doctor (HOME=${home})\n`);
    for (const c of checks) process.stdout.write(`  ${icon[c.status] || "?"} ${c.id}: ${c.detail}\n`);
    for (const f of fixes) process.stdout.write(`  fix ${f.id}: ${f.ok ? "applied" : "FAILED"} — ${f.detail}${f.backup ? ` (backup: ${f.backup})` : ""}${f.undo ? `\n      undo: ${f.undo}` : ""}\n`);
    process.stdout.write(ok ? "Result: OK\n" : "Result: FAILED\n");
  }
  return ok ? 0 : 1;
}
