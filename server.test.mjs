import assert from "node:assert/strict";
import test from "node:test";
import { companion, handler, history, slackClient, reconcileReplies } from "./server.mjs";

test("pages history and nested replies, deduplicates broadcasts and reuses unchanged threads", async () => {
  const parent = { ts: "1", reply_count: 2, latest_reply: "3" };
  const second = { ts: "3", thread_ts: "1" };
  let requests = 0;
  async function call(method, { cursor, latest }) {
    if (method === "conversations.info") return { channel: { last_read: "1" } };
    if (method === "conversations.history")
      return latest
        ? { messages: [parent] }
        : { messages: [second], response_metadata: { next_cursor: "more" } };
    requests++;
    return cursor
      ? { messages: [second] }
      : {
          messages: [parent, { ts: "2", thread_ts: "1" }],
          response_metadata: { next_cursor: "next" },
        };
  }
  const first = await history(call, "C");
  assert.equal(first.complete, false);
  const row = await history(call, "C", first, false, "older");
  assert.equal(row.complete, true);
  assert.deepEqual(
    row.messages.map((m) => m.ts),
    ["1", "2", "3"],
  );
  const recent = async (method, params) =>
    method === "conversations.history" ? { messages: [second, parent] } : call(method, params);
  assert.deepEqual(await history(recent, "C", row), row);
  assert.equal(requests, 2);
});

test("missing cursors and truncated pages cannot advance reads", async () => {
  const row = await history(
    async (method) => (method === "conversations.info" ? { channel: {} } : { messages: [] }),
    "D",
  );
  assert.equal(row.complete, false);
  await assert.rejects(
    history(
      async (method) =>
        method === "conversations.info"
          ? { channel: { last_read: "2" } }
          : { messages: [], has_more: true },
      "D",
    ),
    /incomplete_page/,
  );
  const dispatch = companion(async () => assert.fail("unexpected Slack request"));
  await assert.rejects(
    dispatch("conversations.mark", { channel: "C", ts: "3" }),
    /incomplete_history/,
  );
  await assert.rejects(dispatch("chat.delete", {}), /invalid_request/);
});

test("only paired frontend requests reach the companion", async () => {
  let calls = 0;
  const api = handler(async () => {
    calls++;
    return { ok: true };
  }, "pair");
  async function request(origin, code, method = "POST") {
    const req = {
      method,
      url: "/api",
      headers: { origin, host: "127.0.0.1:47477", authorization: "Bearer " + code },
      setEncoding() {},
      async *[Symbol.asyncIterator]() {
        yield '{"method":"snapshot"}';
      },
    };
    const res = {
      status: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      writeHead(status) {
        this.status = status;
        return this;
      },
      end() {},
    };
    await api(req, res);
    if (origin === undefined) {
      assert.equal(res.headers["Access-Control-Allow-Origin"], "t3code://app");
      assert.equal(res.headers["Access-Control-Allow-Headers"], "Authorization, Content-Type");
      assert.equal(res.headers["Access-Control-Allow-Methods"], "POST");
    }
    return res.status;
  }
  assert.equal(await request("https://example.com", "pair"), 403);
  assert.equal(await request("t3code://app", "wrong"), 401);
  assert.equal(await request("t3code://app", "pair"), 200);
  assert.equal(await request(undefined, "", "OPTIONS"), 204);
  assert.equal(await request(undefined, "wrong"), 401);
  assert.equal(await request(undefined, "pair"), 200);
  assert.equal(calls, 2);
});

test("writes use JSON and never retry ambiguous failures", async () => {
  let count = 0;
  const call = slackClient("test", async (url, options) => {
    count++;
    assert.equal(url.href, "https://slack.com/api/chat.postMessage");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer test");
    assert.deepEqual(JSON.parse(options.body), { text: "Hello" });
    return new Response("", { status: 503 });
  });
  await assert.rejects(call("chat.postMessage", { text: "Hello" }), /slack_http_503/);
  assert.equal(count, 1);
});

test("unchanged polls omit Slack history and directory data", async () => {
  const dispatch = companion(async (method) => {
    switch (method) {
      case "auth.test":
        return { user_id: "U", team_id: "T" };
      case "users.list":
        return { members: [] };
      case "emoji.list":
        return { emoji: {} };
      case "users.conversations":
        return { channels: [{ id: "C", name: "test" }] };
      case "conversations.info":
        return { channel: { last_read: "1" } };
      case "conversations.history":
        return { messages: [{ ts: "2", text: "hello" }] };
      default:
        assert.fail(method);
    }
  });
  const initial = await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  const update = await dispatch("snapshot", { since: initial.revision });
  assert.equal(update.channels[0].messages[0].text, "hello");
  const unchanged = await dispatch("snapshot", { since: update.revision });
  assert.deepEqual(unchanged.channels, []);
  assert.equal(unchanged.users, undefined);
  assert.equal((await dispatch("snapshot")).channels.length, 1);
});

test("history preserves channel and group notices alongside their replies", async () => {
  const result = await history(async (method) => {
    if (method === "conversations.info") return { channel: { last_read: "1" } };
    if (method === "conversations.replies")
      return { messages: [{ ts: "4", thread_ts: "2", text: "Welcome" }] };
    return {
      messages: [
        { ts: "2", subtype: "channel_join", reply_count: 1 },
        { ts: "3", subtype: "group_join" },
        { ts: "5", text: "Sam has joined the channel" },
      ],
    };
  }, "C");
  assert.deepEqual(
    result.messages.map((m) => m.ts),
    ["2", "3", "4", "5"],
  );
  assert.equal(result.complete, true);
});

