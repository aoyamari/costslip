// Git hook installer + runner: adds Costslip-* trailers, chaining any pre-existing hooks.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK_NAMES = ["prepare-commit-msg", "commit-msg", "post-commit"];
const MSG_HOOKS = ["prepare-commit-msg", "commit-msg"];
const MARKER = "costslip-managed-hook";
const SELF = fileURLToPath(import.meta.url);

function git(args, cwd, opts = {}) {
  return spawnSync("git", args, { cwd, encoding: "utf8", ...opts });
}

export function repoRoot(cwd = process.cwd()) {
  const r = git(["rev-parse", "--show-toplevel"], cwd);
  return r.status === 0 ? r.stdout.trim() : null;
}

function hooksDir(root) {
  const r = git(["rev-parse", "--git-path", "hooks"], root);
  const p = r.status === 0 ? r.stdout.trim() : path.join(root, ".git", "hooks");
  return path.resolve(root, p);
}

const isOurs = (file) => {
  try { return fs.readFileSync(file, "utf8").includes(MARKER); } catch { return false; }
};

export function installHooks(root) {
  const dir = hooksDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const result = [];
  for (const name of HOOK_NAMES) {
    const target = path.join(dir, name);
    const orig = path.join(dir, `${name}.costslip-orig`);
    let chained = null;
    if (fs.existsSync(target) && !isOurs(target)) {
      let bak = orig;
      if (fs.existsSync(bak)) bak = `${orig}.${Date.now()}`;
      fs.renameSync(target, bak);
      chained = path.basename(bak);
    } else if (fs.existsSync(orig)) {
      chained = path.basename(orig);
    }
    const content = `#!/bin/sh
# ${MARKER} (manage with: costslip hook install|uninstall)
exec "${process.execPath}" "${SELF}" "${name}" "$@"
`;
    fs.writeFileSync(target, content, { mode: 0o755 });
    result.push({ name, path: target, chained });
  }
  return result;
}

export function uninstallHooks(root) {
  const dir = hooksDir(root);
  const result = [];
  for (const name of HOOK_NAMES) {
    const target = path.join(dir, name);
    const orig = path.join(dir, `${name}.costslip-orig`);
    let removed = false;
    if (fs.existsSync(target) && isOurs(target)) { fs.rmSync(target); removed = true; }
    let restored = null;
    if (fs.existsSync(orig)) {
      fs.renameSync(orig, target);
      restored = path.basename(orig);
    } else {
      // restore earliest timestamped chain backup if any
      const cands = fs.readdirSync(dir).filter((f) => f.startsWith(`${name}.costslip-orig.`)).sort();
      if (cands.length && !fs.existsSync(target)) {
        fs.renameSync(path.join(dir, cands[0]), target);
        restored = cands[0];
      }
    }
    result.push({ name, removed, restored });
  }
  return result;
}

