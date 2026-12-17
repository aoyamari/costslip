// Incremental Server-Sent Events parser (no buffering of the whole stream).
export class SseParser {
  constructor() {
    this.buf = "";
    this.dataLines = [];
    this.eventName = "";
    this.events = [];
  }
  feed(chunk) {
    this.buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let idx;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      let line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this._line(line);
    }
    return this._drain();
  }
  end() {
    if (this.buf.length) { this._line(this.buf); this.buf = ""; }
    this._line("");
    return this._drain();
  }
  _drain() {
    const out = this.events;
    this.events = [];
    return out;
  }
  _line(line) {
    if (line === "") {
      if (this.dataLines.length) {
        const data = this.dataLines.join("\n");
        this.events.push({ event: this.eventName || "message", data });
      }
      this.dataLines = [];
      this.eventName = "";
      return;
    }
    if (line.startsWith(":")) return;
    const c = line.indexOf(":");
    const field = c < 0 ? line : line.slice(0, c);
    let value = c < 0 ? "" : line.slice(c + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.dataLines.push(value);
    else if (field === "event") this.eventName = value;
  }
}

// Extract Nexus/Anthropic usage + server cost from SSE events.
// Cost is NEVER estimated: missing server cost stays null with costSource "none".
export function summarizeSseEvents(events) {
  const out = { model: null, usage: null, cost: null, costDetails: null, costSource: "none", stopReason: null, error: null, blocks: [] };
  for (const ev of events) {
    let d;
    try { d = JSON.parse(ev.data); } catch { continue; }
    if (!d || typeof d !== "object") continue;
    if (d.type === "message_start") {
      if (d.message?.model) out.model = d.message.model;
      if (d.message?.usage) out.usage = { ...d.message.usage };
    } else if (d.type === "message_delta") {
      if (d.usage) out.usage = { ...(out.usage || {}), ...d.usage };
      if (d.delta?.stop_reason) out.stopReason = d.delta.stop_reason;
      if (typeof d.usage?.cost === "number") {
        out.cost = d.usage.cost;
        out.costSource = "server";
        if (d.usage.cost_details) out.costDetails = d.usage.cost_details;
      }
    } else if (d.type === "content_block_start" && d.content_block?.type) {
      out.blocks.push(d.content_block.type);
    } else if (d.type === "error") {
      out.error = d.error?.type || "error";
    }
  }
  return out;
}