test("recent pass prioritizes unread channels, then DMs, deferring read pages and replies", async () => {
  const requests = [];
  const dispatch = companion(async (method, p) => {
    switch (method) {
      case "auth.test":
        return { user_id: "U", team_id: "T" };
      case "users.list":
        return { members: [] };
      case "emoji.list":
        return { emoji: {} };
      case "users.conversations":
        return { channels: [{ id: "C" }, { id: "D", is_im: true }, { id: "A", unread_count: 2 }] };
      case "conversations.info":
        return { channel: { last_read: "5" } };
      case "conversations.history":
        requests.push([p.channel, p.limit, p.latest]);
        if (p.latest) return { messages: [{ ts: "3" }] };
        return {
          messages: [
            p.channel === "A" ? { ts: "8" } : { ts: "4", reply_count: 1, latest_reply: "5" },
          ],
          has_more: true,
        };
      case "conversations.replies":
        requests.push(["thread", p.channel]);
        return { messages: [{ ts: "5", thread_ts: "4" }] };
      default:
        assert.fail(method);
    }
  });
  const start = await dispatch("snapshot");
  assert.equal(start.progress.total, 3);
  await new Promise((resolve) => setImmediate(resolve));
  const done = await dispatch("snapshot");
  assert.equal(done.loading, false);
  assert.deepEqual(requests, [
    ["A", 15, undefined],
    ["D", 15, undefined],
    ["thread", "D"],
    ["C", 15, undefined],
    ["A", 50, "8"],
  ]);
  await dispatch("thread", { channel: "C", ts: "4" });
  await dispatch("older", { channel: "C" });
  assert.deepEqual(requests.slice(-2), [
    ["thread", "C"],
    ["C", 50, "4"],
  ]);
  assert.deepEqual(
    (await dispatch("snapshot")).channels[0].messages.map((m) => m.ts),
    ["3", "4", "5"],
  );
});

test("zero display count settles old history and group DMs show the other members", async () => {
  const calls = [];
  const dispatch = companion(async (method, params) => {
    switch (method) {
      case "auth.test":
        return { user_id: "U", team_id: "T" };
      case "users.list":
        return {
          members: [
            { id: "U", name: "Me" },
            { id: "A", profile: { display_name: "Ada" } },
            { id: "B", real_name: "Benji" },
          ],
        };
      case "emoji.list":
        return { emoji: {} };
      case "users.conversations":
        return {
          channels: [
            { id: "G", is_mpim: true, name: "mpdm-me--ada--benji-1" },
            { id: "C", name: "general" },
          ],
        };
      case "conversations.members":
        return { members: ["U", "A", "B"] };
      case "conversations.info":
        return {
          channel: {
            last_read: "1735689600.000000",
            unread_count: params.channel === "G" ? 9 : 0,
            ...(params.channel === "G" ? { unread_count_display: 0 } : {}),
          },
        };
      case "conversations.history":
        calls.push(params);
        return { messages: [{ ts: "1740000000.000000", user: "A" }], has_more: !params.latest };
      default:
        throw Error("unexpected_request");
    }
  });
  await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  const snapshot = await dispatch("snapshot");
  assert.equal(snapshot.channels[0].name, "Ada, Benji");
  assert.equal(snapshot.channels[1].name, "general");
  assert.equal(calls.length, 2);
  for (const row of snapshot.channels) {
    assert.equal(row.last_read, "0");
    assert.equal(row.complete, false);
    assert.equal(row.messages.length, 1);
  }
  await assert.rejects(
    dispatch("conversations.mark", { channel: "G", ts: "1740000000.000000" }),
    /incomplete_history/,
  );
});

test("older messages with a positive unread count keep their Slack cursor", async () => {
  const cursor = "1735689600.000000";
  const row = await history(
    async (method) =>
      method === "conversations.info"
        ? { channel: { last_read: cursor, unread_count_display: 1 } }
        : { messages: [{ ts: "1740000000.000000", user: "A" }] },
    "C",
  );
  assert.equal(row.last_read, cursor);
  assert.equal(row.complete, true);
  assert.ok(!row.caughtUp);
});

test("image previews use authenticated Slack thumbnails and reject redirects and non-images", async () => {
  let requests = 0;
  const client = slackClient("fake", async (url, options) => {
    requests++;
    assert.equal(url.href, "https://files.slack.com/thumb");
    assert.equal(options.headers.Authorization, "Bearer fake");
    assert.equal(options.redirect, "error");
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { "Content-Type": requests === 1 ? "image/png" : "text/html" },
    });
  });
  const file = {
    thumb_720: "https://files.slack.com/thumb",
    url_private: "https://files.slack.com/full",
  };
  assert.deepEqual((await client.image(file)).bytes, Buffer.from([1, 2, 3]));
  await assert.rejects(client.image(file), /image_unavailable/);
  await assert.rejects(client.image({ url_private: "https://example.com/" }), /invalid_image/);
  const dispatch = companion(client);
  await assert.rejects(dispatch("image", { channel: "C", ts: "1", file: "F" }), /unknown_image/);
  assert.equal(requests, 2);
});

