import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SseParser, summarizeSseEvents } from "../src/sse.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.readFileSync(path.join(here, "fixtures", "q4-proxy-1.sse"), "utf8");

test("parses spike fixture whole-stream: served model, usage, server cost", () => {
  const p = new SseParser();
  const evs = [...p.feed(fixture), ...p.end()];
  const s = summarizeSseEvents(evs);
  assert.equal(s.model, "deepseek-v4p1-flash-1214-ultrafast");
  assert.equal(s.costSource, "server");
  assert.equal(s.cost, 5.2875e-05);
  assert.equal(s.usage.input_tokens, 37);
  assert.equal(s.usage.output_tokens, 26);
  assert.equal(s.usage.cost, 5.2875e-05);
  assert.deepEqual(s.costDetails, { uncached_input: 1.3875e-05, cache_read: 0, cache_write: 0, output: 3.9e-05 });
  assert.equal(s.stopReason, "end_turn");
  assert.ok(s.blocks.includes("thinking"));
});

test("parses spike fixture fed byte-by-byte (incremental, no full buffering)", () => {
  const p = new SseParser();
  const evs = [];
  for (const ch of Buffer.from(fixture, "utf8")) {
    evs.push(...p.feed(Buffer.from([ch])));
  }
  evs.push(...p.end());
  const s = summarizeSseEvents(evs);
  assert.equal(s.cost, 5.2875e-05);
  assert.equal(s.usage.output_tokens, 26);
  assert.equal(s.stopReason, "end_turn");
});

test("handles CRLF and split data lines", () => {
  const p = new SseParser();
  const evs = [
    ...p.feed('data: {"type":"message_start",\r\ndata: "message":{"model":"m1","usage":{"input_tokens":5}}}\r\n\r\n'),
    ...p.feed('data: {"type":"message_delta","usage":{"output_tokens":2,"cost":0.001},"delta":{"stop_reason":"end_turn"}}\n\n'),
  ];
  const s = summarizeSseEvents(evs);
  assert.equal(s.model, "m1");
  assert.equal(s.usage.input_tokens, 5);
  assert.equal(s.usage.output_tokens, 2);
  assert.equal(s.cost, 0.001);
  assert.equal(s.stopReason, "end_turn");
});

test("missing server cost stays null with costSource none (never guessed)", () => {
  const p = new SseParser();
  const evs = [
    ...p.feed('data: {"type":"message_start","message":{"model":"m2","usage":{"input_tokens":10,"output_tokens":1}}}\n\n'),
    ...p.feed('data: {"type":"message_delta","usage":{"output_tokens":4},"delta":{"stop_reason":"end_turn"}}\n\n'),
    ...p.end(),
  ];
  const s = summarizeSseEvents(evs);
  assert.equal(s.cost, null);
  assert.equal(s.costSource, "none");
  assert.equal(s.usage.output_tokens, 4);
  assert.equal(s.usage.input_tokens, 10);
});

test("ignores comments, non-JSON data, and captures error events", () => {
  const p = new SseParser();
  const evs = [
    ...p.feed(": keepalive\n\ndata: not-json\n\n"),
    ...p.feed('data: {"type":"error","error":{"type":"overloaded_error"}}\n\n'),
  ];
  assert.equal(evs.length, 2);
  const s = summarizeSseEvents(evs);
  assert.equal(s.error, "overloaded_error");
  assert.equal(s.costSource, "none");
});
