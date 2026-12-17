import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cli = path.join(root, "bin", "costslip");
const tmpRoot = path.join(root, ".tmp");
fs.mkdirSync(tmpRoot, { recursive: true });

function runCli(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cli, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (x) => (stdout += x));
    child.stderr.on("data", (x) => (stderr += x));
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, opts.timeout || 30000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function startPinStub(status = 403) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { type: status === 403 ? "permission_error" : "ok", message: status === 403 ? "FORBIDDEN" : "ok" } }));
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function makeHome(name, { settings, nexusConfig, settingsBom = false } = {}) {
  const home = fs.mkdtempSync(path.join(tmpRoot, `${name}-`));
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".nexus"), { recursive: true });
  if (settings !== undefined) {
    const body = typeof settings === "string" ? settings : JSON.stringify(settings, null, 2);
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), (settingsBom ? "\uFEFF" : "") + body);
  }
  if (nexusConfig !== undefined) {
    fs.writeFileSync(path.join(home, ".nexus", "config.json"), JSON.stringify(nexusConfig, null, 2));
  }
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  // stub nexus: key export, auto --providers fireworks, claude on (adds apiKeyHelper)
  fs.writeFileSync(path.join(bin, "nexus"), `#!/bin/sh
case "$1 $2" in
  "key export") echo fake-key ;;
  "auto --providers") node -e 'const fs=require("fs"),p=process.env.HOME+"/.nexus/config.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));j.auto={providers:["fireworks"]};fs.writeFileSync(p,JSON.stringify(j))' ;;
  "auto --json") echo '{"providers":["fireworks"],"fireworksOnly":true}' ;;
  "claude on") node -e 'const fs=require("fs"),p=process.env.HOME+"/.claude/settings.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));j.apiKeyHelper="echo fake-key";fs.writeFileSync(p,JSON.stringify(j,null,2))' ;;
  *) echo "stub nexus: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  // stub claude: "Not logged in" unless settings.json has apiKeyHelper; MODE env can force pin403
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh
node -e '
const fs=require("fs");
const s=JSON.parse(fs.readFileSync(process.env.HOME+"/.claude/settings.json","utf8"));
if (process.env.STUB_CLAUDE_MODE === "pin403") { console.error("403 FORBIDDEN model not included"); process.exit(1); }
if (!s.apiKeyHelper) { console.error("Not logged in · Please run /login"); process.exit(1); }
console.log(JSON.stringify({type:"result",is_error:false,result:"pong",duration_ms:12,modelUsage:{"auto":{}}}));
'
`, { mode: 0o755 });
  return { home, bin };
}