test("search runs on request, opens the parent of a match and refreshes reactions", async () => {
  const calls = [];
  const dispatch = companion(async (method, params) => {
    calls.push(method);
    switch (method) {
      case "auth.test":
        return { user_id: "U", team_id: "T" };
      case "users.list":
        return { members: [] };
      case "emoji.list":
        return { emoji: {} };
      case "users.conversations":
        return { channels: [{ id: "C" }] };
      case "conversations.info":
        return { channel: { last_read: "9" } };
      case "conversations.history":
        return { messages: [] };
      case "search.messages":
        return {
          messages: {
            matches: [
              {
                channel: { id: "C" },
                ts: "2",
                text: "example",
                permalink: "https://example.slack.com/archives/C/p2?thread_ts=1",
              },
              { channel: { id: "X" }, ts: "3" },
            ],
            paging: { pages: 2 },
          },
        };
      case "conversations.replies":
        return { messages: [{ ts: params.ts }, { ts: "2", thread_ts: "1" }] };
      case "reactions.add":
        return { ok: true };
      case "reactions.get":
        return { message: { reactions: [{ name: "heart", count: 2, users: ["U", "A"] }] } };
      default:
        assert.fail(method);
    }
  });
  await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!calls.includes("search.messages"));
  const { matches, more } = await dispatch("search", { query: "example" });
  assert.equal(more, true);
  assert.deepEqual(matches, [{ channel: "C", ts: "2", root: "1", text: "example" }]);
  await dispatch("openResult", matches[0]);
  await dispatch("reactions.add", { channel: "C", timestamp: "2", name: "heart" });
  const { channels } = await dispatch("snapshot");
  assert.equal(channels[0].messages[1].reactions[0].count, 2);
  assert.ok(!calls.includes("conversations.mark"));
});

import { sessions } from "./sessions.mjs";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as sessionRequest } from "./src/session.ts";
test("remembered device signs requests across restarts, revokes and expires", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-device-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "devices.json");
  let now = Date.now();
  const load = () => sessions(file, "test-account", () => now);
  let registry = load();
  const origin = "t3code://app";
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const key = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64");
  const { id } = registry.pair(origin, key);
  const temporary = registry.pair(origin);
  assert.equal(registry.authorize(origin, "Session " + temporary.id, ""), temporary.id);
  assert.ok(!readFileSync(file, "utf8").includes(temporary.id));
  let auth, body;
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    if (opts.headers.Authorization === "Session bootstrap")
      return Response.json({ epoch: registry.epoch });
    auth = opts.headers.Authorization;
    body = opts.body;
    return new Response(null, { status: registry.authorize(origin, auth, body) ? 200 : 401 });
  });
  const call = () => sessionRequest({ id, key: keys.privateKey }, "snapshot", {});
  assert.equal((await call()).status, 200);
  assert.equal(registry.authorize(origin, auth, body), undefined);
  registry = load();
  assert.equal(registry.authorize(origin, auth, body), undefined);
  assert.equal(registry.authorize(origin, "Session " + temporary.id, ""), undefined);
  assert.equal((await call()).status, 200);
  registry = sessions(file, "other-account");
  assert.equal((await call()).status, 401);
  now += 31 * 86400000;
  registry = load();
  assert.equal((await call()).status, 401);
  now = Date.now();
  registry = load();
  registry.revoke(id);
  registry = load();
  assert.equal((await call()).status, 401);
});

import { vault, receive, pollDelay } from "./sync.mjs";
import { readdirSync, writeFileSync } from "node:fs";
test("private cache survives restart, rejects corruption and separates accounts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "side-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = vault(dir, "account-a");
  store.write("room", { text: "private fixture" });
  const file = join(dir, readdirSync(dir)[0]);
  assert.ok(!readFileSync(file).includes("private fixture"));
  assert.equal(vault(dir, "account-b").read("room"), undefined);
  assert.equal(vault(dir, "account-a").read("room").text, "private fixture");
  const bytes = readFileSync(file);
  bytes[30] ^= 1;
  writeFileSync(file, bytes);
  assert.equal(store.read("room"), undefined);
  store.prune([]);
  assert.equal(readdirSync(dir).length, 0);
});
test("delta history retains earlier messages and never bridges an overflowing page", async () => {
  const previous = { messages: [{ ts: "1" }, { ts: "2" }], last_read: "1", before: "" };
  const load = (more) =>
    history(
      async (method, p) => {
        if (method === "conversations.info") return { channel: { last_read: "1" } };
        assert.equal(p.oldest, "2");
        assert.equal(p.inclusive, true);
        return {
          messages: more ? [{ ts: "9" }, { ts: "8" }] : [{ ts: "3" }, { ts: "2", text: "edited" }],
          has_more: more,
        };
      },
      "C",
      previous,
      false,
      "delta",
    );
  const result = await load(false);
  assert.deepEqual(
    result.messages.map((m) => m.ts),
    ["1", "2", "3"],
  );
  assert.equal(result.messages[1].text, "edited");
  const gap = await load(true);
  assert.equal(gap.complete, false);
  assert.equal(gap.before, "8");
});
test("socket envelopes are acknowledged, and only the affected channel is refreshed", async () => {
  let notify;
  let clock = 1800000000000;
  const calls = [];
  const dispatch = companion(
    async (method, p) => {
      if (method === "auth.test") return { team_id: "T", user_id: "U" };
      if (method === "emoji.list") return { emoji: {} };
      if (method === "users.list") return { members: [] };
      if (method === "users.conversations") return { channels: [{ id: "C" }, { id: "D" }] };
      if (method === "conversations.info")
        return { channel: { last_read: "1", unread_count_display: 0 } };
      if (method === "conversations.history") {
        calls.push(p.channel);
        return { messages: [{ ts: "1" }] };
      }
      assert.fail(method);
    },
    {
      now: () => clock,
      socket: (receiveEvent, status) => {
        notify = receiveEvent;
        status(true);
      },
    },
  );
  const poll = async () => {
    await dispatch("snapshot");
    await new Promise((resolve) => setImmediate(resolve));
  };
  await poll();
  clock += 60000;
  await poll();
  assert.deepEqual(calls, ["C", "D"]);
  const ack = [];
  const packet = {
    type: "events_api",
    envelope_id: "E",
    payload: { team_id: "T", event: { type: "message", channel: "D", ts: "2" } },
  };
  receive({ send: (s) => ack.push(JSON.parse(s)) }, JSON.stringify(packet), notify);
  notify(packet.payload);
  await poll();
  assert.deepEqual(ack, [{ envelope_id: "E" }]);
  assert.deepEqual(calls, ["C", "D", "D"]);
  notify({
    team_id: "T",
    event: {
      channel: "D",
      subtype: "message_changed",
      message: { ts: "1", text: "revised", edited: { ts: "3" } },
    },
  });
  const changed = await dispatch("snapshot");
  assert.equal(changed.channels.find((c) => c.id === "D").messages[0].text, "revised");
  assert.ok(
    pollDelay({ messages: [] }, false, clock) >
      pollDelay({ messages: [{ ts: String(clock / 1000) }] }, false, clock),
  );
});