function activeSession(root) {
  const p = path.join(root, ".costslip", "active.json");
  if (!fs.existsSync(p)) return null;
  let a;
  try { a = JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
  if (!a.sessionId || !a.receipt) return null;
  if (a.pid) {
    try { process.kill(a.pid, 0); } catch (e) { if (e.code === "ESRCH") return null; }
  }
  const receiptPath = path.resolve(root, a.receipt);
  if (!fs.existsSync(receiptPath)) return null;
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")); } catch { return null; }
  return { sessionId: a.sessionId, receiptPath, receipt };
}

export function runHook(hookName, args) {
  const root = repoRoot() || process.cwd();
  const dir = hooksDir(root);
  // 1. chain pre-existing hooks first
  const chained = fs.readdirSync(dir).filter((f) => f.startsWith(`${hookName}.costslip-orig`)).sort();
  for (const f of chained) {
    const p = path.join(dir, f);
    try { if (!(fs.statSync(p).mode & 0o111)) continue; } catch { continue; }
    const r = spawnSync(p, args, { stdio: "inherit" });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  const stateDir = path.join(root, ".costslip", "hook-state");
  // 2. post-commit: only advance session state once the commit actually exists
  if (hookName === "post-commit") {
    try {
      const head = git(["log", "-1", "--format=%B"], root);
      if (head.status !== 0) return 0;
      const m = /^Costslip-Session:\s*(\S+)/m.exec(head.stdout);
      if (!m) return 0;
      const sid = m[1];
      const pendingPath = path.join(stateDir, `${sid}.pending.json`);
      if (!fs.existsSync(pendingPath)) return 0;
      const pending = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
      const statePath = path.join(stateDir, `${sid}.json`);
      let lastIndex = 0;
      try { lastIndex = JSON.parse(fs.readFileSync(statePath, "utf8")).lastIndex || 0; } catch {}
      const next = Math.max(lastIndex, pending.lastIndex || 0);
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify({ sessionId: sid, lastIndex: next, updatedAt: new Date().toISOString() }) + "\n");
      fs.rmSync(pendingPath, { force: true });
    } catch {}
    return 0; // never fail a commit
  }
  // 3. message hooks: append delta trailers; state advances only in post-commit
  if (!MSG_HOOKS.includes(hookName)) return 0;
  const msgFile = args[0];
  if (!msgFile || !fs.existsSync(msgFile)) return 0;
  const active = activeSession(root);
  if (!active) return 0; // no active session: no trailer, never fail
  let msg = fs.readFileSync(msgFile, "utf8");
  if (/^Costslip-Session:/m.test(msg)) return 0; // already tagged (prepare + commit-msg both run)
  const statePath = path.join(stateDir, `${active.sessionId}.json`);
  let lastIndex = 0;
  try { lastIndex = JSON.parse(fs.readFileSync(statePath, "utf8")).lastIndex || 0; } catch {}
  const reqs = Array.isArray(active.receipt.requests) ? active.receipt.requests : [];
  const delta = reqs.filter((r, i) => (r.index ?? i + 1) > lastIndex);
  const cost = delta.filter((r) => r.costSource === "server" && typeof r.cost === "number").reduce((a, r) => a + r.cost, 0);
  const models = [...new Set(delta.map((r) => r.servedModel || r.model).filter(Boolean))];
  const trailers = [
    `Costslip-Session: ${active.sessionId}`,
    `Costslip-Cost: ${Number(cost.toFixed(8))}`,
    `Costslip-Model: ${models.join(",") || "unknown"}`,
    `Costslip-Requests: ${delta.length}`,
  ];
  if (msg.length && !msg.endsWith("\n")) msg += "\n";
  if (msg.length && !msg.endsWith("\n\n")) msg += "\n";
  msg += trailers.join("\n") + "\n";
  fs.writeFileSync(msgFile, msg);
  const maxIndex = reqs.reduce((m, r, i) => Math.max(m, r.index ?? i + 1), lastIndex);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, `${active.sessionId}.pending.json`),
    JSON.stringify({ sessionId: active.sessionId, lastIndex: maxIndex, updatedAt: new Date().toISOString() }) + "\n");
  return 0;
}

export function hookCommand(argv) {
  const sub = argv[0];
  const root = repoRoot();
  if (!root) {
    process.stderr.write("costslip hook: not inside a git repository\n");
    return 2;
  }
  if (sub === "install") {
    for (const r of installHooks(root)) {
      process.stdout.write(`installed ${r.path}${r.chained ? ` (chains ${r.chained})` : ""}\n`);
    }
    return 0;
  }
  if (sub === "uninstall") {
    for (const r of uninstallHooks(root)) {
      process.stdout.write(`${r.removed ? "removed" : "absent"} ${r.name}${r.restored ? ` (restored ${r.restored})` : ""}\n`);
    }
    return 0;
  }
  process.stderr.write("usage: costslip hook install|uninstall\n");
  return 2;
}

// Entry point when git invokes this file directly: node hook.js <hookName> <git args...>
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const hookName = process.argv[2];
  const args = process.argv.slice(3);
  process.exit(runHook(hookName, args));
}
