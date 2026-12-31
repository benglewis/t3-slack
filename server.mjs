import { agentDestination, browserStore, browserWorker } from "./browser-sync.mjs";
import { cacheWindow, vault, listen, pollDelay } from "./sync.mjs";
import { sessions } from "./sessions.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const address = "127.0.0.1:47477";
const methods = new Set([
  "chat.getPermalink",
  "chat.postMessage",
  "chat.update",
  "chat.delete",
  "chat.scheduleMessage",
  "reactions.add",
  "reactions.remove",
  "conversations.mark",
]);

export function slackClient(token, request = fetch) {
  const next = new Map();
  const queues = new Map();
  async function pace(method) {
    if (!["conversations.history", "conversations.replies", "conversations.info"].includes(method))
      return;
    const before = queues.get(method) ?? Promise.resolve();
    const slot = before.then(async () => {
      while ((next.get(method) ?? 0) > Date.now()) await delay(next.get(method) - Date.now());
      next.set(method, Date.now() + 1350);
    });
    queues.set(method, slot);
    await slot;
  }
  const client = async (method, params = {}) => {
    const form =
      method === "files.getUploadURLExternal" || method === "files.completeUploadExternal";
    const write =
      form ||
      method === "conversations.invite" ||
      method === "conversations.open" ||
      (methods.has(method) && method !== "chat.getPermalink");
    const url = new URL("https://slack.com/api/" + method);
    if (!write) url.search = new URLSearchParams(params).toString();
    const headers = { Authorization: "Bearer " + token };
    if (write)
      headers["Content-Type"] = form
        ? "application/x-www-form-urlencoded"
        : "application/json; charset=utf-8";
    for (let attempt = 0; attempt < 3; attempt++) {
      await pace(method);
      const remaining = (next.get(method) ?? 0) - Date.now();
      if (remaining > 0 && !queues.has(method)) await delay(remaining);
      const response = await request(url, {
        method: write ? "POST" : "GET",
        headers,
        redirect: "error",
        body: form ? new URLSearchParams(params) : write ? JSON.stringify(params) : undefined,
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 429) {
        next.set(method, Date.now() + 1000 * (Number(response.headers.get("retry-after")) || 60));
        if (write) throw Error("ratelimited");
        continue;
      }
      if (!response.ok) throw Error("slack_http_" + response.status);
      const result = await response.json();
      if (!result.ok) throw Error(result.error || "slack_error");
      return result;
    }
    throw Error("ratelimited");
  };
  client.upload = async (filename, bytes) => {
    const { upload_url, file_id } = await client("files.getUploadURLExternal", {
      filename,
      length: bytes.length,
    });
    const url = new URL(upload_url);
    if (
      url.origin !== "https://files.slack.com" ||
      url.username ||
      url.password ||
      !url.pathname.startsWith("/upload/") ||
      !file_id
    )
      throw Error("invalid_upload_url");
    const result = await request(url, {
      method: "POST",
      body: bytes,
      headers: { "Content-Type": "application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    });
    await result.body?.cancel();
    if (!result.ok) throw Error("upload_failed");
    return file_id;
  };
  client.image = async (file) => {
    const url = new URL(file.thumb_960 || file.thumb_720 || file.thumb_480 || file.url_private);
    if (url.origin !== "https://files.slack.com" || url.username || url.password)
      throw Error("invalid_image");
    const response = await request(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const type = response.headers.get("content-type")?.split(";")[0];
    if (!response.ok || !/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) {
      await response.body?.cancel();
      throw Error("image_unavailable");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw Error("image_too_large");
      chunks.push(chunk);
    }
    return { type, bytes: Buffer.concat(chunks) };
  };
  client.retryAt = () => Math.max(0, ...[...next.values()].filter((t) => t > Date.now() + 1500));
  return client;
}

async function pages(call, method, key, params = {}) {
  const values = [];
  const visited = new Set();
  let cursor = "";
  do {
    if (visited.has(cursor)) throw Error("repeated_cursor");
    visited.add(cursor);
    const page = await call(method, { ...params, limit: 200, ...(cursor && { cursor }) });
    if (!Array.isArray(page[key])) throw Error("incomplete_page");
    values.push(...page[key]);
    cursor = page.response_metadata?.next_cursor?.trim();
    if (!cursor && page.has_more) throw Error("incomplete_page");
  } while (cursor);
  return values;
}

function visibleMessage(m) {
  return m.subtype !== "tombstone" && m.subtype !== "message_deleted";
}

export function reconcileReplies(messages, root, oldest, page) {
  const merged = new Map(
    messages
      .filter(
        (m) => m.thread_ts !== root || m.ts === root || (oldest && Number(m.ts) <= Number(oldest)),
      )
      .map((m) => [m.ts, m]),
  );
  for (const m of page) {
    if (m.ts !== root && m.thread_ts !== root) continue;
    if (visibleMessage(m)) merged.set(m.ts, m);
    else merged.delete(m.ts);
  }
  return [...merged.values()].sort((a, b) => Number(a.ts) - Number(b.ts));
}

function removeMessage(row, ts) {
  const message = row.messages.find((m) => m.ts === ts);
  if (!message) return;
  row.messages = row.messages.filter((m) => m.ts !== ts);
  const parent = row.messages.find((m) => m.ts === message.thread_ts);
  if (parent) {
    parent.reply_count = Math.max(0, (parent.reply_count ?? 1) - 1);
    if (parent.latest_reply === ts)
      parent.latest_reply = row.messages.findLast(
        (m) => m.thread_ts === parent.ts && m.ts !== parent.ts,
      )?.ts;
  }
}

export async function history(call, channel, previous, force = false, mode = "recent") {
  const older = mode === "older";
  const info = older ? previous : (await call("conversations.info", { channel })).channel;
  const last_read = info.last_read || "0";
  const caughtUp = older
    ? previous.caughtUp
    : (info.unread_count_display ?? info.unread_count) === 0;
  const anchor =
    mode === "delta" &&
    !previous?.direct &&
    !previous?.messages.some((m) => m.reply_count) &&
    !force &&
    (!previous?.caughtUp || caughtUp)
      ? previous?.messages.findLast((m) => !m.thread_ts || m.thread_ts === m.ts)?.ts
      : undefined;
  const page = await call("conversations.history", {
    ...(anchor ? { oldest: anchor, inclusive: true } : {}),
    channel,
    limit: older ? 50 : 15,
    ...(older ? { latest: previous.before } : {}),
  });
  if (!Array.isArray(page.messages)) throw Error("incomplete_page");
  const parents = page.messages;
  const more = Boolean(page.has_more || page.response_metadata?.next_cursor?.trim());
  const edge = parents.at(-1)?.ts;
  if (more && (!edge || (older && Number(edge) >= Number(previous.before))))
    throw Error("incomplete_page");
  const existing = new Set(
    previous?.messages?.filter((m) => !m.thread_ts || m.ts === m.thread_ts).map((m) => m.ts),
  );
  const overlap = !older && more && parents.some((p) => existing.has(p.ts));
  const incremental = anchor && !more;
  const before = incremental || overlap ? (previous.before ?? "") : more ? edge : "";
  const messages = new Map();
  for (const m of previous?.messages ?? []) {
    const root = m.thread_ts || m.ts;
    if (
      older ||
      (incremental && Number(root) < Number(anchor)) ||
      (more && Number(root) < Number(edge))
    )
      messages.set(m.ts, m);
  }
  const cached = new Map();
  for (const m of previous?.messages ?? []) {
    if (!m.thread_ts || m.thread_ts === m.ts) continue;
    if (!cached.has(m.thread_ts)) cached.set(m.thread_ts, []);
    cached.get(m.thread_ts).push(m);
  }
  let complete = Number(last_read) > 0 && (!before || Number(before) <= Number(last_read));
  for (const parent of parents) {
    messages.set(parent.ts, parent);
    if (!parent.reply_count) continue;
    const old = cached.get(parent.ts);
    if (
      !old &&
      !previous?.direct &&
      (caughtUp ||
        !Number(last_read) ||
        Number(parent.latest_reply || parent.ts) <= Number(last_read))
    )
      continue;
    const replies =
      !force && old?.length === parent.reply_count && old.at(-1).ts === parent.latest_reply
        ? old
        : await threadReplies(call, channel, parent.ts);
    if (replies.length !== parent.reply_count) complete = false;
    for (const reply of replies) messages.set(reply.ts, reply);
  }
  const counts = new Map();
  for (const m of messages.values()) {
    if (m.thread_ts && m.ts !== m.thread_ts)
      counts.set(m.thread_ts, (counts.get(m.thread_ts) || 0) + 1);
  }
  for (const m of messages.values()) {
    if (
      m.reply_count &&
      Number(m.latest_reply || m.ts) > Number(last_read) &&
      counts.get(m.ts) !== m.reply_count
    )
      complete = false;
  }
  return {
    before,
    ...(caughtUp ? { caughtUp: true } : {}),
    last_read,
    complete,
    messages: [...messages.values()]
      .filter(visibleMessage)
      .sort((a, b) => Number(a.ts) - Number(b.ts)),
  };
}

async function threadReplies(call, channel, ts) {
  return (await pages(call, "conversations.replies", "messages", { channel, ts })).filter(
    (m) => m.ts !== ts,
  );
}

async function launchSlack(url) {
  await promisify(execFile)(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url], {
    timeout: 5000,
  });
}
function memberName(u) {
  return [u.profile?.display_name, u.profile?.real_name, u.real_name, u.name]
    .find((name) => name?.trim())
    ?.trim();
}
function addMember(directory, u) {
  const profile = u.profile ?? {};
  directory.users[u.id] = memberName(u) || u.id;
  const avatar = profile.image_48 || profile.image_72 || profile.image_32 || profile.image_24;
  if (avatar) directory.avatars[u.id] = avatar;
  directory.profiles[u.id] = {
    bot: !!u.is_bot,
    handle: u.name,
    title: profile.title,
    zone: u.tz,
    status: profile.status_text,
    emoji: profile.status_emoji,
    expires: profile.status_expiration,
  };
}
function referencedUsers(message, visit) {
  visit(message.user, message.user_profile);
  visit(message.inviter);
  function scan(part) {
    if (part.type === "user") visit(part.user_id);
    part.elements?.forEach(scan);
  }
  function content(item) {
    for (const match of (item.text ?? "").matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g))
      visit(match[1]);
    item.blocks?.forEach(scan);
  }
  content(message);
  for (const attachment of message.attachments ?? []) {
    visit(attachment.author_id);
    content(attachment);
  }
}

export function companion(
  call,
  { cache, drafts, socket, browser, now = Date.now, launch = launchSlack } = {},
) {
  const checked = new Map(),
    full = new Map(),
    dirty = new Map(),
    written = new Map();
  let live = false,
    profileAt = 0,
    cacheError = false;
  const flush = () => {
    if (!cache || !identity) return;
    try {
      for (const row of channels.values()) {
        if (!checked.has(row.id) || written.get(row.id) === (row.revision ?? 0)) continue;
        const id = row.id;
        const window = cacheWindow(row);
        if (!window) cache.remove(id);
        else cache.write(id, { ...window, checked: checked.get(id), full: full.get(id) });
        written.set(id, row.revision ?? 0);
      }
      cacheError = false;
    } catch {
      cacheError = true;
    }
  };
  function event(payload) {
    if (!identity || payload?.team_id !== identity.team) return;
    const e = payload.event;
    if (!e) return;
    if (["emoji_changed", "user_change"].includes(e.type)) {
      profileAt = 0;
      directory = 0;
      return;
    }
    const id = e.channel ?? e.item?.channel;
    if (!id) return;
    if (!channels.has(id)) {
      directory = 0;
      return;
    }
    const msg = e.message ?? e.previous_message ?? e;
    const ts = e.deleted_ts ?? e.item?.ts ?? msg.ts;
    const root = msg.thread_ts ?? channels.get(id).messages.find((m) => m.ts === ts)?.thread_ts;
    if (e.subtype === "message_changed" && e.message?.edited?.ts && ts) {
      const row = channels.get(id);
      const index = row.messages.findIndex((m) => m.ts === ts);
      const old = row.messages[index];
      if (old && Number(msg.edited.ts) > Number(old.edited?.ts ?? 0)) {
        row.messages = row.messages.slice();
        row.messages[index] = { ...old, ...msg, blocks: msg.blocks };
        row.revision = ++revision;
      }
    }
    if (e.subtype === "message_deleted" && e.deleted_ts) {
      const row = channels.get(id);
      removeMessage(row, e.deleted_ts);
      row.complete = false;
      row.revision = ++revision;
    }
    if (!dirty.has(id)) dirty.set(id, new Set());
    if (root && root !== ts) dirty.get(id).add(root);
    else if (ts && (e.subtype === "message_changed" || e.item?.ts)) dirty.get(id).add(ts);
    updated = 0;
  }

  let identity, directory, syncing;
  let updated = 0;
  let progress;
  let revision = 0;
  let directoryRevision = 0;
  const channels = new Map();
  const errors = new Map();
  const groupMembers = new Map();
  if (socket)
    socket(event, (connected) => {
      live = connected;
      updated = 0;
    });

  function groupName(ids) {
    return (
      ids
        .filter((id) => id !== identity.viewer)
        .map((id) => identity.users[id] || id)
        .join(", ") || "Group DM"
    );
  }

  async function resolveGroup(row) {
    if (!row.group || groupMembers.has(row.id)) return;
    try {
      const ids = await pages(call, "conversations.members", "members", { channel: row.id });
      if (channels.get(row.id) !== row) return;
      groupMembers.set(row.id, ids);
      row.name = groupName(ids);
      row.revision = ++revision;
    } catch {
      // A directory lookup failure must not block messages. Retry on the next scan.
    }
  }
  const pending = new Map();

  const focusedAt = new Map();
  let foreground;
  async function refreshReplies(row, root, reopening) {
    const cached = row.messages.filter((m) => m.thread_ts === root && m.ts !== root);
    const parent = row.messages.find((m) => m.ts === root);
    if (!parent) return;
    // Revisit edits within the same API page budget on frequent polls.
    const oldest =
      !reopening && cached.length === parent.reply_count ? cached.at(-101)?.ts : undefined;
    const original = row.messages;
    const replies = await pages(call, "conversations.replies", "messages", {
      channel: row.id,
      ts: root,
      ...(oldest ? { oldest } : {}),
    });
    if (channels.get(row.id) !== row || row.messages !== original) return;
    const messages = reconcileReplies(row.messages, root, oldest, replies);
    if (JSON.stringify(messages) === JSON.stringify(row.messages)) return;
    row.messages = messages;
    row.complete = false;
    row.revision = ++revision;
    checked.delete(row.id);
    updated = 0;
  }
  function prioritize(focus) {
    if (!focus || typeof focus !== "string" || foreground || call.retryAt?.() > now()) return;
    const [id, key] = focus.split(":");
    const row = channels.get(id);
    if (!row || !key || pending.has(id)) return;
    const root = key === id ? undefined : key;
    if (root && !row.messages.some((m) => m.ts === root)) return;
    const last = focusedAt.get(focus);
    if (last !== undefined && now() - last < (live ? 30000 : 6000)) return;
    if (focusedAt.size >= 100) focusedAt.delete(focusedAt.keys().next().value);
    focusedAt.set(focus, now());
    const work = root
      ? refreshReplies(row, root, last === undefined || now() - last > 60000)
      : check(row, true);
    foreground = work
      .catch(() => {
        errors.set(id, "focus_refresh_failed");
      })
      .finally(() => {
        foreground = undefined;
      });
    if (root) {
      focusedReplies.set(id, foreground);
      void foreground.finally(() => focusedReplies.delete(id));
    }
  }
  const focusedReplies = new Map();
  function refresh(id, force = false, mode = "recent") {
    if (focusedReplies.has(id)) return focusedReplies.get(id).then(() => refresh(id, force, mode));
    if (pending.has(id)) {
      if (force || mode === "older") return pending.get(id).then(() => refresh(id, force, mode));
      return pending.get(id);
    }
    const row = channels.get(id);
    if (!row || (mode === "older" && !row.before)) return;
    const work = history(call, id, row, force, mode)
      .then((result) => {
        if (Number(row.last_read) > Number(result.last_read)) result.last_read = row.last_read;
        if (
          Boolean(row.caughtUp) !== Boolean(result.caughtUp) ||
          row.before !== result.before ||
          row.last_read !== result.last_read ||
          row.complete !== result.complete ||
          row.messages.length !== result.messages.length ||
          result.messages.some(
            (message, i) =>
              message !== row.messages[i] &&
              JSON.stringify(message) !== JSON.stringify(row.messages[i]),
          )
        ) {
          Object.assign(row, result, { caughtUp: Boolean(result.caughtUp), revision: ++revision });
        }
        errors.delete(id);
      })
      .catch((error) => {
        if (row.complete) row.revision = ++revision;
        row.complete = false;
        errors.set(id, row.name + ": " + error.message);
      })
      .finally(() => pending.delete(id));
    pending.set(id, work);
    return work;
  }

  async function check(row, focused = false) {
    await resolveGroup(row);
    const roots = dirty.get(row.id);
    dirty.delete(row.id);
    const recent = focused || !!roots || !full.has(row.id) || now() - full.get(row.id) >= 1800000;
    await refresh(row.id, false, recent ? "recent" : "delta");
    checked.set(row.id, now());
    if (!errors.has(row.id)) {
      if (recent) full.set(row.id, now());
      row.unreadHint =
        !row.caughtUp &&
        row.messages.some(
          (m) => Number(m.ts) > Number(row.last_read) && m.user !== identity.viewer,
        );
      for (const root of roots ?? []) {
        try {
          const thread = await pages(call, "conversations.replies", "messages", {
            channel: row.id,
            ts: root,
          });
          if (!thread.some((m) => m.ts === root)) continue;
          if (channels.get(row.id) !== row) continue;
          row.messages = [
            ...row.messages.filter((m) => (m.thread_ts || m.ts) !== root),
            ...thread.filter(visibleMessage),
          ].sort((a, b) => Number(a.ts) - Number(b.ts));
          row.revision = ++revision;
        } catch {
          row.complete = false;
          row.revision = ++revision;
          errors.set(row.id, "thread_refresh_failed");
        }
      }
    }
  }
  async function sync() {
    const extra = [];
    const started = now();
    const priority = (row) => (row.unreadHint ? 2 : 0) + Number(row.direct);
    const ordered = [...channels.values()]
      .filter(
        (r) =>
          dirty.has(r.id) ||
          !checked.has(r.id) ||
          now() - checked.get(r.id) >= pollDelay(r, live, now()),
      )
      .sort(
        (a, b) =>
          Number(dirty.has(b.id)) - Number(dirty.has(a.id)) ||
          priority(b) - priority(a) ||
          (checked.get(a.id) ?? 0) - (checked.get(b.id) ?? 0),
      );
    progress = { checked: 0, total: ordered.length, phase: "recent" };
    for (const row of ordered) {
      if (channels.get(row.id) !== row || (!dirty.has(row.id) && checked.get(row.id) >= started))
        continue;
      await check(row);
      const nextId = dirty.keys().next().value;
      if (nextId && channels.has(nextId) && nextId !== row.id) {
        const urgent = channels.get(nextId);
        await check(urgent);
        if (!ordered.includes(urgent)) extra.push(urgent);
      }
      if (progress.checked % 20 === 19) flush();
      progress.checked++;
    }
    const gaps = [...new Set([...ordered, ...extra])].filter(
      (row) =>
        !row.caughtUp && Number(row.last_read) > 0 && Number(row.before) > Number(row.last_read),
    );
    progress = { checked: 0, total: gaps.length, phase: "unread" };
    for (const row of gaps) {
      if (dirty.size) break;
      while (
        !row.caughtUp &&
        !errors.has(row.id) &&
        channels.get(row.id) === row &&
        Number(row.before) > Number(row.last_read)
      ) {
        await refresh(row.id, false, "older");
        if (dirty.size) break;
      }
      progress.checked++;
    }
    if (dirty.size)
      for (const row of gaps)
        if (Number(row.before) > Number(row.last_read)) checked.delete(row.id);
    progress = undefined;
    flush();
    updated = dirty.size ? 0 : now();
  }

  let scanned = new WeakMap();
  const missing = new Map();
  const guestChanges = new Map();
  let resolving = false,
    nextLookup = 0;
  function updateGuest(user, partial = false) {
    if (!memberName(user)) return;
    const prior = identity.profiles[user.id];
    addMember(identity, user);
    const profile = identity.profiles[user.id];
    profile.external = true;
    if (!partial) {
      profile.title ??= prior?.title;
      profile.zone ??= prior?.zone;
      profile.checkedAt = now();
      missing.delete(user.id);
    }
    guestChanges.set(user.id, ++revision);
    for (const room of channels.values()) {
      if (room.user !== user.id && !groupMembers.get(room.id)?.includes(user.id)) continue;
      room.name = room.group ? groupName(groupMembers.get(room.id)) : identity.users[user.id];
      room.revision = revision;
    }
  }
  function resolveGuests() {
    const previous = revision;
    function visit(id, profile) {
      if (
        typeof id !== "string" ||
        !/^([UW])[A-Z0-9]+$/.test(id) ||
        (identity.users[id] && identity.users[id] !== id)
      )
        return;
      if (profile && memberName({ profile })) updateGuest({ id, profile }, true);
      if (!missing.has(id)) missing.set(id, 0);
    }
    for (const row of channels.values()) {
      if (scanned.get(row) === (row.revision ?? 0)) continue;
      visit(row.user);
      for (const id of groupMembers.get(row.id) ?? []) visit(id);
      for (const msg of row.messages) referencedUsers(msg, visit);
      scanned.set(row, row.revision ?? 0);
    }
    if (previous !== revision) saveDirectory();
    if (resolving || now() < nextLookup) return;
    const batch = [];
    for (const [id, retry] of missing) {
      if (retry > now()) continue;
      batch.push(id);
      if (batch.length === 4) break;
    }
    if (!batch.length) return;
    resolving = true;
    nextLookup = now() + 12000;
    const current = identity;
    void Promise.all(
      batch.map(async (id) => {
        try {
          const { user } = await call("users.info", { user: id });
          if (identity !== current || !missing.has(id)) return;
          if (user?.id === id && memberName(user)) {
            updateGuest(user);
            return;
          }
        } catch (error) {
          if (error.message === "ratelimited") nextLookup = now() + 60000;
        }
        if (identity === current && missing.has(id)) missing.set(id, now() + 900000);
      }),
    )
      .then(() => {
        if (identity === current && batch.some((id) => guestChanges.has(id))) saveDirectory();
      })
      .finally(() => {
        resolving = false;
      });
  }
  function saveDirectory() {
    try {
      cache?.write("directory", { identity, at: profileAt });
    } catch {
      cacheError = true;
    }
  }
  function guestDelta(since) {
    const ids = Array.from(guestChanges)
      .filter(([, version]) => version > since)
      .map(([id]) => id);
    if (!ids.length) return {};
    return Object.fromEntries(
      ["users", "avatars", "profiles"].map((key) => [
        key,
        Object.fromEntries(
          ids.filter((id) => identity[key][id]).map((id) => [id, identity[key][id]]),
        ),
      ]),
    );
  }
  async function load() {
    const auth = identity
      ? { user_id: identity.viewer, team_id: identity.team }
      : await call("auth.test");
    const saved = !identity ? cache?.read("directory") : undefined;
    if (
      saved?.identity?.profiles &&
      saved.identity.hasBotFlags &&
      saved?.identity?.team === auth.team_id &&
      saved.identity.viewer === auth.user_id &&
      now() - saved.at < 3600000
    ) {
      identity = saved.identity;
      profileAt = saved.at;
    }
    const rooms = await pages(call, "users.conversations", "channels", {
      types: "public_channel,private_channel,im,mpim",
      exclude_archived: true,
    });
    if (!identity || !profileAt || now() - profileAt >= 3600000) {
      const [members, emoji] = await Promise.all([
        pages(call, "users.list", "members"),
        call("emoji.list"),
      ]);
      identity = {
        viewer: auth.user_id,
        team: auth.team_id,
        users: {},
        avatars: {},
        profiles: {},
        hasBotFlags: true,
        emoji: emoji.emoji,
      };
      for (const member of members) {
        addMember(identity, member);
        if (
          member.is_stranger ||
          member.is_restricted ||
          member.is_ultra_restricted ||
          (member.team_id && member.team_id !== identity.team)
        )
          identity.profiles[member.id].external = true;
      }
      scanned = new WeakMap();
      missing.clear();
      guestChanges.clear();
      profileAt = now();
      saveDirectory();
    }
    const users = identity.users;
    const current = new Set(rooms.map((room) => room.id));
    try {
      cache?.prune(["directory", ...current]);
    } catch {
      cacheError = true;
    }
    for (const id of channels.keys()) {
      if (!current.has(id)) {
        for (const map of [checked, full, dirty, written]) map.delete(id);
        groupMembers.delete(id);
        channels.delete(id);
        errors.delete(id);
      }
    }
    for (const room of rooms) {
      const row = channels.get(room.id) ?? {
        id: room.id,
        messages: [],
        complete: false,
        last_read: "0",
      };
      if (!channels.has(room.id)) {
        const cached = cache?.read(room.id);
        if (cached && now() - cached.checked < 7 * 86400000) {
          row.messages = cached.messages;
          row.before = cached.before;
          row.last_read = cached.last_read;
          row.caughtUp = true;
          if (cached.full) full.set(room.id, cached.full);
          if (
            cached.caughtUp &&
            !room.unread_count_display &&
            !room.unread_count &&
            now() - cached.checked < 120000
          )
            checked.set(room.id, cached.checked);
          written.set(room.id, 0);
        }
      }
      row.user = room.is_im ? room.user : undefined;
      row.group = Boolean(room.is_mpim);
      if (row.group && room.members?.length) groupMembers.set(room.id, room.members);
      row.name = row.group
        ? groupName(groupMembers.get(room.id) ?? [])
        : users[room.user] || room.name || room.user || room.id;
      row.unreadHint = Boolean(
        room.unread_count_display ||
        room.unread_count ||
        row.messages.some((m) => Number(m.ts) > Number(row.last_read) && m.user !== auth.user_id),
      );
      row.direct = Boolean(room.is_im || room.is_mpim);
      channels.set(room.id, row);
    }
    directoryRevision = ++revision;
    directory = now();
  }

  const savedDrafts = new Map(Object.entries(drafts?.read("messages") ?? {}));
  function saveDraft(key, text) {
    const next = new Map(savedDrafts);
    if (text) next.set(key, text);
    else next.delete(key);
    drafts.write("messages", Object.fromEntries(next));
    if (text) savedDrafts.set(key, text);
    else savedDrafts.delete(key);
  }
  const presences = new Map();
  let checks = [];
  let loading;
  const uploads = new Map();
  let allocated = 0;
  function release(id) {
    const item = uploads.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    allocated -= item.bytes.length;
    uploads.delete(id);
  }
  function currentReply({ channel, root, ts }) {
    const row = channels.get(channel);
    if (!row || typeof ts !== "string" || !/^\d{10}\.\d{6}$/.test(ts)) return false;
    const parent = row.messages.find((m) => m.ts === root);
    const replies = row.messages.filter((m) => m.thread_ts === root && m.ts !== root);
    return (
      !!parent &&
      replies.length === (parent.reply_count ?? replies.length) &&
      (!parent.latest_reply || parent.latest_reply === ts) &&
      replies.every((m) => m.ts <= ts) &&
      replies.some((m) => m.ts === ts)
    );
  }
  const forwards = new Map();
  browser?.start(currentReply);
  return async (method, params = {}) => {
    if (
      method === "cancelAgent" ||
      (method === "chat.postMessage" && params?.client_msg_id && typeof params.text === "string")
    ) {
      const row = channels.get(params.channel);
      const cancel = method === "cancelAgent";
      const source = cancel && row?.messages.find((m) => m.ts === params.ts);
      const root = cancel
        ? source?.thread_ts === source?.ts
          ? undefined
          : source?.thread_ts
        : params.thread_ts;
      if (
        cancel &&
        (!source ||
          !identity?.profiles?.[source.user]?.bot ||
          !/^(linear|claude)(?: ai| for slack)?$/i.test(identity.users[source.user]))
      )
        throw Error("invalid_agent");
      if (cancel || (identity && row && agentDestination(identity, row, params.text, root))) {
        if (!browser?.agent) throw Error("browser_login_required");
        if (root && !row.messages.some((m) => m.ts === root)) throw Error("invalid_thread");
        const result = await browser.agent(identity, {
          channel: row.id,
          root,
          ...(cancel ? { ts: source.ts } : { text: params.text }),
        });
        if (root) {
          if (!dirty.has(row.id)) dirty.set(row.id, new Set());
          dirty.get(row.id).add(root);
        }
        updated = 0;
        checked.delete(row.id);
        void refresh(row.id, false, "recent");
        return cancel ? { ok: true } : { ok: true, channel: row.id, ts: result };
      }
    }
    if (method === "showPreview") {
      const item = forwards.get(params.id);
      if (!item || item.expires <= now() || !identity || !browser) throw Error("forward_expired");
      if (!(await browser.share(identity, item))) throw Error("preview_not_found");
      forwards.delete(params.id);
      return { ok: true };
    }
    if (method === "threadRead") {
      const { channel, root, ts, cancel } = params;
      const row = channels.get(channel);
      if (!identity || !row || !/^\d{10}\.\d{6}$/.test(root) || !/^[CDG][A-Z0-9]+$/.test(channel))
        throw Error("invalid_thread");
      if (cancel !== undefined && typeof cancel !== "boolean") throw Error("invalid_thread");
      if (!cancel && !currentReply(params)) return { ok: true, queued: false };
      return {
        ok: true,
        queued: browser?.enqueue(identity, { channel, root, ts }, cancel === true) ?? false,
      };
    }
    if (method === "uploadChunk") {
      const { name, size, offset, data } = params;
      const id = params.id ?? randomBytes(24).toString("hex");
      const chunk = Buffer.from(data, "base64");
      if (!chunk.length || chunk.length > 524288) throw Error("invalid_chunk");
      if (!params.id) {
        if (
          !Number.isSafeInteger(size) ||
          size < 1 ||
          size > 25 * 1024 * 1024 ||
          offset !== 0 ||
          typeof name !== "string" ||
          !name ||
          name.length > 512
        )
          throw Error("invalid_file");
        if (allocated + size > 32 * 1024 * 1024 || uploads.size >= 10) throw Error("upload_busy");
        uploads.set(id, {
          name,
          bytes: Buffer.alloc(size),
          offset: 0,
          timer: setTimeout(() => release(id), 120000).unref(),
        });
        allocated += size;
      }
      const item = uploads.get(id);
      if (!item || item.busy || item.offset !== offset || offset + chunk.length > item.bytes.length)
        throw Error("invalid_offset");
      item.timer.refresh();
      chunk.copy(item.bytes, offset);
      item.offset += chunk.length;
      if (item.offset < item.bytes.length) return { ok: true, id };
      item.busy = true;
      try {
        return { ok: true, fileId: await call.upload(item.name, item.bytes) };
      } finally {
        release(id);
      }
    }
    if (method === "shareFiles") {
      const { channel, files, thread_ts, blocks } = params;
      if (
        !channels.has(channel) ||
        !Array.isArray(files) ||
        !files.length ||
        files.length > 10 ||
        files.some((f) => !/^F[A-Z0-9]+$/.test(f.id) || typeof f.title !== "string") ||
        (thread_ts && !/^\d+(?:\.\d+)?$/.test(thread_ts))
      )
        throw Error("invalid_files");
      await call("files.completeUploadExternal", {
        channel_id: channel,
        files: JSON.stringify(files),
        ...(thread_ts ? { thread_ts } : {}),
        ...(blocks?.length ? { blocks: JSON.stringify(blocks) } : {}),
      });
      void refresh(channel, true);
      return { ok: true };
    }
    if (method === "directMessage") {
      const { user } = params;
      if (
        !identity ||
        typeof user !== "string" ||
        !/^[UW][A-Z0-9]+$/.test(user) ||
        user === identity.viewer ||
        !Object.hasOwn(identity.users, user)
      )
        throw Error("invalid_member");
      const existing = [...channels.values()].find((row) => row.user === user);
      if (existing) return { ok: true, channel: existing.id };
      const { channel } = await call("conversations.open", { users: user });
      const id = channel?.id;
      if (typeof id !== "string" || !/^D[A-Z0-9]+$/.test(id)) throw Error("unknown_dm");
      if (!channels.has(id)) {
        channels.set(id, {
          id,
          user,
          direct: true,
          name: identity.users[user],
          messages: [],
          complete: false,
          last_read: "0",
          revision: ++revision,
        });
        directoryRevision = revision;
        updated = 0;
      }
      return { ok: true, channel: id };
    }
    if (method === "openDM" || method === "channelMembers" || method === "invitePeople") {
      const room = channels.get(params.channel);
      if (!room || !identity) throw Error("unknown_channel");
      if (method === "openDM") {
        if (!room.direct) throw Error("not_a_dm");
        const query = new URLSearchParams({ team: identity.team, id: room.id });
        await launch("slack://channel?" + query);
        return { ok: true };
      }
      if (room.direct) throw Error("not_a_channel");
      if (method === "channelMembers")
        return {
          ok: true,
          members: await pages(call, "conversations.members", "members", { channel: room.id }),
        };
      const ids = params.users;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 1000 ||
        new Set(ids).size !== ids.length ||
        ids.some(
          (id) =>
            typeof id !== "string" ||
            !/^[UW][A-Z0-9]+$/.test(id) ||
            id === identity.viewer ||
            !Object.hasOwn(identity.users, id),
        )
      )
        throw Error("invalid_members");
      await call("conversations.invite", { channel: room.id, users: ids.join(",") });
      return { ok: true };
    }
    if (method === "openMessage") {
      const room = channels.get(params.channel);
      const message = room?.messages.find((m) => m.ts === params.ts);
      if (!message || !identity?.team) throw Error("unknown_message");
      const query = new URLSearchParams({ team: identity.team, id: room.id, message: message.ts });
      if (message.thread_ts && message.thread_ts !== message.ts)
        query.set("thread_ts", message.thread_ts);
      try {
        await launch("slack://channel?" + query);
      } catch {
        throw Error("slack_launch_failed");
      }
      return { ok: true };
    }
    if (method === "saveDraft") {
      const { channel, thread_ts = "", text } = params;
      if (
        !drafts ||
        !channels.has(channel) ||
        typeof text !== "string" ||
        typeof thread_ts !== "string" ||
        (thread_ts && !/^\d+(?:\.\d+)?$/.test(thread_ts))
      )
        throw Error("invalid_draft");
      saveDraft(channel + ":" + thread_ts, text);
      return { ok: true };
    }
    if (method === "snapshot") {
      if (!directory || now() - directory > 900000) {
        loading ??= load().finally(() => {
          loading = undefined;
        });
        await loading;
      }
      prioritize(params.focus);
      if (!syncing && (!updated || now() - updated > 15000)) {
        syncing = sync().finally(() => {
          syncing = undefined;
        });
      }
      resolveGuests();
      const since = params.since;
      const delta = Number.isSafeInteger(since) && since >= directoryRevision && since <= revision;
      return {
        ok: true,
        revision,
        delta,
        ...(delta ? guestDelta(since) : identity),
        ...(!delta && drafts
          ? {
              drafts: Object.fromEntries(
                [...savedDrafts].filter(([key]) => channels.has(key.split(":")[0])),
              ),
            }
          : {}),
        // Keep Slack's raw cursor private to the sync logic when Slack reports no unread messages.
        channels: [...channels.values()]
          .filter((row) => !delta || row.revision > since)
          .map((row) => (row.caughtUp ? { ...row, last_read: "0", complete: false } : row)),
        progress: progress && { ...progress, retryAt: call.retryAt?.() },
        loading: Boolean(progress || pending.size),
        errors: [...errors.values(), ...(cacheError ? ["Local cache unavailable"] : [])],
        socketMode: socket ? (live ? "connected" : "reconnecting") : "off",
      };
    }
    if (method === "presence") {
      const user = params.user;
      if (!identity || typeof user !== "string" || !Object.hasOwn(identity.users, user))
        throw Error("unknown_user");
      const profile = identity.profiles[user];
      if (
        /^[UW][A-Z0-9]+$/.test(user) &&
        (profile?.external || (!profile?.zone && !profile?.status && !profile?.emoji)) &&
        (!profile?.checkedAt || now() - profile.checkedAt >= 300000) &&
        !missing.has(user)
      )
        missing.set(user, 0);
      const previous = presences.get(user);
      if (previous && previous.until > now()) return previous.value;
      checks = checks.filter((at) => at > now() - 60000);
      if (checks.length >= 30) return { ok: true };
      checks.push(now());
      const value = call("users.getPresence", { user })
        .then(({ presence }) => ({
          ok: true,
          presence: ["active", "away"].includes(presence) ? presence : undefined,
        }))
        .catch(() => ({ ok: true }));
      presences.set(user, { until: now() + 55000, value });
      return value;
    }
    if (method === "search") {
      if (typeof params.query !== "string" || !params.query.trim() || params.query.length > 1000)
        throw Error("invalid_search");
      const page = Number.isSafeInteger(params.page) && params.page > 0 ? params.page : 1;
      const { messages } = await call("search.messages", {
        query: params.query.trim(),
        count: 20,
        page,
        sort: "timestamp",
        sort_dir: "desc",
      });
      const matches = [];
      for (const hit of messages.matches) {
        const row = channels.get(hit.channel?.id);
        if (!row || !hit.ts) continue;
        let parent = hit.thread_ts;
        if (!parent && hit.permalink)
          parent = URL.parse(hit.permalink)?.searchParams.get("thread_ts");
        matches.push({
          channel: row.id,
          ts: hit.ts,
          root: parent || hit.ts,
          text: hit.text || "Attachment",
        });
      }
      return {
        ok: true,
        matches,
        more: page < (messages.paging?.pages ?? messages.pagination?.page_count ?? 1),
      };
    }
    if (method === "openResult") {
      const row = channels.get(params.channel);
      if (!row || !/^\d+(?:\.\d+)?$/.test(params.root)) throw Error("unknown_thread");
      const replies = await pages(call, "conversations.replies", "messages", {
        channel: row.id,
        ts: params.root,
      });
      if (!replies.some((m) => m.ts === params.root)) throw Error("unknown_thread");
      row.messages = reconcileReplies(row.messages, params.root, undefined, replies);
      row.revision = ++revision;
      return { ok: true };
    }
    if (method === "image") {
      const message = channels.get(params.channel)?.messages.find((m) => m.ts === params.ts);
      const file = message?.files?.find((f) => f.id && f.id === params.file);
      if (!file?.mimetype?.startsWith("image/")) throw Error("unknown_image");
      return call.image(file);
    }
    if (method === "older" || method === "thread") {
      const row = channels.get(params.channel);
      if (!row) throw Error("unknown_channel");
      if (method === "older") {
        await refresh(row.id, false, "older");
        if (errors.has(row.id)) throw Error("history_unavailable");
      } else {
        const parent = row.messages.find((m) => m.ts === params.ts);
        if (!parent?.reply_count) throw Error("unknown_thread");
        await refreshReplies(row, parent.ts, true);
      }
      return { ok: true };
    }
    if (
      !methods.has(method) ||
      !params ||
      typeof params !== "object" ||
      Object.hasOwn(params, "token")
    )
      throw Error("invalid_request");
    if (method === "conversations.mark") {
      const row = channels.get(params.channel);
      if (!row?.complete || row.caughtUp || !row.messages.some((m) => m.ts === params.ts))
        throw Error("incomplete_history");
      const { channel } = await call("conversations.info", { channel: params.channel });
      if (!channel.last_read) throw Error("missing_cursor");
      if (Number(channel.last_read) >= Number(params.ts)) return { ok: true };
    }
    if (method === "chat.delete" || method === "chat.update") {
      if (
        typeof params.channel !== "string" ||
        typeof params.ts !== "string" ||
        !params.channel ||
        !params.ts
      )
        throw Error("invalid_request");
      const row = channels.get(params.channel);
      const message = row?.messages.find((m) => m.ts === params.ts);
      if (!message || !identity?.viewer || message.user !== identity.viewer)
        throw Error("not_your_message");
      const target = { channel: row.id, ts: message.ts };
      const deleting = method === "chat.delete";
      const result = await call(
        method,
        deleting ? target : { ...target, text: params.text, blocks: params.blocks },
      );
      if (!result.ok) return result;
      if (deleting) {
        removeMessage(row, target.ts);
      } else {
        const current = row.messages.find((m) => m.ts === target.ts);
        if (current)
          Object.assign(current, {
            text: result.message?.text ?? params.text,
            blocks: result.message?.blocks ?? params.blocks,
          });
      }
      row.revision = ++revision;
      flush();
      return result;
    }
    const result = await call(method, params);
    if (method === "conversations.mark") {
      Object.assign(channels.get(params.channel), { last_read: params.ts, revision: ++revision });
    } else if (method === "reactions.add" || method === "reactions.remove") {
      const row = channels.get(params.channel);
      const message = row?.messages.find((m) => m.ts === params.timestamp);
      if (message) {
        try {
          const current = await call("reactions.get", {
            channel: row.id,
            timestamp: params.timestamp,
            full: true,
          });
          message.reactions = current.message.reactions ?? [];
          row.revision = ++revision;
        } catch {
          void refresh(row.id, true);
        }
      }
    } else if (method !== "chat.getPermalink" && method !== "chat.scheduleMessage") {
      void refresh(params.channel, true);
    }
    if (
      method === "chat.postMessage" &&
      params.unfurl_links === true &&
      typeof params.text === "string" &&
      result.ts &&
      result.channel === params.channel
    ) {
      const link = URL.parse(params.text?.split("\n").at(-1) ?? "");
      if (
        link &&
        /^https:\/\/[\w-]+\.slack\.com$/.test(link.origin) &&
        /^\/archives\/[CDG][A-Z0-9]+\/p\d{16}$/.test(link.pathname)
      ) {
        const id = randomBytes(18).toString("base64url");
        if (forwards.size >= 100) forwards.delete(forwards.keys().next().value);
        forwards.set(id, {
          host: link.hostname,
          source: link.pathname,
          channel: result.channel,
          ts: result.ts,
          expires: now() + 600000,
        });
        return { ...result, previewId: id };
      }
    }
    return result;
  };
}

export function handler(dispatch, code, registry = sessions(null, code)) {
  return async (req, res) => {
    // T3 Desktop strips its synthetic Origin before sending requests to loopback.
    const origin = req.headers.origin ?? "t3code://app";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    function fail(status, error) {
      res.writeHead(status).end(JSON.stringify({ ok: false, error }));
    }
    if (req.headers.host !== address || req.url !== "/api") return fail(404, "not_found");
    if (
      !["t3code://app", "t3code-dev://app"].includes(origin) &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    )
      return fail(403, "origin_denied");
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const auth = req.headers.authorization ?? "";
    const paired = auth === "Bearer " + code;
    if (req.method === "POST" && auth === "Session bootstrap")
      return res.end(JSON.stringify({ ok: true, epoch: registry.epoch }));
    if (req.method !== "POST" || (!paired && !auth.startsWith("Session ")))
      return fail(401, "invalid_pairing_code");
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1000000) return fail(413, "too_large");
      }
      const session = paired ? null : registry.authorize(origin, auth, body);
      if (!paired && !session) return fail(401, "invalid_session");
      const { method, params } = JSON.parse(body);
      if (method === "pair") {
        if (!paired) return fail(403, "pairing_required");
        return res.end(JSON.stringify(registry.pair(origin, params.key)));
      }
      if (method === "disconnect" && session) {
        registry.revoke(session);
        return res.end(JSON.stringify({ ok: true }));
      }
      const result = await dispatch(method, params);
      if (method === "image") {
        res.setHeader("Content-Type", result.type);
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.end(result.bytes);
      }
      res.end(JSON.stringify(result));
    } catch (error) {
      fail(200, /^[a-z0-9_]+$/.test(error.message) ? error.message : "request_failed");
    }
  };
}

export function start(token, paired) {
  if (!token?.startsWith("xoxp-")) throw Error("Set SLACK_USER_TOKEN to a Slack user token");
  const dir = join(homedir(), ".local/share/t3-slack");
  const appToken = process.env.SLACK_APP_TOKEN || vault(join(dir, "socket"), token).read("app");
  const cache = vault(join(dir, "cache"), token);
  const browser = browserWorker(dir, browserStore(dir, token));
  const code = randomBytes(24).toString("base64url");
  createServer(
    handler(
      companion(slackClient(token), {
        browser,
        cache,
        drafts: vault(join(dir, "drafts"), token),
        socket: appToken ? (notify, status) => listen(appToken, notify, status) : undefined,
      }),
      code,
      sessions(join(homedir(), ".local/share/t3-slack/devices.json"), token),
    ),
  ).listen(47477, "127.0.0.1", () => {
    paired(code);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(process.env.SLACK_USER_TOKEN, (code) => console.log("Local companion pairing code:", code));
}
