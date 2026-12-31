import test from "node:test";
import assert from "node:assert/strict";
import { inPane, filters, keepUnreadActive } from "./src/inbox.ts";

const parent = { author: "a", mentions: [], unread: false };
const reply = { author: "b", mentions: ["me"], unread: true };
const regular = { visible: true, filter: "all" };
const settled = { visible: true, filter: "dm" };
function matches(messages, direct, pane, settings, isSettled = false) {
  return inPane({ messages, direct, settled: isSettled }, pane, settings, "me", new Set(["b"]));
}

test("reading the final reply keeps a thread active until explicit settlement", () => {
  const settings = { regular, settled: regular };
  assert.equal(matches([parent, reply], false, "regular", settings), true);
  assert.equal(matches([parent, reply], false, "settled", settings), false);
  const read = [parent, { ...reply, unread: false }];
  assert.equal(matches(read, false, "regular", settings), true);
  assert.equal(matches(read, false, "settled", settings), false);
  assert.equal(matches(read, false, "settled", settings, true), true);
});

test("pane visibility and filters are independent", () => {
  const settings = { regular: { ...regular, visible: false }, settled };
  assert.equal(matches([reply], true, "regular", settings), false);
  assert.equal(matches([parent], true, "settled", settings, true), true);
  assert.equal(matches([parent], false, "settled", settings, true), false);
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

import { mentionAt, matchingUsers } from "./src/mentions.ts";
test("workspace mentions match at the caret without matching email or existing Slack tokens", () => {
  assert.deepEqual(mentionAt("@", 1), { start: 0, end: 1, term: "" });
  assert.deepEqual(mentionAt("Hi (@Zoë) next", 7), { start: 4, end: 8, term: "zo" });
  assert.equal(mentionAt("me@example", 10), null);
  assert.equal(mentionAt("<@U12>", 5), null);
  assert.deepEqual(matchingUsers({ U1: "Other Ben", U2: "Ben", U3: "Ben" }, "ben"), [
    "U2",
    "U3",
    "U1",
  ]);
  assert.equal(
    matchingUsers(
      Object.fromEntries(Array.from({ length: 500 }, (_, i) => ["U" + i, "Person " + i])),
      "",
    ).length,
    500,
  );
});

import { groupPosts, recentEmoji, roomTimeline } from "./src/inbox.ts";
test("DMs, group DMs and channels isolate each discussion and group standalone posts", () => {
  const posts = [
    { ts: "1" },
    { ts: "2" },
    { ts: "3", thread_ts: "1" },
    { ts: "4", reply_count: 3 },
    { ts: "5" },
    { ts: "3", thread_ts: "1" },
  ];
  for (const room of ["C", "D", "G"]) {
    const groups = groupPosts(room, posts);
    assert.deepEqual([...groups.keys()], ["1", room, "4"]);
    assert.deepEqual(
      groups.get(room).map((m) => m.ts),
      ["2", "5"],
    );
    assert.deepEqual(
      groups.get("1").map((m) => m.ts),
      ["1", "3"],
    );
    assert.deepEqual(
      groups.get("4").map((m) => m.ts),
      ["4"],
    );
    const timeline = roomTimeline(groups, room);
    assert.deepEqual(
      timeline.messages.map((m) => m.ts),
      ["1", "2", "4", "5"],
    );
    assert.deepEqual(
      [...timeline.replies],
      [
        ["1", 1],
        ["4", 3],
      ],
    );
    assert.deepEqual(
      roomTimeline(groupPosts(room, [{ ts: "2", thread_ts: "1" }]), room).messages,
      [],
    );
    const sending = groupPosts(room, posts, ["2"]);
    assert.deepEqual(
      sending.get(room).map((m) => m.ts),
      ["5"],
    );
    assert.deepEqual(
      sending.get("2").map((m) => m.ts),
      ["2"],
    );
  }
});
test("recent emoji promote repeats and keep a bounded list", () => {
  assert.deepEqual(recentEmoji(["wave", "custom"], "custom"), ["custom", "wave"]);
  assert.equal(
    recentEmoji(
      Array.from({ length: 20 }, (_, i) => String(i)),
      "wave",
    ).length,
    16,
  );
});

import { destinations } from "./src/inbox.ts";
test("conversation names rank exact matches before prefixes and group participants", () => {
  const rooms = [
    { id: "D1", name: "Sam, Alex", direct: true },
    { id: "C1", name: "alex-team", direct: false },
  ];
  assert.deepEqual(destinations(rooms, "Alex"), [rooms[1], rooms[0]]);
  assert.deepEqual(destinations(rooms, "#AL"), [rooms[1]]);
  assert.deepEqual(destinations(rooms, "@alex sam"), [rooms[0]]);
  assert.deepEqual(destinations(rooms, "missing"), []);
  const dm = { id: "D2", name: "Alex", direct: true };
  const channel = { id: "C2", name: "alex", direct: false };
  const all = [...rooms, dm, channel];
  assert.deepEqual(destinations(all, "Alex"), [dm, channel, rooms[1], rooms[0]]);
  assert.deepEqual(destinations(all, "@ALEX"), [dm, rooms[0]]);
  assert.deepEqual(destinations(all, "#alex"), [channel, rooms[1]]);
  assert.deepEqual(destinations(all, "alex team"), [rooms[1]]);
});

import { mentions, visibleUnread } from "./src/inbox.ts";
test("muted conversations surface only unread direct mentions, including nested Slack rich text", () => {
  const rich = {
    blocks: [
      {
        type: "rich_text",
        elements: [{ type: "rich_text_section", elements: [{ type: "user", user_id: "me" }] }],
      },
    ],
  };
  for (const direct of [true, false]) {
    const messages = [
      { text: "<@me>", read: true },
      { text: "<!channel> <@other>" },
      { text: "ordinary" },
    ];
    function check(list, pane) {
      return matches(
        list.map((m) => ({
          author: "a",
          mentions: mentions(m),
          unread: visibleUnread(!m.read, true, mentions(m), "me"),
        })),
        direct,
        pane,
        { regular, settled: regular },
        !list.some((m) => visibleUnread(!m.read, true, mentions(m), "me")),
      );
    }
    assert.equal(check(messages, "regular"), false);
    assert.equal(check(messages, "settled"), true);
    assert.equal(check([...messages, rich], "regular"), true);
    assert.equal(check([...messages, { text: "<@me|name>" }], "settled"), false);
  }
  assert.equal(visibleUnread(true, false, [], "me"), true);
});

import { syncedSend } from "./src/inbox.ts";
test("outbox reconciles an early echo or confirmed timestamp only in its destination", () => {
  const send = { channel: "C", client_msg_id: "one" };
  const channels = [{ id: "C", messages: [{ ts: "1", client_msg_id: "one" }, { ts: "2" }] }];
  assert.ok(syncedSend(send, channels));
  assert.ok(syncedSend({ ...send, client_msg_id: "two", confirmed: "2" }, channels));
  assert.equal(syncedSend({ ...send, channel: "D", confirmed: "1" }, channels), false);
  assert.equal(syncedSend({ ...send, client_msg_id: "two" }, channels), false);
});

test("only unread activity admits a row, and reading it keeps it active across reloads", () => {
  const old = { id: "C:1", latest: "10" },
    dm = { id: "D:D", latest: "11" };
  const start = keepUnreadActive(new Set(), [old, dm], (r) => r === old);
  assert.deepEqual([...start], [dm.id]);
  const saved = new Set(JSON.parse(JSON.stringify([...start])));
  const later = [{ ...old, latest: "100" }, dm];
  assert.equal(
    keepUnreadActive(saved, later, () => true),
    saved,
  );
  saved.delete(dm.id);
  assert.deepEqual([...keepUnreadActive(saved, later, () => true)], []);
  assert.deepEqual([...keepUnreadActive(saved, later, (r) => r.id !== dm.id)], [dm.id]);
});
test("a file share replaces its optimistic preview by Slack file id", () => {
  assert.ok(
    syncedSend({ client_msg_id: "local", channel: "C", fileId: "F1" }, [
      { id: "C", messages: [{ ts: "2", files: [{ id: "F1" }] }] },
    ]),
  );
});

import { withReaction } from "./src/inbox.ts";
test("optimistic reactions preserve other users, handle partial counts and reconcile once", () => {
  const original = [{ name: "wave", count: 5, users: ["U2"] }];
  const added = withReaction(original, "U1", "wave", true);
  assert.deepEqual(added, [{ name: "wave", count: 6, users: ["U2", "U1"] }]);
  assert.equal(withReaction(added, "U1", "wave", true), added);
  assert.deepEqual(withReaction(added, "U1", "wave", false), original);
  const custom = withReaction(original, "U1", "custom", true);
  assert.deepEqual(withReaction(custom, "U1", "custom", false), original);
  assert.equal(original.length, 1);
});

import { paletteRank } from "./src/inbox.ts";
test("palette prioritizes people, group DMs and channels before discussions", () => {
  const dm = { direct: true, user: "U1" },
    group = { direct: true },
    channel = { direct: false };
  assert.deepEqual(
    [
      paletteRank(dm, false),
      paletteRank(group, false),
      paletteRank(channel, false),
      paletteRank(dm, true),
      paletteRank(group, true),
      paletteRank(channel, true),
    ],
    [0, 1, 2, 3, 3, 3],
  );
});

import { hasNewUnread } from "./src/inbox.ts";
test("settlement ignores backfilled replies and newer read activity until a new unread arrives", () => {
  const messages = [{ ts: "10" }, { ts: "12" }, { ts: "13" }];
  assert.equal(
    hasNewUnread(messages, "12", (ts) => ts === "10"),
    false,
  );
  assert.equal(
    hasNewUnread(messages, "12", (ts) => ts === "13"),
    true,
  );
  assert.equal(
    hasNewUnread(messages, undefined, (ts) => ts === "10"),
    true,
  );
});

import { githubFile, messageLinkKind, resolveFile } from "./src/inbox.ts";
test("message routing limits interception to GitHub PRs and Linear tickets", () => {
  assert.equal(messageLinkKind("https://github.com/o/r/pull/21/files#diff-abc"), "github");
  assert.equal(messageLinkKind("https://linear.app/acme/issue/DEV-21/task?x=y"), "linear");
  for (const link of [
    "https://github.com/o/r/issues/21",
    "https://github.com/o/r/pull/21x",
    "https://linear.app/acme/project/foo",
    "https://linear.app.evil.test/a/issue/DEV-1",
    "https://example.com@github.com/o/r/pull/1",
    "http://github.com/o/r/pull/1",
  ])
    assert.equal(messageLinkKind(link), undefined);
});

test("commit file links retain decoded paths and right-side diff lines", () => {
  const base = "https://github.com/org/repo/blob/";
  assert.deepEqual(githubFile(new URL(base + "dee3e3e4/src/one%20two.ts#L12-L19")), {
    repository: "org/repo",
    commit: "dee3e3e4",
    path: "src/one two.ts",
    lines: "R12-R19",
  });
  for (const tail of ["main/file", "abcdef/file", "abcdef12/%XX"])
    assert.equal(githubFile(new URL(base + tail)), undefined);
});

test("PR search verifies the commit before revealing the linked file", async () => {
  const url = "https://github.com/org/repo/blob/dee3e3e4/src/example.ts#L7";
  assert.equal(messageLinkKind(url), "github");
  const row = { repository: "org/repo", host: "github.com", number: 12, projectId: "P" };
  const list = async ({ input }) => {
    assert.equal(input.query, "dee3e3e4");
    return { _tag: "Success", value: { entries: [row] } };
  };
  const activity = async () => ({
    _tag: "Success",
    value: { commits: [{ oid: "dee3e3e4abcdef" }] },
  });
  const { createHash } = await import("node:crypto");
  assert.equal(
    await resolveFile(url, "E", list, activity),
    "https://github.com/org/repo/pull/12/files#diff-" +
      createHash("sha256").update("src/example.ts").digest("hex") +
      "R7",
  );
  assert.equal(
    await resolveFile(url, "E", list, async () => ({ _tag: "Success", value: { commits: [] } })),
    undefined,
  );
  assert.equal(
    await resolveFile(
      url,
      "E",
      async () => ({ _tag: "Success", value: { entries: [row, row] } }),
      activity,
    ),
    undefined,
  );
});
