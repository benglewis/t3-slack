import test from "node:test";
import assert from "node:assert/strict";
import { readKey, readPlan, updateMark } from "./src/readState.ts";

const channel = {
  id: "C",
  direct: false,
  last_read: "9.000000",
  complete: true,
  messages: [{ ts: "12", thread_ts: "10" }, { ts: "11" }, { ts: "10" }],
};
const snapshot = { team: "T", viewer: "U", channels: [channel] };
const plan = (marks, changes = {}) =>
  readPlan({ ...snapshot, channels: [{ ...channel, ...changes }] }, { C: marks });

test("a reply keeps the chain unread, blocking cursor movement across an unseen post", () => {
  const partial = plan({ 10: "seen", 11: "seen" });
  assert.deepEqual([...partial.unread.get("C")], ["12"]);
  assert.equal(partial.advance.size, 0);
  assert.equal(plan({ 10: "seen", 12: "seen" }).advance.get("C"), "10");
  assert.equal(plan({ 10: "seen", 11: "seen", 12: "seen" }).advance.get("C"), "11");
});
test("DM chains settle together and partial history never advances Slack", () => {
  assert.equal(plan({ 10: "seen", 11: "seen" }, { direct: true }).unread.get("C").size, 1);
  assert.equal(plan({ 10: "seen", 11: "seen", 12: "seen" }, { complete: false }).advance.size, 0);
});
test("manual unread persists below the Slack cursor and is account specific", () => {
  const marks = updateMark({}, "C", "10", "unread");
  const restored = JSON.parse(JSON.stringify(marks));
  assert.notEqual(readKey(snapshot), readKey({ ...snapshot, viewer: "V" }));
  assert.notEqual(readKey(snapshot), readKey({ ...snapshot, team: "S" }));
  assert.equal(plan(restored.C, { last_read: "12" }).unread.get("C").has("10"), true);
  assert.equal(
    plan(updateMark(restored, "C", "10", "seen").C, { last_read: "12" }).unread.get("C").size,
    0,
  );
});
import { visibleMessage } from "./src/readState.ts";
test("visibility excludes hidden windows, overlays, clipped edges and zero-sized rows", () => {
  const rect = { height: 60, width: 300 };
  assert.equal(visibleMessage(rect, rect, true, true), true);
  assert.equal(visibleMessage(rect, rect, false, true), false);
  assert.equal(visibleMessage(rect, rect, true, false), false);
  assert.equal(visibleMessage(rect, { ...rect, height: 2 }, true, true), false);
  assert.equal(visibleMessage({ ...rect, width: 0 }, rect, true, true), false);
  assert.equal(
    visibleMessage({ ...rect, height: 1000 }, { ...rect, height: 200 }, true, true),
    true,
  );
});
test("unknown Slack read cursors do not flood the inbox or advance Slack", () => {
  for (const last_read of ["", "0", "0000000000.000000"]) {
    const result = plan({ 10: "seen", 12: "unread" }, { last_read });
    assert.deepEqual([...result.unread.get("C")], ["12"]);
    assert.equal(result.advance.size, 0);
  }
});
