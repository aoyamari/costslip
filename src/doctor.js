// costslip doctor [--fix] [--restore] [--json]
// Static config checks + one real headless turn through Nexus Auto, routed through the passive proxy
// so the turn's cost lands in a receipt.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { redactText } from "./redact.js";
import { startProxy } from "./proxy.js";
import { createSession, addRequest, finishSession, writeReceipt } from "./session.js";

const apiBase = () => process.env.COSTSLIP_API_BASE || "https://api.fireworks.ai";
const PINNED_MODEL = "glm-5p3";

const settingsPath = (home) => path.join(home, ".claude", "settings.json");
const nexusConfigPath = (home) => path.join(home, ".nexus", "config.json");
const backupDir = (home) => path.join(home, ".costslip", "backups");
const manifestPath = (home) => path.join(backupDir(home), "last-fix.json");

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
  if (!s.exists) return { id: "settings-json", status: "fail", detail: `${s.path} not found`, fixable: true, fix: "settings-reset" };
  if (s.hasBom) return { id: "settings-json", status: "fail", detail: "settings.json starts with a UTF-8 BOM — Claude Code rejects it (nexus-cli #73)", fixable: true, fix: "settings-bom" };
  if (s.parseError) return { id: "settings-json", status: "fail", detail: `settings.json is not valid JSON: ${redactText(s.parseError)}`, fixable: true, fix: "settings-reset" };
  return { id: "settings-json", status: "ok", detail: "valid JSON, no BOM" };
}

