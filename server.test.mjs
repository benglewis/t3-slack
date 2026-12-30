import assert from "node:assert/strict";
import test from "node:test";
import { companion, handler, history, slackClient } from "./server.mjs";

test("pages history and nested replies, deduplicates broadcasts and reuses unchanged threads", async () => {
  const parent = { ts: "1", reply_count: 2, latest_reply: "3" };
  const second = { ts: "3", thread_ts: "1" };
  let requests = 0;
  async function call(method, { cursor }) {
    if (method === "conversations.info") return { channel: { last_read: "1" } };
    if (method === "conversations.history")
      return cursor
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
  const row = await history(call, "C");
  assert.equal(row.complete, true);
  assert.deepEqual(
    row.messages.map((m) => m.ts),
    ["1", "2", "3"],
  );
  assert.deepEqual(await history(call, "C", row), row);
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

test("join notices disappear while replies and human messages survive", async () => {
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
    ["4", "5"],
  );
  assert.equal(result.complete, true);
});
