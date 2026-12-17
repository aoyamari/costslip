// Session receipts stored in .costslip/sessions/<id>.json (gitignored: may contain prompts/paths/trace ids).
import fs from "node:fs";
import path from "node:path";
import { redactText } from "./redact.js";

export function newSessionId(now = new Date()) {
  const ts = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${ts}-${Math.random().toString(16).slice(2, 8)}`;
}

export function createSession({ command, cwd, budget, sessionId, startedAt } = {}) {
  const s = {
    version: 1,
    sessionId: sessionId || newSessionId(),
    startedAt: startedAt || new Date().toISOString(),
    endedAt: null,
    cwd: cwd || process.cwd(),
    command: Array.isArray(command) ? command.map((a) => redactText(a)) : null,
    budget: budget ?? null,
    proxy: null,
    requests: [],
    totals: { requests: 0, serverCost: 0, noServerCost: 0, exceeded: false, excess: 0 },
    exitCode: null,
    killedByBudget: false,
  };
  return s;
}

export function addRequest(session, rec) {
  const r = { ...rec, cost: rec.costSource === "server" ? rec.cost : null };
  session.requests.push(r);
  session.totals.requests = session.requests.length;
  const costs = session.requests.filter((x) => x.costSource === "server" && typeof x.cost === "number");
  session.totals.serverCost = +costs.reduce((a, x) => a + x.cost, 0).toFixed(10);
  session.totals.noServerCost = session.requests.length - costs.length;
  return session.totals;
}

export function finishSession(session, { exitCode, killedByBudget } = {}) {
  if (!session.endedAt) session.endedAt = new Date().toISOString();
  if (exitCode !== undefined) session.exitCode = exitCode;
  if (killedByBudget !== undefined) session.killedByBudget = killedByBudget;
  if (session.budget != null && session.totals.serverCost > session.budget) {
    session.totals.exceeded = true;
    session.totals.excess = +(session.totals.serverCost - session.budget).toFixed(10);
  }
  return session;
}

export function writeReceipt(session, baseDir = process.cwd()) {
  const dir = path.join(baseDir, ".costslip", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${session.sessionId}.json`);
  fs.writeFileSync(file, JSON.stringify(session, null, 2) + "\n");
  return file;
}

export function formatTable(session, receiptPath) {
  const lines = [];
  lines.push(`── costslip session ${session.sessionId} ──`);
  lines.push(["#", "time (UTC)", "status", "served model", "server cost", "trace-id"].join(" | "));
  for (const r of session.requests) {
    const cost = r.costSource === "server" ? `$${Number(r.cost).toFixed(8)}` : "no server cost";
    lines.push([
      r.index ?? "-",
      r.ts || "-",
      r.status ?? "-",
      r.servedModel || r.model || "-",
      cost,
      r.traceId || "-",
    ].join(" | "));
  }
  const t = session.totals;
  lines.push(`Total: ${t.requests} request(s), server cost $${t.serverCost.toFixed(8)}` +
    (t.noServerCost ? `, ${t.noServerCost} without server cost` : ""));
  if (session.budget != null) {
    lines.push(t.exceeded
      ? `Budget $${session.budget}: EXCEEDED by $${t.excess.toFixed(8)} — claude stopped`
      : `Budget $${session.budget}: OK (remaining $${(session.budget - t.serverCost).toFixed(8)})`);
  }
  if (session.summary?.text) lines.push(`Summary: ${session.summary.text}`);
  if (receiptPath) lines.push(`Receipt: ${receiptPath}`);
  return lines.join("\n");
}