import { cacheWindow } from "./sync.mjs";
test("bounded cache preserves an older history boundary", () => {
  const messages = Array.from({ length: 1100 }, (_, i) => ({ ts: String(i + 1) }));
  const result = cacheWindow({ messages, last_read: "1" });
  assert.equal(result.before, "101");
  assert.equal(result.messages.length, 1000);
});
test("restart uses cached directory and recent quiet rooms only after membership validation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "side-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = vault(dir, "test-account");
  let rooms = [{ id: "A" }, { id: "B" }],
    calls = [];
  const call = async (method, p) => {
    calls.push(method);
    if (method === "auth.test") return { user_id: "U", team_id: "T" };
    if (method === "users.list") return { members: [{ id: "U", profile: { image_48: "avatar" } }] };
    if (method === "emoji.list") return { emoji: {} };
    if (method === "users.conversations") return { channels: rooms };
    if (method === "conversations.info")
      return { channel: { last_read: "2", unread_count_display: 0 } };
    if (method === "conversations.history") return { messages: [{ ts: "1", text: p.channel }] };
    assert.fail(method);
  };
  await companion(call, { cache })("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  calls = [];
  rooms = [{ id: "A" }];
  const restored = await companion(call, { cache })("snapshot");
  assert.deepEqual(calls, ["auth.test", "users.conversations"]);
  assert.deepEqual(
    restored.channels.map((c) => c.messages[0].text),
    ["A"],
  );
  assert.equal(restored.avatars.U, "avatar");
  assert.equal(restored.channels[0].complete, false);
  assert.equal(cache.read("B"), undefined);
});

test("profile cards share presence checks and bound requests even in busy timelines", async () => {
  let count = 0;
  const dispatch = companion(async (method) => {
    if (method === "auth.test") return { user_id: "U0", team_id: "T" };
    if (method === "users.conversations") return { channels: [] };
    if (method === "emoji.list") return { emoji: {} };
    if (method === "users.list")
      return {
        members: Array.from({ length: 35 }, (_, i) => ({
          id: "U" + i,
          tz: "Europe/London",
          profile: { title: "Engineer", status_text: "In a meeting" },
        })),
      };
    if (method === "users.getPresence") {
      count++;
      return { presence: "active" };
    }
    assert.fail(method);
  });
  const snapshot = await dispatch("snapshot");
  assert.equal(snapshot.profiles.U0.status, "In a meeting");
  assert.equal(snapshot.profiles.U0.zone, "Europe/London");
  const get = (user) => dispatch("presence", { user });
  const results = await Promise.all([get("U0"), get("U0")]);
  assert.equal(results[0].presence, "active");
  assert.equal(count, 1);
  await Promise.all(Array.from({ length: 35 }, (_, i) => get("U" + i)));
  assert.equal(count, 30);
  await assert.rejects(get("unknown"), /unknown_user/);
});

