import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cli = path.join(root, "bin", "costslip");

function runCli(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cli, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    let timer = opts.timeout ? setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, opts.timeout) : null;
    child.on("close", (status) => { if (timer) clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function startFakeUpstream(costPerRequest, { failSummary = false } = {}) {
  return new Promise((resolve) => {
    let n = 0;
    const server = http.createServer((req, res) => {
      n++;
      if (req.method === "HEAD") { res.writeHead(404); res.end(); return; }
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (failSummary && /Write one short paragraph/.test(body)) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { type: "api_error", message: "summary upstream down" } }));
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "x-firerouter-served-model": "fake-served-model",
          "x-firerouter-trace-id": `trace-${n}`,
        });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { model: "fake-served-model", usage: { input_tokens: 10, output_tokens: 1 } } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Fake summary paragraph." } })}\n\n`);
        res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { input_tokens: 10, output_tokens: 5, cost: costPerRequest, cost_details: { output: costPerRequest } }, delta: { stop_reason: "end_turn" } })}\n\n`);
        res.end("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, count: () => n }));
  });
}

function makeFakeClaude(dir, { requests = 1, sleepMs = 0 } = {}) {
  const script = `const fs = require("node:fs");
const args = process.argv.slice(2);
const si = args.indexOf("--settings");
if (si < 0) { if (process.env.STUB_DIRECT_OK === "1") { console.log("direct claude ok"); process.exit(0); } console.error("no --settings passed"); process.exit(9); }
const s = JSON.parse(fs.readFileSync(args[si + 1], "utf8"));
const base = s.env.ANTHROPIC_BASE_URL;
(async () => {
for (let i = 0; i < ${requests}; i++) {
  const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await r.text();
}
if (${sleepMs}) await new Promise(r => setTimeout(r, ${sleepMs}));
console.log("fake claude done");
})();
`;
  const js = path.join(dir, "fake-claude.cjs");
  fs.writeFileSync(js, script);
  const p = path.join(dir, "claude");
  fs.writeFileSync(p, "#!/bin/sh\nexec node \"" + js + "\" \"$@\"\n", { mode: 0o755 });
  return p;
}

test("run records request, cost, served model, trace-id and writes receipt", async () => {
  const up = await startFakeUpstream(0.002);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-run-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1 });
  const r = await runCli(["run", "--budget", "1", "--", "claude", "-p", "hi"], {
    cwd: work,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_UPSTREAM_HOST: "127.0.0.1", COSTSLIP_UPSTREAM_PORT: String(up.port) },
  });
  up.server.close();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fake claude done/);
  assert.match(r.stderr, /deepseek|fake-served-model/);
  assert.match(r.stderr, /fake-served-model/);
  assert.match(r.stderr, /trace-1/);
  assert.match(r.stderr, /\$0\.00200000/);
  const dir = path.join(work, ".costslip", "sessions");
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8"));
  assert.equal(rec.requests.length, 1);
  assert.equal(rec.requests[0].servedModel, "fake-served-model");
  assert.equal(rec.requests[0].traceId, "trace-1");
  assert.equal(rec.requests[0].costSource, "server");
  assert.equal(rec.requests[0].cost, 0.002);
  assert.equal(rec.totals.serverCost, 0.002);
  assert.equal(rec.totals.exceeded, false);
  assert.equal(rec.exitCode, 0);
  // settings temp file cleaned up
  assert.ok(!r.stderr.includes("settings-"));
});

test("--budget stops claude when total server cost exceeds limit and records excess", async () => {
  const up = await startFakeUpstream(0.002);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-run-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1, sleepMs: 30000 });
  const t0 = Date.now();
  const r = await runCli(["run", "--budget", "0.001", "--", "claude", "-p", "hi"], {
    cwd: work,
    timeout: 15000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_UPSTREAM_HOST: "127.0.0.1", COSTSLIP_UPSTREAM_PORT: String(up.port) },
  });
  up.server.close();
  assert.ok(Date.now() - t0 < 12000, "claude should be killed promptly");
  assert.match(r.stderr, /budget \$0\.001 exceeded/i);
  assert.match(r.stderr, /EXCEEDED by \$0\.00100000/);
  const dir = path.join(work, ".costslip", "sessions");
  const rec = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8"));
  assert.equal(rec.killedByBudget, true);
  assert.equal(rec.totals.exceeded, true);
  assert.equal(rec.totals.excess, 0.001);
  assert.equal(rec.totals.serverCost, 0.002);
  assert.notEqual(r.status, 0);
});

test("run fails cleanly on missing -- command", async () => {
  const r = await runCli(["run", "--budget", "1"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /missing `--`/);
});

test("fail-open: proxy listen failure runs command directly with warning, no metering", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-failopen-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1 });
  const r = await runCli(["run", "--", "claude", "-p", "hi"], {
    cwd: work,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_FORCE_PROXY_FAIL: "1", STUB_DIRECT_OK: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /direct claude ok/);
  assert.match(r.stderr, /proxy failed to start/);
  assert.match(r.stderr, /running command directly without metering/);
  const dir = path.join(work, ".costslip", "sessions");
  const rec = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8"));
  assert.equal(rec.requests.length, 0);
  assert.equal(rec.totals.serverCost, 0);
  assert.equal(rec.proxy, null);
});

test("run forwards SIGTERM to child, waits for exit, and still writes receipt", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-sig-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  // child that traps SIGTERM and exits 0 after writing marker
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh
trap 'echo caught > child-sig.txt; exit 0' TERM INT
echo ready > child-ready.txt
while true; do sleep 0.1; done
`, { mode: 0o755 });
  const child = spawn(cli, ["run", "--", "claude", "-p", "x"], {
    cwd: work, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTLIP_TEST: "1" },
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const start = Date.now();
  while (!fs.existsSync(path.join(work, "child-ready.txt")) && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(path.join(work, "child-ready.txt")), "child should start");
  child.kill("SIGTERM");
  const status = await new Promise((resolve) => child.on("close", (c) => resolve(c)));
  assert.equal(status, 0);
  assert.ok(fs.existsSync(path.join(work, "child-sig.txt")), "child should receive forwarded signal");
  const dir = path.join(work, ".costslip", "sessions");
  assert.equal(fs.readdirSync(dir).length, 1, "receipt written after signal");
  assert.match(stderr, /costslip session/);
  assert.ok(!fs.existsSync(path.join(work, ".costslip", "active.json")));
});