function checkAuthSetup(home) {
  const s = readSettings(home);
  if (!s.exists || !s.json) return { id: "auth-setup", status: "fail", detail: "settings.json missing/unreadable; run `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`", fixable: true, fix: "settings-reset" };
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

function checkModelPin(home) {
  const s = readSettings(home);
  if (!s.exists || !s.json) return { id: "model-pin", status: "warn", detail: "settings.json unreadable — cannot inspect model" };
  const model = s.json.model || s.json.env?.ANTHROPIC_MODEL || null;
  if (!model) return { id: "model-pin", status: "ok", detail: "no pinned model (default)" };
  if (/^auto/i.test(String(model))) return { id: "model-pin", status: "ok", detail: `model ${model} (auto)` };
  return { id: "model-pin", status: "fail", detail: `model pinned to "${model}" — open-only rejects pinned models with 403; use auto[1m]`, fixable: true, fix: "model-pin" };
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

async function checkHeadlessTurn(home) {
  const args = ["-p", "Reply with exactly: pong", "--output-format", "json"];
  let proxy = null;
  let settingsFile = null;
  let saw403 = null;
  let childRef = null;
  const session = createSession({ command: ["claude", ...args], cwd: process.cwd() });
  try {
    proxy = await startProxy({
      onRecord: (rec) => {
        addRequest(session, rec);
        if (rec.status === 403 && !saw403) {
          saw403 = rec;
          // Claude Code retries 403 for a long time; stop early, the cause is clear.
          try { childRef?.kill("SIGTERM"); } catch {}
        }
      },
    });
  } catch (e) {
    process.stderr.write(`costslip doctor: warning: proxy failed to start (${e.message}); headless turn will not be metered\n`);
  }
  if (proxy) {
    session.proxy = { host: "127.0.0.1", port: proxy.port };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-doctor-"));
    settingsFile = path.join(tmpDir, "settings.json");
    fs.writeFileSync(settingsFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.port}/inference` } }), { mode: 0o600 });
    args.push("--settings", settingsFile);
  }
  // async spawn: the proxy runs in this same process and must keep serving the stream
  const r = await new Promise((resolve) => {
    let stdout = "", stderr = "";
    const child = spawn("claude", args, {
      cwd: os.tmpdir(),
      env: { ...process.env, HOME: home, NEXUS_CLAUDE_KEY_HELPER: process.env.NEXUS_CLAUDE_KEY_HELPER || "always" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch {} }, 90000);
    childRef = child;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => { clearTimeout(timer); resolve({ status: null, stdout, stderr, error: e }); });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (timedOut) resolve({ status, stdout, stderr, error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) });
      else resolve({ status, stdout, stderr });
    });
  });
  if (proxy) await proxy.close();
  if (settingsFile) { try { fs.rmSync(path.dirname(settingsFile), { recursive: true, force: true }); } catch {} }
  finishSession(session, { exitCode: r.status ?? 1 });
  const receiptPath = writeReceipt(session, process.cwd());
  const meta = { cost: session.totals.serverCost, requests: session.totals.requests, receipt: path.relative(process.cwd(), receiptPath) };

  const out = (r.stdout || "").trim();
  const err = redactText((r.stderr || "").trim());
  const combined = out + "\n" + err;
  if (r.error) {
    if (r.error.code === "ENOENT") return { id: "headless-turn", status: "fail", detail: "claude binary not found in PATH", ...meta };
    if (r.error.code === "ETIMEDOUT") return { id: "headless-turn", status: "fail", detail: "headless turn timed out after 90s", ...meta };
    return { id: "headless-turn", status: "fail", detail: `failed to run claude: ${redactText(r.error.message)}`, ...meta };
  }
  if (/Not logged in/i.test(combined)) {
    return { id: "headless-turn", status: "fail", detail: "Claude Code says 'Not logged in · Please run /login' even though setup looks ✓ (no Claude login + no key helper, F-11)", fixable: true, fix: "auth-setup", ...meta };
  }
  if (saw403 || (/\b403\b|FORBIDDEN/i.test(combined) && /model|plan/i.test(combined))) {
    const s = readSettings(home);
    const model = s.json?.model || s.json?.env?.ANTHROPIC_MODEL;
    const pinned = model && !/^auto/i.test(String(model));
    return {
      id: "headless-turn", status: "fail",
      detail: `headless turn hit 403 (pinned model${pinned ? ` "${model}"` : ""}): ${saw403 ? "proxy saw HTTP 403 permission_error" : redactText(combined.slice(0, 200))}`,
      fixable: !!pinned, fix: pinned ? "model-pin" : undefined, ...meta,
    };
  }
  let parsed = null;
  for (const line of out.split("\n").reverse()) {
    try { parsed = JSON.parse(line); break; } catch {}
  }
  if (r.status !== 0 || !parsed || parsed.is_error) {
    return { id: "headless-turn", status: "fail", detail: `headless turn failed (exit ${r.status}): ${redactText((combined || "no output").slice(0, 240))}`, ...meta };
  }
  const result = typeof parsed.result === "string" ? parsed.result.trim() : "";
  const models = parsed.modelUsage ? Object.keys(parsed.modelUsage).join(",") : "";
  const note = /unrecognized_model/.test(err) ? " (benign unrecognized_model warning on stderr)" : "";
  return {
    id: "headless-turn", status: "ok",
    detail: `exit 0, reply ${JSON.stringify(result.slice(0, 60))}${models ? `, model ${models}` : ""}, ${parsed.duration_ms ?? "?"} ms, cost $${session.totals.serverCost.toFixed(8)} (${session.totals.requests} req)${note}`,
    ...meta,
  };
}

function runNexusClaudeOn(home) {
  return spawnSync("nexus", ["claude", "on"], {
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, HOME: home, NEXUS_CLAUDE_KEY_HELPER: "always" },
  });
}

function applyFix(home, fixId) {
  if (fixId === "settings-bom") {
    const p = settingsPath(home);
    if (!fs.existsSync(p)) return { id: fixId, ok: false, detail: "settings.json not found; use settings-reset first" };
    const bak = backupFile(home, p);
    const raw = fs.readFileSync(p);
    const stripped = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? raw.subarray(3) : raw;
    fs.writeFileSync(p, stripped);
    return { id: fixId, ok: true, detail: "stripped UTF-8 BOM from settings.json", backup: bak, original: p, undo: `cp "${bak}" "${p}"` };
  }
  if (fixId === "auth-setup" || fixId === "settings-reset") {
    const p = settingsPath(home);
    const bak = backupFile(home, p);
    if (fixId === "settings-reset" && fs.existsSync(p)) fs.rmSync(p);
    const r = runNexusClaudeOn(home);
    if (r.error) return { id: fixId, ok: false, detail: `nexus not runnable: ${redactText(r.error.message)}` };
    if (r.status !== 0) return { id: fixId, ok: false, detail: `nexus claude on failed (exit ${r.status}): ${redactText((r.stderr || r.stdout || "").slice(0, 200))}` };
    // Fallback: if nexus still did not write an apiKeyHelper (e.g. it fell back to a plaintext
    // header), add one that calls nexus's own stored-key export.
    let helperNote = "";
    try {
      const sj = JSON.parse(fs.readFileSync(p, "utf8"));
      if (!sj.apiKeyHelper) {
        const absNexus = spawnSync("/bin/sh", ["-c", "command -v nexus"], { encoding: "utf8", env: process.env }).stdout.trim();
        if (absNexus) {
          sj.apiKeyHelper = `${absNexus} key export --stored-only`;
          fs.writeFileSync(p, JSON.stringify(sj, null, 2) + "\n");
          helperNote = ` (added apiKeyHelper fallback: ${absNexus} key export --stored-only)`;
        } else {
          helperNote = " (apiKeyHelper still missing: nexus not in PATH)";
        }
      }
    } catch {}
    return {
      id: fixId, ok: true,
      detail: (fixId === "settings-reset" ? "backed up and regenerated settings.json via `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`" : "ran `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`") + helperNote,
      backup: bak, original: p,
      undo: bak ? `cp "${bak}" "${p}"` : "re-run nexus claude on",
    };
  }
  if (fixId === "model-pin") {
    const p = settingsPath(home);
    if (!fs.existsSync(p)) return { id: fixId, ok: false, detail: "settings.json not found" };
    const bak = backupFile(home, p);
    let j;
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return { id: fixId, ok: false, detail: `settings.json invalid: ${e.message}` }; }
    j.model = "auto[1m]";
    if (j.env && "ANTHROPIC_MODEL" in j.env) delete j.env.ANTHROPIC_MODEL;
    fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
    return { id: fixId, ok: true, detail: "set model to auto[1m] in settings.json", backup: bak, original: p, undo: `cp "${bak}" "${p}"` };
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
    return { id: fixId, ok: true, detail: "ran `nexus auto --providers fireworks`", backup: bak, original: p, undo: "nexus auto --reset (or restore backup config.json)" };
  }
  return { id: fixId, ok: false, detail: `unknown fix ${fixId}` };
}

function restoreBackups(home) {
  const mp = manifestPath(home);
  if (!fs.existsSync(mp)) return { restored: [], detail: "no --fix backups to restore" };
  let m;
  try { m = JSON.parse(fs.readFileSync(mp, "utf8")); } catch (e) { return { restored: [], detail: `manifest unreadable: ${redactText(e.message)}` }; }
  const restored = [];
  for (const entry of [...(m.entries || [])].reverse()) {
    if (entry.backup && entry.original && fs.existsSync(entry.backup)) {
      fs.copyFileSync(entry.backup, entry.original);
      restored.push({ original: entry.original, backup: entry.backup });
    }
  }
  fs.renameSync(mp, mp.replace(/\.json$/, `.restored-${Date.now()}.json`));
  return { restored, detail: restored.length ? `restored ${restored.length} file(s)` : "backup files missing" };
}

async function runChecks(home) {
  const checks = [];
  checks.push(checkSettingsJson(home));
  checks.push(checkAuthSetup(home));
  checks.push(checkModelPin(home));
  checks.push(checkOpenOnly(home));
  checks.push(checkTty());
  checks.push(await checkPinned403(home));
  checks.push(await checkHeadlessTurn(home));
  return checks;
}

export async function doctor(argv = [], { home = process.env.HOME } = {}) {
  let fix = false, json = false, restore = false;
  for (const a of argv) {
    if (a === "--fix") fix = true;
    else if (a === "--json") json = true;
    else if (a === "--restore") restore = true;
    else throw new Error(`unknown option for doctor: ${a} (use: costslip doctor [--fix] [--restore] [--json])`);
  }
  if (restore) {
    const r = restoreBackups(home);
    const result = { home, restored: r.restored, detail: r.detail };
    if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else {
      process.stdout.write(`costslip doctor --restore (HOME=${home})\n`);
      for (const x of r.restored) process.stdout.write(`  restored ${x.original} from ${x.backup}\n`);
      process.stdout.write(`${r.detail}\n`);
    }
    return 0;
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
    if (fixes.length) {
      const entries = fixes.filter((f) => f.ok && f.backup && f.original).map((f) => ({ original: f.original, backup: f.backup }));
      if (entries.length) {
        fs.mkdirSync(backupDir(home), { recursive: true });
        fs.writeFileSync(manifestPath(home), JSON.stringify({ createdAt: new Date().toISOString(), entries }, null, 2) + "\n");
      }
      checks = await runChecks(home);
    }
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