async function runDoctor(home, bin, port, args = []) {
  const r = await runCli(["doctor", "--json", ...args], {
    cwd: home,
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_API_BASE: `http://127.0.0.1:${port}` },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
}

const goodSettings = { model: "auto[1m]", apiKeyHelper: "echo fake-key", env: { ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "" } };
const goodNexus = { auto: { providers: ["fireworks"] } };

test("doctor passes on healthy temp HOME (all checks ok/warn)", async () => {
  const stub = await startPinStub(403);
  const { home, bin } = makeHome("healthy", { settings: goodSettings, nexusConfig: goodNexus });
  const r = await runDoctor(home, bin, stub.port);
  stub.server.close();
  assert.equal(r.status, 0, r.err + r.out);
  assert.equal(r.json.ok, true);
  const byId = Object.fromEntries(r.json.checks.map((c) => [c.id, c]));
  assert.equal(byId["settings-json"].status, "ok");
  assert.equal(byId["auth-setup"].status, "ok");
  assert.equal(byId["open-only"].status, "ok");
  assert.equal(byId["pin-model-403"].status, "ok");
  assert.equal(byId["headless-turn"].status, "ok");
  assert.equal(byId["tty"].status, "warn"); // tests run without TTY
  assert.match(byId["headless-turn"].detail, /pong/);
});

test("doctor detects BOM settings.json and --fix strips it with backup (undoable)", async () => {
  const stub = await startPinStub(403);
  const { home, bin } = makeHome("bom", { settings: goodSettings, nexusConfig: goodNexus, settingsBom: true });
  const before = await runDoctor(home, bin, stub.port);
  assert.equal(before.status, 1);
  const c = before.json.checks.find((x) => x.id === "settings-json");
  assert.equal(c.status, "fail");
  assert.match(c.detail, /BOM/i);
  const fixed = await runDoctor(home, bin, stub.port, ["--fix"]);
  stub.server.close();
  assert.equal(fixed.status, 0, fixed.out);
  const raw = fs.readFileSync(path.join(home, ".claude", "settings.json"));
  assert.notDeepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const fix = fixed.json.fixes.find((f) => f.id === "settings-bom");
  assert.equal(fix.ok, true);
  assert.ok(fs.existsSync(fix.backup));
  assert.match(fix.undo, /^cp /);
});

test("doctor detects 'Not logged in' even when setup looks ✓, and --fix applies key helper with backup", async () => {
  const stub = await startPinStub(403);
  const looksOkButBroken = {
    model: "auto[1m]",
    env: { ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference", ANTHROPIC_CUSTOM_HEADERS: "x-nexus-providers: fireworks" },
  };
  const { home, bin } = makeHome("notloggedin", { settings: looksOkButBroken, nexusConfig: goodNexus });
  const before = await runDoctor(home, bin, stub.port);
  assert.equal(before.status, 1);
  const byId = Object.fromEntries(before.json.checks.map((c) => [c.id, c]));
  assert.equal(byId["settings-json"].status, "ok");
  assert.equal(byId["auth-setup"].status, "fail");
  assert.equal(byId["headless-turn"].status, "fail");
  assert.match(byId["headless-turn"].detail, /Not logged in/);
  const fixed = await runDoctor(home, bin, stub.port, ["--fix"]);
  stub.server.close();
  assert.equal(fixed.status, 0, fixed.out);
  const fix = fixed.json.fixes.find((f) => f.id === "auth-setup");
  assert.equal(fix.ok, true);
  assert.ok(fix.backup && fs.existsSync(fix.backup));
  const after = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.ok(after.apiKeyHelper);
  // original backup still has no helper
  const bak = JSON.parse(fs.readFileSync(fix.backup, "utf8"));
  assert.equal(bak.apiKeyHelper, undefined);
});

test("doctor detects open-only off, --fix restores it; pin 200 is a failure", async () => {
  const stub403 = await startPinStub(403);
  const { home, bin } = makeHome("openonly", { settings: goodSettings, nexusConfig: { auto: { providers: null } } });
  const before = await runDoctor(home, bin, stub403.port);
  const byId = Object.fromEntries(before.json.checks.map((c) => [c.id, c]));
  assert.equal(byId["open-only"].status, "fail");
  const fixed = await runDoctor(home, bin, stub403.port, ["--fix"]);
  stub403.server.close();
  assert.equal(fixed.status, 0, fixed.out);
  assert.ok(fixed.json.fixes.some((f) => f.id === "open-only" && f.ok));
  const cfg = JSON.parse(fs.readFileSync(path.join(home, ".nexus", "config.json"), "utf8"));
  assert.deepEqual(cfg.auto.providers, ["fireworks"]);

  const stub200 = await startPinStub(200);
  const pin = await runDoctor(home, bin, stub200.port);
  stub200.server.close();
  assert.equal(pin.status, 1);
  assert.equal(pin.json.checks.find((c) => c.id === "pin-model-403").status, "fail");
});

test("doctor reports pinned-model 403 in headless turn output as failure", async () => {
  const stub = await startPinStub(403);
  const { home, bin } = makeHome("turn403", { settings: goodSettings, nexusConfig: goodNexus });
  const r = await runCli(["doctor", "--json"], {
    cwd: home,
    timeout: 30000,
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_API_BASE: `http://127.0.0.1:${stub.port}`, STUB_CLAUDE_MODE: "pin403" },
  });
  stub.server.close();
  assert.equal(r.status, 1);
  const j = JSON.parse(r.stdout);
  const ht = j.checks.find((c) => c.id === "headless-turn");
  assert.equal(ht.status, "fail");
  assert.match(ht.detail, /403/);
});

test("doctor --fix records a receipt for the proxied headless turn and --restore undoes fixes", async () => {
  const stub = await startPinStub(403);
  const { home, bin } = makeHome("restore", { settings: goodSettings, nexusConfig: goodNexus, settingsBom: true });
  const fixed = await runDoctor(home, bin, stub.port, ["--fix"]);
  assert.equal(fixed.status, 0, fixed.out);
  const ht = fixed.json.checks.find((c) => c.id === "headless-turn");
  assert.equal(ht.status, "ok");
  assert.ok(ht.receipt && fs.existsSync(path.join(home, ht.receipt)), "turn receipt exists in cwd/.costslip/sessions");
  assert.equal(typeof ht.cost, "number");

  // restore puts the BOM settings.json back exactly
  const rest = await runCli(["doctor", "--restore", "--json"], { cwd: home, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(rest.status, 0, rest.stderr);
  const rj = JSON.parse(rest.stdout);
  assert.ok(rj.restored.length >= 1);
  const raw = fs.readFileSync(path.join(home, ".claude", "settings.json"));
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  // second restore: nothing left
  const rest2 = await runCli(["doctor", "--restore", "--json"], { cwd: home, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(JSON.parse(rest2.stdout).restored.length, 0);
  stub.server.close();
});