test("encrypted channel and reply drafts survive restarts and clear independently", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-drafts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const call = async (method) => {
    if (method === "auth.test") return { user_id: "U", team_id: "T" };
    if (method === "users.list") return { members: [] };
    if (method === "emoji.list") return { emoji: {} };
    if (method === "users.conversations") return { channels: [{ id: "C" }] };
    if (method === "conversations.info")
      return { channel: { last_read: "1", unread_count_display: 0 } };
    if (method === "conversations.history") return { messages: [] };
    assert.fail(method);
  };
  const start = () => companion(call, { drafts: vault(dir, "token") });
  const first = start();
  await first("snapshot");
  await first("saveDraft", { channel: "C", text: "private fixture" });
  await first("saveDraft", { channel: "C", thread_ts: "2.3", text: "hello <@U>" });
  await assert.rejects(first("saveDraft", { channel: "D", text: "x" }), /invalid_draft/);
  assert.ok(!readFileSync(join(dir, readdirSync(dir)[0])).includes("private fixture"));
  const second = start();
  assert.deepEqual((await second("snapshot")).drafts, {
    "C:": "private fixture",
    "C:2.3": "hello <@U>",
  });
  await second("saveDraft", { channel: "C", text: "" });
  assert.deepEqual((await start()("snapshot")).drafts, { "C:2.3": "hello <@U>" });
});

test("timestamp launches the cached Slack reply in its workspace and rejects unknown targets", async () => {
  const links = [];
  const dispatch = companion(
    async (method) => {
      if (method === "auth.test") return { user_id: "U", team_id: "T" };
      if (method === "users.list") return { members: [] };
      if (method === "emoji.list") return { emoji: {} };
      if (method === "users.conversations") return { channels: [{ id: "C" }] };
      if (method === "conversations.info")
        return { channel: { last_read: "1", unread_count_display: 1 } };
      if (method === "conversations.history")
        return { messages: [{ ts: "1", reply_count: 1, latest_reply: "2.000001" }] };
      if (method === "conversations.replies")
        return { messages: [{ ts: "1" }, { ts: "2.000001", thread_ts: "1" }] };
      assert.fail(method);
    },
    { launch: (url) => links.push(url) },
  );
  await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  await dispatch("openMessage", { channel: "C", ts: "2.000001" });
  await assert.rejects(dispatch("openMessage", { channel: "C", ts: "3" }), /unknown_message/);
  assert.deepEqual(links, ["slack://channel?team=T&id=C&message=2.000001&thread_ts=1"]);
});

test("uploads reassemble in order, keep credentials off the upload host and share in a thread", async () => {
  const shared = [];
  const client = slackClient("test", async (url, options) => {
    if (url.hostname === "files.slack.com") {
      assert.equal(options.headers.Authorization, undefined);
      assert.deepEqual([...options.body], [1, 2, 3, 4]);
      return new Response("OK");
    }
    const method = url.pathname.split("/").at(-1);
    const json = (data) => Response.json({ ok: true, ...data });
    switch (method) {
      case "auth.test":
        return json({ user_id: "U", team_id: "T" });
      case "users.list":
        return json({ members: [] });
      case "users.conversations":
        return json({ channels: [{ id: "C" }] });
      case "emoji.list":
        return json({ emoji: {} });
      case "conversations.info":
        return json({ channel: { last_read: "1", unread_count_display: 0 } });
      case "conversations.history":
        return json({ messages: [] });
      case "files.getUploadURLExternal":
        assert.equal(options.body.get("filename"), "a.png");
        assert.equal(options.body.get("length"), "4");
        return json({ upload_url: "https://files.slack.com/upload/v1/mock", file_id: "F1" });
      case "files.completeUploadExternal":
        shared.push(Object.fromEntries(options.body));
        return json({});
      default:
        assert.fail(method);
    }
  });
  const dispatch = companion(client);
  await dispatch("snapshot");
  const { id } = await dispatch("uploadChunk", { name: "a.png", size: 4, offset: 0, data: "AQI=" });
  await assert.rejects(dispatch("uploadChunk", { id, offset: 1, data: "AwQ=" }), /invalid_offset/);
  const { fileId } = await dispatch("uploadChunk", { id, offset: 2, data: "AwQ=" });
  assert.equal(fileId, "F1");
  assert.equal(shared.length, 0);
  const files = [{ id: fileId, title: "a.png" }];
  await dispatch("shareFiles", {
    files,
    channel: "C",
    thread_ts: "1.2",
    blocks: [{ type: "rich_text" }],
  });
  assert.deepEqual(shared, [
    {
      channel_id: "C",
      thread_ts: "1.2",
      files: JSON.stringify(files),
      blocks: '[{"type":"rich_text"}]',
    },
  ]);
});
test("rejects oversized uploads and unexpected upload hosts", async () => {
  const client = slackClient("test", async () =>
    Response.json({ ok: true, upload_url: "https://example.org/upload/a", file_id: "F1" }),
  );
  const dispatch = companion(client);
  await assert.rejects(
    dispatch("uploadChunk", { name: "a", size: 26 * 1024 * 1024, offset: 0, data: "AQ==" }),
    /invalid_file/,
  );
  await assert.rejects(
    dispatch("uploadChunk", { name: "a", size: 1, offset: 0, data: "AQ==" }),
    /invalid_upload_url/,
  );
});

