import test from "node:test";
import assert from "node:assert/strict";
import { markerAction, readKey, readPlan, updateMark, settleMessages } from "./src/readState.ts";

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
test("DM discussions advance only through complete, gap-free history", () => {
  assert.equal(plan({ 10: "seen", 12: "seen" }, { direct: true }).advance.get("C"), "10");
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
test("settle clears manual unread only for the selected row and keeps new replies unread", () => {
  const marks = settleMessages(
    { C: { 12: "unread" }, D: { 10: "unread" } },
    "C",
    channel.messages.filter((m) => m.ts !== "11"),
  );
  assert.deepEqual([...plan(marks.C).unread.get("C")], ["11"]);
  assert.equal(marks.D[10], "unread");
  assert.equal(plan(marks.C).advance.get("C"), "10");
  assert.ok(
    plan(marks.C, { messages: [...channel.messages, { ts: "13", thread_ts: "10" }] })
      .unread.get("C")
      .has("13"),
  );
});
test("unknown Slack read cursors do not flood the inbox or advance Slack", () => {
  for (const last_read of ["", "0", "0000000000.000000"]) {
    const result = plan({ 10: "seen", 12: "unread" }, { last_read });
    assert.deepEqual([...result.unread.get("C")], ["12"]);
    assert.equal(result.advance.size, 0);
  }
});

test("Slack unread-ignore notices stay settled without hiding replies or manual marks", () => {
  const notice = { ts: "10", user: "USLACKBOT", subtype: "tabbed_canvas_updated_unread_ignore" };
  const reply = { ts: "11", thread_ts: "10", user: "A" };
  assert.equal(plan({}, { messages: [notice] }).unread.get("C").size, 0);
  assert.deepEqual([...plan({}, { messages: [notice, reply] }).unread.get("C")], ["11"]);
  assert.deepEqual([...plan({ 10: "unread" }, { messages: [notice] }).unread.get("C")], ["10"]);
  assert.equal(
    plan({}, { messages: [{ ...notice, subtype: "bot_message" }] }).unread.get("C").size,
    1,
  );
});

test("only the first unread marker can advance and earlier messages can move it back", () => {
  assert.equal(markerAction("10"), "unread");
  assert.equal(markerAction("10", "10"), "seen");
  assert.equal(markerAction("10.000001", "10"), undefined);
  assert.equal(markerAction("9.999999", "10"), "unread");
});

test("a thread read cursor excludes already-read replies while preserving manual unread", () => {
  const messages = [
    { ts: "10", last_read: "12" },
    { ts: "12", thread_ts: "10" },
    { ts: "13", thread_ts: "10" },
  ];
  assert.deepEqual([...plan({}, { messages }).unread.get("C")], ["10", "13"]);
  assert.ok(plan({ 12: "unread" }, { messages }).unread.get("C").has("12"));
});

import { membershipText, sidebarPreview } from "./src/mentions.ts";
test("own posts and replies ignore stale unread marks, keeping incoming replies visible", () => {
  const messages = [
    { ts: "10", user: "U", text: "My post" },
    { ts: "11", user: "V", thread_ts: "10", text: "Their reply" },
    { ts: "12", user: "U", thread_ts: "10", text: "My reply" },
  ];
  const row = { threadRoot: "10", messages, preview: "My post" };
  for (const direct of [false, true]) {
    const marks = { 10: "unread", 12: "unread" };
    const result = plan(marks, { direct, messages });
    const unread = result.unread.get("C");
    assert.deepEqual([...unread], ["11"]);
    assert.equal(
      sidebarPreview(row, { viewer: "U", users: {} }, (ts) => unread.has(ts)),
      "Their reply",
    );
    assert.equal(result.advance.size, 0);
    assert.equal(plan(marks, { direct, messages, last_read: "0" }).unread.get("C").size, 0);
    assert.equal(plan({ ...marks, 11: "seen" }, { direct, messages }).unread.get("C").size, 0);
  }
});

test("membership notices identify participants and only replies count as unread", () => {
  const join = {
    ts: "10",
    subtype: "channel_join",
    user: "U1",
    inviter: "U2",
    text: "<@U1> was added to <#C> by <@U2>. Also, <@U3> joined.",
  };
  assert.equal(membershipText(join, channel), join.text);
  assert.equal(
    membershipText({ ...join, subtype: "group_join", text: "" }, { id: "G", direct: true }),
    "<@U1> was added to this conversation by <@U2>.",
  );
  const leave = { ts: "11", user: "U3", subtype: "group_leave" };
  assert.deepEqual(
    [
      ...plan(
        {},
        { messages: [join, leave, { ts: "12", user: "U4", thread_ts: "10" }] },
      ).unread.get("C"),
    ],
    ["12"],
  );
});
