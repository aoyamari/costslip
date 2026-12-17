// Passive local proxy: 127.0.0.1:<random> -> https://api.fireworks.ai.
// Streams bytes straight through; taps SSE incrementally; never logs secret headers.
import http from "node:http";
import https from "node:https";
import { SseParser, summarizeSseEvents } from "./sse.js";
import { redactText } from "./redact.js";

const UPSTREAM = process.env.COSTSLIP_UPSTREAM_HOST || "api.fireworks.ai";
const UPSTREAM_PORT = Number(process.env.COSTSLIP_UPSTREAM_PORT || 443);
const useHttps = UPSTREAM_PORT === 443;
const FORBIDDEN_PORTS = new Set([4199, 20128]);

export function startProxy({ onRecord } = {}) {
  return new Promise((resolve, reject) => {
    if (process.env.COSTSLIP_FORCE_PROXY_FAIL === "1") {
      reject(new Error("forced proxy failure (COSTSLIP_FORCE_PROXY_FAIL=1)"));
      return;
    }
    let seq = 0;
    const server = http.createServer((req, res) => {
      const started = Date.now();
      const isMessages = req.method === "POST" && /\/v1\/messages(\?|$)/.test(req.url || "");
      const rec = {
        index: isMessages ? ++seq : null,
        ts: new Date(started).toISOString(),
        method: req.method,
        path: (req.url || "").split("?")[0],
        status: null,
        servedModel: null,
        traceId: null,
        model: null,
        usage: null,
        cost: null,
        costDetails: null,
        costSource: "none",
        stopReason: null,
        error: null,
        durationMs: null,
      };
      let finished = false;
      const finalize = (extra = {}) => {
        if (finished) return;
        finished = true;
        Object.assign(rec, extra);
        rec.durationMs = Date.now() - started;
        if (isMessages) {
          try { onRecord?.(rec); } catch {}
        }
      };
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const headers = { ...req.headers, host: UPSTREAM };
        delete headers["accept-encoding"]; // keep SSE readable
        delete headers["content-length"];
        headers["content-length"] = String(body.length);
        const up = (useHttps ? https : http).request({ host: UPSTREAM, port: UPSTREAM_PORT, method: req.method, path: req.url, headers }, (ur) => {
          rec.status = ur.statusCode ?? null;
          rec.servedModel = ur.headers["x-firerouter-served-model"] || null;
          rec.traceId = ur.headers["x-firerouter-trace-id"] || null;
          const hdrs = { ...ur.headers };
          delete hdrs["content-length"]; // streaming; avoid mismatch
          res.writeHead(ur.statusCode || 502, hdrs);
          const ctype = String(ur.headers["content-type"] || "");
          let parser = null;
          let jsonBuf = "";
          if (/text\/event-stream/.test(ctype)) parser = new SseParser();
          let errSeen = null;
          ur.on("data", (c) => {
            res.write(c); // forward immediately, never buffer the stream
            if (parser) {
              const evs = parser.feed(c);
              if (evs.length) {
                const s = summarizeSseEvents(evs);
                if (s.model) rec.model = s.model;
                if (s.usage) rec.usage = s.usage;
                if (s.stopReason) rec.stopReason = s.stopReason;
                if (s.error) errSeen = s.error;
                if (s.costSource === "server") {
                  rec.cost = s.cost; rec.costSource = "server"; rec.costDetails = s.costDetails;
                  if (s.usage) rec.usage = s.usage;
                }
              }
            } else if (jsonBuf.length < 65536) {
              jsonBuf += c.toString("utf8");
            }
          });
          const finishUpstream = () => {
            if (parser) {
              const s = summarizeSseEvents(parser.end());
              if (s.model) rec.model = s.model;
              if (s.usage) rec.usage = s.usage;
              if (s.costSource === "server") { rec.cost = s.cost; rec.costSource = "server"; rec.costDetails = s.costDetails; }
              if (s.error) errSeen = s.error;
            } else if (jsonBuf) {
              try {
                const j = JSON.parse(jsonBuf);
                if (j.usage) {
                  rec.usage = j.usage;
                  if (typeof j.usage.cost === "number") { rec.cost = j.usage.cost; rec.costSource = "server"; rec.costDetails = j.usage.cost_details || null; }
                }
                if (j.model) rec.model = j.model;
                if (j.error) errSeen = j.error?.type || "error";
              } catch {}
            }
            if (errSeen) rec.error = redactText(errSeen);
            finalize();
          };
          ur.on("end", () => { res.end(); finishUpstream(); });
          ur.on("error", (e) => { rec.error = redactText(e.message); try { res.end(); } catch {} finishUpstream(); });
          ur.on("aborted", () => { rec.error = rec.error || "upstream aborted"; finalize(); });
        });
        up.on("error", (e) => {
          rec.status = 502;
          rec.error = redactText(e.message);
          try { res.writeHead(502, { "content-type": "text/plain" }); res.end("costslip proxy: upstream error"); } catch {}
          finalize();
        });
        res.on("close", () => {
          if (!res.writableEnded) { try { up.destroy(); } catch {} finalize({ error: rec.error || "client closed" }); }
        });
        up.end(body);
      });
      req.on("error", (e) => { rec.error = redactText(e.message); finalize(); });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      if (FORBIDDEN_PORTS.has(port)) {
        server.close();
        reject(new Error(`refusing forbidden port ${port}`));
        return;
      }
      resolve({
        port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