test("external users resolve from embedded profiles and deduplicated lookups without resending history", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-guest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = vault(dir, "fixture");
  const lookups = [];
  const call = async (method, p) => {
    switch (method) {
      case "auth.test":
        return { user_id: "U1", team_id: "T1" };
      case "users.conversations":
        return { channels: [{ id: "C1", name: "shared" }] };
      case "users.list":
        return {
          members: [
            { id: "U1", name: "Me" },
            { id: "U2", profile: { real_name: "Workspace guest" } },
          ],
        };
      case "emoji.list":
        return { emoji: {} };
      case "conversations.info":
        return { channel: { last_read: "1", unread_count_display: 0 } };
      case "conversations.history":
        return {
          messages: [
            {
              ts: "1",
              user: "U3",
              user_profile: { display_name: "Visiting author", image_48: "photo" },
              text: "<@U2> <@U4> <@U4> <@U5>",
              blocks: [
                {
                  type: "rich_text",
                  elements: [
                    {
                      type: "rich_text_section",
                      elements: [
                        { type: "user", user_id: "U4" },
                        { type: "user", user_id: "W6" },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
      case "users.info":
        lookups.push(p.user);
        if (p.user === "U5") throw Error("user_not_found");
        return {
          user: {
            id: p.user,
            profile: {
              real_name: "External " + p.user,
              image_72: "guest-photo",
              status_text: "Visiting",
              status_emoji: ":wave:",
              title: "Engineer",
              email: "private",
            },
          },
        };
      default:
        assert.fail(method);
    }
  };
  const dispatch = companion(call, { cache });
  const initial = await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  const history = await dispatch("snapshot", { since: initial.revision });
  await new Promise((resolve) => setImmediate(resolve));
  const update = await dispatch("snapshot", { since: history.revision });
  assert.equal(history.users.U3, "Visiting author");
  assert.equal(initial.users.U2, "Workspace guest");
  assert.deepEqual(update.channels, []);
  assert.equal(update.users.U4, "External U4");
  assert.equal(update.users.W6, "External W6");
  assert.equal(update.avatars.U4, "guest-photo");
  assert.equal(update.profiles.U3.status, "Visiting");
  assert.equal(update.profiles.U3.emoji, ":wave:");
  assert.equal(update.profiles.U4.title, "Engineer");
  assert.equal(update.profiles.U4.email, undefined);
  assert.equal((await dispatch("snapshot", { since: update.revision })).users, undefined);
  assert.deepEqual(lookups.sort(), ["U3", "U4", "U5", "W6"]);
  assert.equal(cache.read("directory").identity.users.U4, "External U4");
});

test("edits and confirmed deletes update only the viewer's cached message after Slack succeeds", async () => {
  const writes = [];
  const dispatch = companion(async (method, params) => {
    switch (method) {
      case "auth.test":
        return { user_id: "U", team_id: "T" };
      case "users.list":
        return { members: [] };
      case "emoji.list":
        return { emoji: {} };
      case "users.conversations":
        return { channels: [{ id: "C", name: "test" }] };
      case "conversations.info":
        return { channel: { last_read: "1" } };
      case "conversations.history":
        return {
          messages: [
            { ts: "2", user: "U", text: "old" },
            { ts: "3", user: "V", text: "other" },
          ],
        };
      case "chat.update":
      case "chat.delete":
        writes.push([method, params]);
        if (writes.length === 2) throw Error("cant_delete_message");
        return { ok: true };
      default:
        assert.fail(method);
    }
  });
  await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  const target = { channel: "C", ts: "2" };
  const texts = async () => (await dispatch("snapshot")).channels[0].messages.map((m) => m.text);
  for (const method of ["chat.update", "chat.delete"])
    await assert.rejects(dispatch(method, { ...target, ts: "3" }), /not_your_message/);
  await dispatch("chat.update", { ...target, text: "new", blocks: [] });
  await assert.rejects(dispatch("chat.delete", target), /cant_delete_message/);
  assert.deepEqual(await texts(), ["new", "other"]);
  await dispatch("chat.delete", { ...target, extra: true });
  assert.deepEqual(await texts(), ["other"]);
  assert.deepEqual(writes.at(-1), ["chat.delete", target]);
});

import { browserWorker, exactMatch } from "./browser-sync.mjs";
test("browser sync rejects ambiguous, newer, cross-workspace and unrelated notification links", () => {
  const cfg = { host: "example.slack.com" };
  const target = { channel: "C1", root: "1700000000.000001", ts: "1700000001.000002" };
  const url = "https://example.slack.com/archives/C1/p1700000001000002?thread_ts=" + target.root;
  assert.equal(exactMatch([[url]], cfg, target), 0);
  for (const rows of [
    [[url], [url]],
    [[url, url + "1"]],
    [[url.replace("example", "other")]],
    [[url.replace("C1", "C2")]],
    [[url.replace("000002", "000003")]],
    [[url.split("?")[0]]],
    [[url], [url.replace("000002", "000003")]],
  ])
    assert.equal(exactMatch(rows, cfg, target), -1);
});
test("browser queue is opt-in, cancels reopened threads and pauses on login failure", async () => {
  const data = new Map();
  const store = { read: (k) => data.get(k), write: (k, v) => data.set(k, v) };
  let launches = 0;
  const worker = browserWorker("", store, async () => {
    launches++;
    throw Error("login required");
  });
  const identity = { team: "T1", viewer: "U1" };
  const item = { channel: "C1", root: "1700000000.000001", ts: "1700000001.000002" };
  assert.equal(worker.enqueue(identity, item), false);
  data.set("config", { ...identity, id: "fixture" });
  assert.equal(worker.enqueue({ ...identity, viewer: "U2" }, item), false);
  worker.enqueue(identity, item);
  worker.enqueue(identity, item, true);
  await worker.run();
  assert.equal(launches, 0);
  worker.enqueue(identity, item);
  worker.enqueue(identity, item);
  await worker.run();
  await worker.run();
  assert.equal(launches, 1);
  assert.equal(data.get("queue").length, 1);
  assert.equal(data.get("status").paused, true);
});

test("invite only known users into channels and hand DM membership to Slack", async () => {
  const invites = [],
    links = [];
  const dispatch = companion(
    async (method, params) => {
      switch (method) {
        case "auth.test":
          return { team_id: "T", user_id: "U1" };
        case "users.list":
          return {
            members: [
              { id: "U2", name: "Ada" },
              { id: "U3", name: "Ben" },
            ],
          };
        case "emoji.list":
          return { emoji: {} };
        case "users.conversations":
          return {
            channels: [
              { id: "C1" },
              { id: "D1", is_im: true, user: "U2" },
              { id: "G1", is_mpim: true, members: ["U1", "U2"] },
            ],
          };
        case "conversations.info":
          return { channel: { last_read: "1" } };
        case "conversations.history":
          return { messages: [] };
        case "conversations.members":
          return { members: ["U1"] };
        case "conversations.invite":
          invites.push(params);
          return { ok: true };
        default:
          assert.fail(method);
      }
    },
    { launch: (url) => links.push(url) },
  );
  await dispatch("snapshot");
  assert.deepEqual((await dispatch("channelMembers", { channel: "C1" })).members, ["U1"]);
  for (const channel of ["D1", "G1"]) {
    await assert.rejects(dispatch("invitePeople", { channel, users: ["U3"] }), /not_a_channel/);
    await dispatch("openDM", { channel });
  }
  assert.deepEqual(links, ["slack://channel?team=T&id=D1", "slack://channel?team=T&id=G1"]);
  for (const users of [[], ["U4"], ["U2", "U2"], ["U1"]])
    await assert.rejects(dispatch("invitePeople", { channel: "C1", users }), /invalid_members/);
  await dispatch("invitePeople", { channel: "C1", users: ["U2", "U3"] });
  assert.deepEqual(invites, [{ channel: "C1", users: "U2,U3" }]);
});

test("preview approval is explicit, destination-bound, single-use and expires", async () => {
  let time = 0;
  const shares = [];
  const dispatch = companion(
    async (method) => {
      switch (method) {
        case "auth.test":
          return { team_id: "T1", user_id: "U1" };
        case "users.conversations":
          return { channels: [] };
        case "users.list":
          return { members: [] };
        case "emoji.list":
          return { emoji: {} };
        case "chat.postMessage":
          return { ok: true, ts: "1700000001.000002", channel: "C2" };
        default:
          assert.fail(method);
      }
    },
    {
      now: () => time,
      browser: {
        start() {},
        share: async (_, item) => {
          shares.push(item);
          return true;
        },
      },
    },
  );
  await dispatch("snapshot");
  const forward = () =>
    dispatch("chat.postMessage", {
      channel: "C2",
      text: "note\nhttps://example.slack.com/archives/C1/p1700000000000001",
      unfurl_links: true,
    });
  const { previewId: id } = await forward();
  assert.equal(shares.length, 0);
  await dispatch("showPreview", { id, channel: "C3" });
  assert.deepEqual(shares, [
    {
      host: "example.slack.com",
      source: "/archives/C1/p1700000000000001",
      channel: "C2",
      ts: "1700000001.000002",
      expires: 600000,
    },
  ]);
  await assert.rejects(dispatch("showPreview", { id }), /forward_expired/);
  const next = await forward();
  time = 600001;
  await assert.rejects(dispatch("showPreview", { id: next.previewId }), /forward_expired/);
  assert.equal(shares.length, 1);
});

test("a focused older DM thread refreshes while another room is stalled and coalesces polls", async () => {
  let clock = 1800000000000;
  let calls = 0;
  const gate = Promise.withResolvers();
  const parent = { ts: "1", reply_count: 1, latest_reply: "2" };
  const dispatch = companion(
    async (method, p) => {
      switch (method) {
        case "auth.test":
          return { team_id: "T", user_id: "U" };
        case "users.list":
          return { members: [] };
        case "users.conversations":
          return { channels: [{ id: "D", is_im: true, user: "U" }, { id: "C" }] };
        case "emoji.list":
          return { emoji: {} };
        case "conversations.info":
          if (p.channel === "C") await gate.promise;
          return { channel: { last_read: "1" } };
        case "conversations.history":
          return { messages: p.channel === "D" ? [{ ts: "4" }, { ts: "3" }, parent] : [] };
        case "conversations.replies":
          calls++;
          if (calls === 1) return { messages: [parent, { ts: "2", thread_ts: "1" }] };
          assert.equal(p.ts, "1");
          assert.equal(p.oldest, undefined);
          return {
            messages: [
              { ...parent, reply_count: 2, latest_reply: "5" },
              {
                ts: "2",
                thread_ts: "1",
                text: calls === 2 ? "updated" : "edited again",
                edited: { ts: calls === 2 ? "4.5" : "6" },
              },
              { ts: "5", thread_ts: "1" },
            ],
          };
        default:
          assert.fail(method);
      }
    },
    { now: () => clock },
  );
  await dispatch("snapshot");
  await new Promise((resolve) => setImmediate(resolve));
  const focus = "D:1";
  const first = await dispatch("snapshot", { focus });
  assert.equal(first.loading, true);
  await new Promise((resolve) => setImmediate(resolve));
  const next = await dispatch("snapshot", { focus, since: first.revision });
  assert.equal(next.channels.find((c) => c.id === "D").messages.at(-1).ts, "5");
  assert.equal(
    next.channels.find((c) => c.id === "D").messages.find((m) => m.ts === "2").text,
    "updated",
  );
  clock += 6500;
  await dispatch("snapshot", { focus });
  await new Promise((resolve) => setImmediate(resolve));
  const edited = await dispatch("snapshot", { focus, since: next.revision });
  assert.equal(
    edited.channels.find((c) => c.id === "D").messages.find((m) => m.ts === "2").text,
    "edited again",
  );
  assert.equal(calls, 3);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
});

test("delta history revisits a DM parent behind newer top-level posts", async () => {
  const parent = { ts: "1", reply_count: 1, latest_reply: "2" };
  const previous = {
    direct: true,
    messages: [parent, { ts: "2", thread_ts: "1" }, { ts: "3" }, { ts: "4" }],
  };
  const next = await history(
    async (method, p) => {
      if (method === "conversations.info") return { channel: { last_read: "1" } };
      if (method === "conversations.history") {
        assert.equal(p.oldest, undefined);
        return {
          messages: [{ ts: "4" }, { ts: "3" }, { ...parent, reply_count: 2, latest_reply: "5" }],
        };
      }
      return { messages: [parent, { ts: "2", thread_ts: "1" }, { ts: "5", thread_ts: "1" }] };
    },
    "D",
    previous,
    false,
    "delta",
  );
  assert.deepEqual(
    next.messages.map((m) => m.ts),
    ["1", "2", "3", "4", "5"],
  );
});

test("opening a one-person DM reuses it and sends no message", async () => {
  const opens = [];
  const dispatch = companion(async (method, params) => {
    switch (method) {
      case "auth.test":
        return { team_id: "T", user_id: "U1" };
      case "users.list":
        return { members: [{ id: "U2", name: "Pat" }] };
      case "users.conversations":
        return { channels: [] };
      case "emoji.list":
        return { emoji: {} };
      case "conversations.open":
        opens.push(params);
        return { channel: { id: "D2" } };
      case "conversations.info":
        return { channel: { last_read: "1" } };
      case "conversations.history":
        return { messages: [] };
      default:
        assert.fail(method);
    }
  });
  const first = await dispatch("snapshot");
  for (const user of ["U1", "U3", "U2,U3"])
    await assert.rejects(dispatch("directMessage", { user }), /invalid_member/);
  for (let n = 0; n < 2; n++)
    assert.equal((await dispatch("directMessage", { user: "U2" })).channel, "D2");
  assert.deepEqual(opens, [{ users: "U2" }]);
  const next = await dispatch("snapshot", { since: first.revision });
  assert.equal(next.delta, false);
  assert.equal(next.channels[0].user, "U2");
});

test("focused refresh removes missing replies only in the fetched interval", () => {
  const root = { ts: "1", reply_count: 3 };
  const cached = [root, ...["2", "3", "4"].map((ts) => ({ ts, thread_ts: "1" })), { ts: "5" }];
  const ids = (page) => page.map((m) => m.ts);
  assert.deepEqual(
    ids(
      reconcileReplies(cached, "1", "2", [root, { ts: "4", thread_ts: "1", subtype: "tombstone" }]),
    ),
    ["1", "2", "5"],
  );
  assert.deepEqual(ids(reconcileReplies(cached, "1", undefined, [{ ts: "1", reply_count: 0 }])), [
    "1",
    "5",
  ]);
});

import { agentDestination } from "./browser-sync.mjs";
test("agent delivery is limited to bot DMs, mentions and agent threads", () => {
  const identity = {
    users: { U1: "Linear", U2: "Claude", U3: "Claude" },
    profiles: { U1: { bot: true }, U2: { bot: true }, U3: { bot: false } },
  };
  const row = { messages: [{ user: "U2", thread_ts: "1" }] };
  assert.equal(agentDestination(identity, { ...row, user: "U1" }, "hello"), true);
  assert.equal(agentDestination(identity, row, "<@U2> hello"), true);
  assert.equal(agentDestination(identity, row, "follow up", "1"), true);
  assert.equal(agentDestination(identity, row, "<@U3> hello", "1"), false);
  assert.equal(agentDestination(identity, row, "hello", "2"), false);
  assert.equal(agentDestination(identity, row, "Claude"), false);
});

test("browser agent refuses mismatched workspaces and existing drafts before clicking Send", async () => {
  const cfg = { id: "x", team: "T1", viewer: "U1" };
  let clicks = 0;
  const locator = {
    first: () => locator,
    locator: () => locator,
    waitFor: async () => {},
    count: async () => 1,
    innerText: async () => "saved draft",
    click: async () => clicks++,
  };
  const page = {
    goto: async () => {},
    setDefaultTimeout: () => {},
    url: () => "https://app.slack.com/client/T1/D1",
    locator: () => locator,
  };
  const worker = browserWorker("", { read: () => cfg }, async () => ({
    pages: () => [page],
    close: async () => {},
  }));
  const item = { channel: "D1", text: "hello" };
  await assert.rejects(worker.agent({ ...cfg, team: "T2" }, item), /browser_login_required/);
  await assert.rejects(worker.agent(cfg, item), /agent_check_slack/);
  assert.equal(clicks, 0);
});
