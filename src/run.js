// costslip run [--budget USD] -- claude ...
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { startProxy } from "./proxy.js";
import { createSession, addRequest, finishSession, writeReceipt, formatTable } from "./session.js";
import { summarizeSession } from "./summary.js";

export function parseRunArgs(argv) {
  let budget = null;
  let summary = false;
  let force = false;
  const command = [];
  let i = 0;
  let sawDash = false;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { sawDash = true; i++; break; }
    if (a === "--summary") { summary = true; continue; }
    if (a === "--force") { force = true; continue; }
    if (a === "--budget") { budget = Number(argv[++i]); continue; }
    if (a.startsWith("--budget=")) { budget = Number(a.slice("--budget=".length)); continue; }
    throw new Error(`unknown option for run: ${a} (use: costslip run [--budget USD] [--summary] [--force] -- <command...>)`);
  }
  if (!sawDash) throw new Error("missing `--` before the command");
  command.push(...argv.slice(i));
  if (!command.length) throw new Error("missing command after `--`");
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) throw new Error("--budget must be a non-negative number");
  return { budget, summary, force, command };
}

function spawnChild(command, extraArgs, opts = {}) {
  const child = spawn(command[0], [...command.slice(1), ...extraArgs], {
    stdio: "inherit",
    env: process.env,
    ...opts,
  });
  return child;
}

function resolveBaseDir(cwd) {
  try {
    const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", timeout: 3000 });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {}
  return cwd;
}

export function liveSessionConflict(baseDir) {
  const p = path.join(baseDir, ".costslip", "active.json");
  if (!fs.existsSync(p)) return null;
  let a;
  try { a = JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
  if (!a || !a.pid || a.pid === process.pid) return null;
  try {
    process.kill(a.pid, 0);
  } catch (e) {
    if (e.code === "ESRCH") return null; // stale marker from a dead process
    if (e.code !== "EPERM") return null;
  }
  return { pid: a.pid, sessionId: a.sessionId || "unknown" };
}

function writeActive(baseDir, session) {
  const dir = path.join(baseDir, ".costslip");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "active.json"), JSON.stringify({
    sessionId: session.sessionId,
    receipt: `.costslip/sessions/${session.sessionId}.json`,
    pid: process.pid,
    startedAt: session.startedAt,
  }) + "\n");
}

function removeActive(baseDir, session) {
  try {
    const p = path.join(baseDir, ".costslip", "active.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    if (j.sessionId === session.sessionId) fs.rmSync(p, { force: true });
  } catch {}
}

function waitExit(child) {
  return new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
    child.on("error", (e) => resolve({ code: 127, signal: null, spawnError: e }));
  });
}

export async function runCommand(argv) {
  const { budget, summary, force, command } = parseRunArgs(argv);
  const cwd = process.cwd();
  const baseDir = resolveBaseDir(cwd);
  const conflict = liveSessionConflict(baseDir);
  if (conflict && !force) {
    process.stderr.write(
      `costslip: another costslip run is already active in this repo (session ${conflict.sessionId}, pid ${conflict.pid}); ` +
      "refusing to start. Wait for it to finish or pass --force to override.\n"
    );
    return 2;
  }
  if (conflict && force) {
    process.stderr.write(`costslip: --force: overriding active session ${conflict.sessionId} (pid ${conflict.pid})\n`);
  }
  const session = createSession({ command, cwd, budget });
  let proxy = null;
  let settingsFile = null;
  let warned = false;
  try {
    proxy = await startProxy({
      onRecord: (rec) => {
        const totals = addRequest(session, rec);
        try { writeReceipt(session, baseDir); } catch {}
        if (budget != null && totals.serverCost > budget && !session.killedByBudget && child && !child.killed) {
          session.killedByBudget = true;
          session.totals.exceeded = true;
          session.totals.excess = +(totals.serverCost - budget).toFixed(10);
          process.stderr.write(`\ncostslip: budget $${budget} exceeded ($${totals.serverCost.toFixed(8)}); stopping ${command[0]}\n`);
          try { child.kill("SIGTERM"); } catch {}
          setTimeout(() => { try { if (!child.killed) child.kill("SIGKILL"); } catch {} }, 3000).unref();
        }
      },
    });
  } catch (e) {
    warned = true;
    process.stderr.write(`costslip: warning: proxy failed to start (${e.message}); running command directly without metering\n`);
  }

  writeActive(baseDir, session);
  let child;
  if (proxy) {
    session.proxy = { host: "127.0.0.1", port: proxy.port };
    const tmpDir = path.join(os.tmpdir(), "costslip-" + process.pid);
    fs.mkdirSync(tmpDir, { recursive: true });
    settingsFile = path.join(tmpDir, `settings-${session.sessionId}.json`);
    fs.writeFileSync(settingsFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.port}/inference` } }), { mode: 0o600 });
    // per-process --settings only; never touch global ~/.claude/settings.json
    const isClaude = path.basename(command[0]) === "claude";
    child = spawnChild(command, isClaude ? ["--settings", settingsFile] : []);
  } else {
    child = spawnChild(command, []);
  }
  const onSignal = (sig) => { if (child && !child.killed) { try { child.kill(sig); } catch {} } };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  const { code, signal, spawnError } = await waitExit(child);
  const exitedChild = child;
  child = null; // no more budget kills after the child exited
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  process.off("SIGHUP", onSignal);
  removeActive(baseDir, session);
  if (spawnError) process.stderr.write(`costslip: failed to start ${command[0]}: ${spawnError.message}\n`);
  if (summary) {
    session.endedAt = new Date().toISOString();
    if (proxy) {
      const res = await summarizeSession({ port: proxy.port, session });
      if (res.ok) {
        session.summary = res.summary;
        writeReceipt(session, baseDir);
      } else {
        process.stderr.write(`costslip: summary skipped (${res.error})\n`);
      }
    } else {
      process.stderr.write("costslip: summary skipped (proxy unavailable)\n");
    }
  }
  if (proxy) await proxy.close();
  if (settingsFile) { try { fs.rmSync(path.dirname(settingsFile), { recursive: true, force: true }); } catch {} }

  const exitCode = code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1);
  void exitedChild;
  finishSession(session, { exitCode, killedByBudget: session.killedByBudget });
  const receiptPath = writeReceipt(session, baseDir);
  process.stderr.write(formatTable(session, path.relative(cwd, receiptPath)) + "\n");
  return exitCode;
}