test("--summary is off by default; with --summary it stores a model-auto paragraph and its cost in the receipt", async () => {
  const up = await startFakeUpstream(0.002);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-summary-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_UPSTREAM_HOST: "127.0.0.1", COSTSLIP_UPSTREAM_PORT: String(up.port) };
  // default off
  const r0 = await runCli(["run", "--", "claude", "-p", "hi"], { cwd: work, env });
  assert.equal(r0.status, 0, r0.stderr);
  assert.ok(!/summary/i.test(r0.stderr));
  let dir = path.join(work, ".costslip", "sessions");
  let rec = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8"));
  assert.equal(rec.requests.length, 1);
  assert.equal(rec.summary, undefined);
  // with --summary
  const r1 = await runCli(["run", "--summary", "--", "claude", "-p", "hi"], { cwd: work, env });
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stderr, /Summary: Fake summary paragraph\./);
  dir = path.join(work, ".costslip", "sessions");
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 2);
  const newest = files.map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  rec = JSON.parse(fs.readFileSync(newest, "utf8"));
  assert.equal(rec.summary.text, "Fake summary paragraph.");
  assert.equal(rec.summary.model, "auto");
  assert.equal(rec.requests.length, 2, "summary request is recorded in the receipt");
  assert.equal(rec.totals.serverCost, 0.004);
  assert.equal(rec.exitCode, 0);
  up.server.close();
});

test("--summary fails open when the summary request fails", async () => {
  const up = await startFakeUpstream(0.002, { failSummary: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-sumfail-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1 });
  const r = await runCli(["run", "--summary", "--", "claude", "-p", "hi"], {
    cwd: work,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_UPSTREAM_HOST: "127.0.0.1", COSTSLIP_UPSTREAM_PORT: String(up.port) },
  });
  up.server.close();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /summary skipped/);
  const dir = path.join(work, ".costslip", "sessions");
  const rec = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8"));
  assert.equal(rec.summary, undefined);
  assert.equal(rec.requests.length, 2);
  assert.equal(rec.exitCode, 0);
});

test("run refuses when another live session marker exists, unless --force", async () => {
  const up = await startFakeUpstream(0.002);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "costslip-lock-"));
  const bin = path.join(work, "bin"); fs.mkdirSync(bin);
  makeFakeClaude(bin, { requests: 1 });
  fs.mkdirSync(path.join(work, ".costslip"), { recursive: true });
  fs.writeFileSync(path.join(work, ".costslip", "active.json"), JSON.stringify({
    sessionId: "other-live", receipt: ".costslip/sessions/other-live.json", pid: process.pid,
  }));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, COSTSLIP_UPSTREAM_HOST: "127.0.0.1", COSTSLIP_UPSTREAM_PORT: String(up.port) };
  const r1 = await runCli(["run", "--", "claude", "-p", "hi"], { cwd: work, env });
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /already active in this repo \(session other-live, pid \d+\)/);
  assert.match(r1.stderr, /--force/);
  assert.ok(!fs.existsSync(path.join(work, ".costslip", "sessions")), "no session started");
  // marker still untouched
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, ".costslip", "active.json"), "utf8")).sessionId, "other-live");

  // --force overrides and runs normally
  const r2 = await runCli(["run", "--force", "--", "claude", "-p", "hi"], { cwd: work, env });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stderr, /--force: overriding active session other-live/);
  assert.match(r2.stdout, /fake claude done/);
  assert.ok(!fs.existsSync(path.join(work, ".costslip", "active.json")), "forced session cleans up its own marker");

  // stale pid (dead process) is not a conflict
  fs.writeFileSync(path.join(work, ".costslip", "active.json"), JSON.stringify({
    sessionId: "stale", receipt: ".costslip/sessions/stale.json", pid: 999999,
  }));
  const r3 = await runCli(["run", "--", "claude", "-p", "hi"], { cwd: work, env });
  assert.equal(r3.status, 0, r3.stderr);
  up.server.close();
});
