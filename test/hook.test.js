import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cli = path.join(root, "bin", "costslip");

function sh(args, cwd, opts = {}) {
  return spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8", ...opts });
}
function initRepo(name) {
  const dir = fs.mkdtempSync(path.join(root, ".tmp", `${name}-`));
  sh(["git", "init", "-q"], dir);
  sh(["git", "config", "user.email", "t@t"], dir);
  sh(["git", "config", "user.name", "t"], dir);
  return dir;
}
function writeSession(dir, sid, requests) {
  fs.mkdirSync(path.join(dir, ".costslip", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".costslip", "sessions", `${sid}.json`), JSON.stringify({ requests }));
  fs.writeFileSync(path.join(dir, ".costslip", "active.json"), JSON.stringify({ sessionId: sid, receipt: `.costslip/sessions/${sid}.json`, pid: process.pid }));
}
function commit(dir, msg) {
  fs.writeFileSync(path.join(dir, "f.txt"), msg + "\n", { flag: "a" });
  sh(["git", "add", "f.txt"], dir);
  return sh(["git", "commit", "-qm", msg], dir);
}

test("hook install chains existing hooks, adds delta trailers per commit, and uninstall restores old hooks", () => {
  const dir = initRepo("hookchain");
  fs.mkdirSync(path.join(dir, ".git", "hooks"), { recursive: true });
  const oldCommitMsg = "#!/bin/sh\necho \"old-commit-msg:$1\" >> old.log\n";
  const oldPrepare = "#!/bin/sh\necho \"old-prepare:$1\" >> old.log\n";
  fs.writeFileSync(path.join(dir, ".git", "hooks", "commit-msg"), oldCommitMsg, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, ".git", "hooks", "prepare-commit-msg"), oldPrepare, { mode: 0o755 });

  const inst = sh([cli, "hook", "install"], dir);
  assert.equal(inst.status, 0, inst.stderr);
  assert.match(inst.stdout, /chains commit-msg\.costslip-orig/);
  assert.match(inst.stdout, /chains prepare-commit-msg\.costslip-orig/);

  writeSession(dir, "s1", [
    { index: 1, servedModel: "m1", costSource: "server", cost: 0.01 },
    { index: 2, servedModel: "m1", costSource: "server", cost: 0.02 },
  ]);
  let r = commit(dir, "first");
  assert.equal(r.status, 0, r.stderr);
  let body = sh(["git", "log", "-1", "--format=%B"], dir).stdout;
  assert.match(body, /Costslip-Session: s1/);
  assert.match(body, /Costslip-Cost: 0\.03\b/);
  assert.match(body, /Costslip-Model: m1/);
  assert.match(body, /Costslip-Requests: 2/);
  const oldLog = fs.readFileSync(path.join(dir, "old.log"), "utf8");
  assert.match(oldLog, /old-prepare:/);
  assert.match(oldLog, /old-commit-msg:/);

  // second commit: only new requests since last commit
  fs.writeFileSync(path.join(dir, ".costslip", "sessions", "s1.json"), JSON.stringify({ requests: [
    { index: 1, servedModel: "m1", costSource: "server", cost: 0.01 },
    { index: 2, servedModel: "m1", costSource: "server", cost: 0.02 },
    { index: 3, servedModel: "m2", costSource: "server", cost: 0.005 },
    { index: 4, servedModel: "m2", costSource: "none", cost: null },
  ] }));
  r = commit(dir, "second");
  assert.equal(r.status, 0, r.stderr);
  body = sh(["git", "log", "-1", "--format=%B"], dir).stdout;
  assert.match(body, /Costslip-Cost: 0\.005\b/);
  assert.match(body, /Costslip-Model: m2/);
  assert.match(body, /Costslip-Requests: 2/);

  // no active session: no trailer, commit still succeeds
  fs.rmSync(path.join(dir, ".costslip", "active.json"));
  r = commit(dir, "third");
  assert.equal(r.status, 0, r.stderr);
  body = sh(["git", "log", "-1", "--format=%B"], dir).stdout;
  assert.ok(!/Costslip-/.test(body));

  // stale active session (dead pid): no trailer, no failure
  fs.writeFileSync(path.join(dir, ".costslip", "active.json"), JSON.stringify({ sessionId: "s1", receipt: ".costslip/sessions/s1.json", pid: 999999 }));
  r = commit(dir, "fourth");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!/Costslip-/.test(sh(["git", "log", "-1", "--format=%B"], dir).stdout));

  const un = sh([cli, "hook", "uninstall"], dir);
  assert.equal(un.status, 0, un.stderr);
  assert.equal(fs.readFileSync(path.join(dir, ".git", "hooks", "commit-msg"), "utf8"), oldCommitMsg);
  assert.equal(fs.readFileSync(path.join(dir, ".git", "hooks", "prepare-commit-msg"), "utf8"), oldPrepare);
  assert.ok(!fs.existsSync(path.join(dir, ".git", "hooks", "commit-msg.costslip-orig")));
});

