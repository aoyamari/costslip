// costslip log [--branch X] [--json] — commit cost table from Costslip-* trailers.
import { spawnSync } from "node:child_process";

function git(args) {
  return spawnSync("git", args, { encoding: "utf8" });
}

export function parseTrailers(body) {
  const out = {};
  for (const line of String(body || "").split("\n")) {
    const m = /^Costslip-([A-Za-z]+):\s*(.*)$/.exec(line);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  if (!out.session) return null;
  return {
    session: out.session,
    cost: Number.isFinite(Number(out.cost)) && out.cost !== undefined ? Number(out.cost) : 0,
    model: out.model || null,
    requests: Number.isFinite(Number(out.requests)) && out.requests !== undefined ? Number(out.requests) : 0,
  };
}

export function readLog(branch = "HEAD") {
  const verify = git(["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
  if (verify.status !== 0) throw new Error(`unknown branch/commit: ${branch}`);
  const fmt = "%H%x1f%h%x1f%aI%x1f%s%x1f%B%x1e";
  const r = git(["log", branch, `--format=${fmt}`]);
  if (r.status !== 0) throw new Error(r.stderr.trim() || "git log failed");
  const commits = [];
  for (const rec of r.stdout.split("\x1e")) {
    const trimmed = rec.replace(/^\n+/, "");
    if (!trimmed.trim()) continue;
    const [hash, shortHash, date, subject, body] = trimmed.split("\x1f");
    const t = parseTrailers(body);
    commits.push({
      hash, shortHash, date, subject,
      session: t?.session ?? null,
      cost: t ? t.cost : null,
      model: t?.model ?? null,
      requests: t ? t.requests : null,
      tagged: !!t,
    });
  }
  const tagged = commits.filter((c) => c.tagged);
  const untagged = commits.filter((c) => !c.tagged);
  const totalCost = +tagged.reduce((a, c) => a + (c.cost || 0), 0).toFixed(10);
  const totalRequests = tagged.reduce((a, c) => a + (c.requests || 0), 0);
  return { branch, commits, taggedCommits: tagged.length, untagged, totalCost, totalRequests };
}

export function formatLog(data) {
  const lines = [];
  lines.push(`branch: ${data.branch}`);
  lines.push(["commit", "date (UTC)", "cost (USD)", "req", "model", "session", "subject"].join(" | "));
  for (const c of data.commits) {
    if (!c.tagged) continue;
    lines.push([
      c.shortHash,
      c.date.slice(0, 19).replace("T", " "),
      `$${c.cost.toFixed(8)}`,
      c.requests,
      c.model || "-",
      c.session,
      c.subject,
    ].join(" | "));
  }
  lines.push(`Total (tagged): ${data.taggedCommits} commit(s), $${data.totalCost.toFixed(8)}, ${data.totalRequests} request(s)`);
  lines.push(`Untagged commits (no trailer, counted separately): ${data.untagged.length}`);
  for (const c of data.untagged) lines.push(`  ${c.shortHash} ${c.date.slice(0, 10)} ${c.subject}`);
  return lines.join("\n");
}

export function logCommand(argv) {
  let branch = "HEAD";
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--branch") branch = argv[++i];
    else if (a.startsWith("--branch=")) branch = a.slice("--branch=".length);
    else {
      process.stderr.write(`costslip log: unknown option ${a} (use: costslip log [--branch X] [--json])\n`);
      return 2;
    }
  }
  if (!branch) { process.stderr.write("costslip log: --branch needs a value\n"); return 2; }
  try {
    const data = readLog(branch);
    process.stdout.write(json ? JSON.stringify(data, null, 2) + "\n" : formatLog(data) + "\n");
    return 0;
  } catch (e) {
    process.stderr.write(`costslip log: ${e.message}\n`);
    return 2;
  }
}
