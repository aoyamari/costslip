import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseTrailers } from "../src/log.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cli = path.join(root, "bin", "costslip");

function sh(args, cwd, opts = {}) {
  return spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8", ...opts });
}

test("parseTrailers parses full and missing trailers", () => {
  const t = parseTrailers("subject\n\nbody\n\nCostslip-Session: s1\nCostslip-Cost: 0.0123\nCostslip-Model: a,b\nCostslip-Requests: 4\n");
  assert.deepEqual(t, { session: "s1", cost: 0.0123, model: "a,b", requests: 4 });
  assert.equal(parseTrailers("plain commit body"), null);
  const partial = parseTrailers("Costslip-Session: s2");
  assert.equal(partial.cost, 0);
  assert.equal(partial.requests, 0);
});

test("log parses tagged/untagged commits, totals per branch, and --json", () => {
  const dir = fs.mkdtempSync(path.join(root, ".tmp", "logtest-"));
  sh(["git", "init", "-q", "-b", "main"], dir);
  sh(["git", "config", "user.email", "t@t"], dir);
  sh(["git", "config", "user.name", "t"], dir);
  const commit = (msg, file) => {
    fs.writeFileSync(path.join(dir, file), msg);
    sh(["git", "add", file], dir);
    return sh(["git", "commit", "-qm", msg], dir);
  };
  commit("c1\n\nCostslip-Session: s1\nCostslip-Cost: 0.10\nCostslip-Model: m1\nCostslip-Requests: 3", "a");
  commit("c2 plain", "b");
  commit("c3\n\nCostslip-Session: s2\nCostslip-Cost: 0.05\nCostslip-Model: m2\nCostslip-Requests: 2", "c");
  sh(["git", "checkout", "-qb", "feat"], dir);
  commit("c4\n\nCostslip-Session: s3\nCostslip-Cost: 0.25\nCostslip-Model: m1\nCostslip-Requests: 5", "d");

  const main = sh([cli, "log", "--branch", "main", "--json"], dir);
  assert.equal(main.status, 0, main.stderr);
  const jm = JSON.parse(main.stdout);
  assert.equal(jm.commits.length, 3);
  assert.equal(jm.taggedCommits, 2);
  assert.equal(jm.untagged.length, 1);
  assert.equal(jm.untagged[0].subject, "c2 plain");
  assert.ok(Math.abs(jm.totalCost - 0.15) < 1e-9);
  assert.equal(jm.totalRequests, 5);

  const feat = sh([cli, "log", "--json"], dir);
  assert.equal(feat.status, 0, feat.stderr);
  const jf = JSON.parse(feat.stdout);
  assert.ok(Math.abs(jf.totalCost - 0.40) < 1e-9);
  assert.equal(jf.taggedCommits, 3);
  assert.equal(jf.untagged.length, 1);

  const text = sh([cli, "log", "--branch", "main"], dir);
  assert.match(text.stdout, /Total \(tagged\): 2 commit\(s\), \$0\.15000000, 5 request\(s\)/);
  assert.match(text.stdout, /Untagged commits \(no trailer, counted separately\): 1/);
  assert.match(text.stdout, /c2 plain/);

  const bad = sh([cli, "log", "--branch", "nope"], dir);
  assert.equal(bad.status, 2);
});
