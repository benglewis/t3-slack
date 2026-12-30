import test from "node:test";
import assert from "node:assert/strict";
import { inPane, filters } from "./src/inbox.ts";

const parent = { author: "a", mentions: [], unread: false };
const reply = { author: "b", mentions: ["me"], unread: true };
const regular = { visible: true, filter: "all" };
const settled = { visible: true, filter: "dm" };
function matches(messages, direct, pane, settings) {
  return inPane({ messages, direct }, pane, settings, "me", new Set(["b"]));
}

test("one unread reply keeps the entire post in the regular pane", () => {
  const settings = { regular, settled: regular };
  assert.equal(matches([parent, reply], false, "regular", settings), true);
  assert.equal(matches([parent, reply], false, "settled", settings), false);
  assert.equal(matches([parent, { ...reply, unread: false }], false, "settled", settings), true);
});

test("pane visibility and filters are independent", () => {
  const settings = { regular: { ...regular, visible: false }, settled };
  assert.equal(matches([reply], true, "regular", settings), false);
  assert.equal(matches([parent], true, "settled", settings), true);
  assert.equal(matches([parent], false, "settled", settings), false);
});

test("mentions and VIPs include replies and distinguish DMs from posts", () => {
  function selected(messages, direct) {
    return Object.keys(filters).filter((filter) =>
      matches(messages, direct, "regular", { regular: { ...regular, filter }, settled }),
    );
  }
  assert.deepEqual(selected([parent, reply], false), ["all", "attention", "vip", "channel"]);
  assert.deepEqual(selected([{ ...parent, unread: true }], true), ["all", "attention", "dm"]);
  assert.deepEqual(selected([{ ...parent, unread: true }], false), ["all", "channel"]);
});

test("interleaves activity in milliseconds and keeps code groups together", async () => {
  const { interleave } = await import("./src/inbox.ts");
  const code = [
    { time: 1000, rows: ["older"] },
    { time: 3000, rows: ["group", "member"] },
  ];
  const slack = [
    { time: 4000, rows: ["new reply"] },
    { time: 2000, rows: ["DM"] },
  ];
  assert.deepEqual(interleave(code, slack), ["new reply", "group", "member", "DM", "older"]);
  assert.deepEqual(interleave(code, []), ["older", "group", "member"]);
  assert.deepEqual(interleave([], slack), ["new reply", "DM"]);
});

import { partitionReminders } from "./src/inbox.ts";
test("local snoozes wake at the deadline and after resuming without losing message targets", () => {
  const saved = JSON.parse(
    JSON.stringify({ a: { until: 300, ts: "1" }, b: { until: 200, ts: "2" } }),
  );
  assert.deepEqual(
    partitionReminders(saved, 100).sleeping.map(([id]) => id),
    ["b", "a"],
  );
  assert.deepEqual(partitionReminders(saved, 200).due, [["b", saved.b]]);
  assert.deepEqual(partitionReminders(saved, 500).due, Object.entries(saved));
  assert.deepEqual(partitionReminders({}, 500).due, []);
});