test("hook install is idempotent and works with no pre-existing hooks", () => {
  const dir = initRepo("hookfresh");
  assert.equal(sh([cli, "hook", "install"], dir).status, 0);
  const again = sh([cli, "hook", "install"], dir);
  assert.equal(again.status, 0);
  assert.ok(!/chains/.test(again.stdout));
  writeSession(dir, "s2", [{ index: 1, servedModel: "mx", costSource: "server", cost: 0.001 }]);
  assert.equal(commit(dir, "c1").status, 0);
  assert.match(sh(["git", "log", "-1", "--format=%B"], dir).stdout, /Costslip-Session: s2/);
  assert.equal(sh([cli, "hook", "uninstall"], dir).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, ".git", "hooks", "commit-msg")));
});

test("aborted commit after commit-msg does not advance state; cost is kept for the next commit", () => {
  const dir = initRepo("hookabort");
  assert.equal(sh([cli, "hook", "install"], dir).status, 0);
  assert.ok(fs.existsSync(path.join(dir, ".git", "hooks", "post-commit")));
  writeSession(dir, "s3", [
    { index: 1, servedModel: "m1", costSource: "server", cost: 0.02 },
    { index: 2, servedModel: "m1", costSource: "server", cost: 0.03 },
  ]);
  // commit-msg runs, then commit object write fails (signing fails): no post-commit
  fs.writeFileSync(path.join(dir, "f.txt"), "aborted\n", { flag: "a" });
  assert.equal(sh(["git", "add", "f.txt"], dir).status, 0);
  const bad = sh(["git", "-c", "gpg.program=/bin/false", "commit", "-S", "-m", "aborted"], dir);
  assert.notEqual(bad.status, 0);
  assert.equal(sh(["git", "log", "--oneline"], dir).status !== 0, true); // no commit exists
  const stateDir = path.join(dir, ".costslip", "hook-state");
  const stateFile = path.join(stateDir, "s3.json");
  assert.ok(!fs.existsSync(stateFile) || JSON.parse(fs.readFileSync(stateFile, "utf8")).lastIndex === 0);

  // the real commit must still carry the full $0.05 and 2 requests
  const ok = commit(dir, "real");
  assert.equal(ok.status, 0, ok.stderr);
  const body = sh(["git", "log", "-1", "--format=%B"], dir).stdout;
  assert.match(body, /Costslip-Cost: 0\.05\b/);
  assert.match(body, /Costslip-Requests: 2/);
  // state advanced only now, and pending marker is cleared
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).lastIndex, 2);
  assert.ok(!fs.existsSync(path.join(stateDir, "s3.pending.json")));

  // next commit with no new requests costs $0, not the previous $0.05 again
  assert.equal(commit(dir, "next").status, 0);
  const body2 = sh(["git", "log", "-1", "--format=%B"], dir).stdout;
  assert.match(body2, /Costslip-Cost: 0\b/);
  assert.match(body2, /Costslip-Requests: 0/);
});
