// costslip run [--budget USD] -- claude ...
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startProxy } from "./proxy.js";
import { createSession, addRequest, finishSession, writeReceipt, formatTable } from "./session.js";

export function parseRunArgs(argv) {
  let budget = null;
  const command = [];
  let i = 0;
  let sawDash = false;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { sawDash = true; i++; break; }
    if (a === "--budget") { budget = Number(argv[++i]); continue; }
    if (a.startsWith("--budget=")) { budget = Number(a.slice("--budget=".length)); continue; }
    throw new Error(`unknown option for run: ${a} (use: costslip run [--budget USD] -- <command...>)`);
  }
  if (!sawDash) throw new Error("missing `--` before the command");
  command.push(...argv.slice(i));
  if (!command.length) throw new Error("missing command after `--`");
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) throw new Error("--budget must be a non-negative number");
  return { budget, command };
}

function spawnChild(command, extraArgs, opts = {}) {
  const child = spawn(command[0], [...command.slice(1), ...extraArgs], {
    stdio: "inherit",
    env: process.env,
    ...opts,
  });
  return child;
}

function waitExit(child) {
  return new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
    child.on("error", (e) => resolve({ code: 127, signal: null, spawnError: e }));
  });
}

export async function runCommand(argv) {
  const { budget, command } = parseRunArgs(argv);
  const session = createSession({ command, cwd: process.cwd(), budget });
  let proxy = null;
  let settingsFile = null;
  let warned = false;
  try {
    proxy = await startProxy({
      onRecord: (rec) => {
        const totals = addRequest(session, rec);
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
  const { code, signal, spawnError } = await waitExit(child);
  if (spawnError) process.stderr.write(`costslip: failed to start ${command[0]}: ${spawnError.message}\n`);
  if (proxy) await proxy.close();
  if (settingsFile) { try { fs.rmSync(path.dirname(settingsFile), { recursive: true, force: true }); } catch {} }

  const exitCode = code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1);
  finishSession(session, { exitCode, killedByBudget: session.killedByBudget });
  const receiptPath = writeReceipt(session, process.cwd());
  process.stderr.write(formatTable(session, path.relative(process.cwd(), receiptPath)) + "\n");
  if (warned) return exitCode || 1;
  return exitCode;
}
