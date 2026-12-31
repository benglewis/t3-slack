export const filters = {
  all: "All Slack messages",
  attention: "DMs & mentions",
  vip: "VIPs",
  dm: "DMs",
  channel: "Channels",
} as const;

export type Pane = "regular" | "settled";
export type Preferences = Record<Pane, { visible: boolean; filter: keyof typeof filters }>;

export interface Activity {
  author: string;
  mentions: readonly string[];
}

export interface Conversation {
  settled: boolean;
  direct: boolean;
  messages: readonly Activity[];
}

export function hasNewUnread(
  messages: readonly { ts: string }[],
  through: string | undefined,
  unread: (ts: string) => boolean,
) {
  return messages.some((m) => (!through || Number(m.ts) > Number(through)) && unread(m.ts));
}

export function keepUnreadActive<T extends { id: string }>(
  baseline: ReadonlySet<string>,
  rows: readonly T[],
  isRead: (row: T) => boolean,
) {
  let added: Set<string> | undefined;
  for (const row of rows) {
    if (baseline.has(row.id) || isRead(row)) continue;
    (added ??= new Set(baseline)).add(row.id);
  }
  return added ?? baseline;
}

export function inPane(
  row: Conversation,
  pane: Pane,
  preferences: Preferences,
  viewer: string,
  vips: ReadonlySet<string>,
): boolean {
  const { visible, filter } = preferences[pane];
  if (!visible || !row.messages.length || row.settled !== (pane === "settled")) return false;
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return row.direct || row.messages.some((message) => message.mentions.includes(viewer));
    case "vip":
      return row.messages.some((message) => vips.has(message.author));
    case "dm":
      return row.direct;
    case "channel":
      return !row.direct;
  }
}

export function interleave<T>(
  code: { time: number; rows: T[] }[],
  slack: { time: number; rows: T[] }[],
) {
  if (!slack.length) return code.flatMap((group) => group.rows);
  return [...code, ...slack].sort((a, b) => b.time - a.time).flatMap((group) => group.rows);
}

export type Reminder = { until: number; ts: string; root: string; channel: string };
export function partitionReminders(saved: Record<string, Reminder>, now: number) {
  const sleeping: [string, Reminder][] = [];
  const due: [string, Reminder][] = [];
  for (const entry of Object.entries(saved)) (entry[1].until > now ? sleeping : due).push(entry);
  sleeping.sort((a, b) => a[1].until - b[1].until);
  return { sleeping, due };
}

export function groupPosts<
  T extends { ts: string; thread_ts?: string; reply_count?: number; latest_reply?: string },
>(channel: string, messages: T[], pendingRoots: readonly string[] = []) {
  const threads = new Set(pendingRoots);
  for (const m of messages) {
    if (m.thread_ts && m.thread_ts !== m.ts) threads.add(m.thread_ts);
    if (m.reply_count || m.latest_reply) threads.add(m.ts);
  }
  const groups = new Map<string, T[]>();
  for (const m of new Map(messages.map((m) => [m.ts, m])).values()) {
    const root = m.thread_ts || m.ts;
    const key = threads.has(root) ? root : channel;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }
  return groups;
}
export function roomTimeline<T extends { ts: string; reply_count?: number }>(
  groups: Iterable<[string, T[]]>,
  room: string,
) {
  const messages: T[] = [];
  const replies = new Map<string, number>();
  for (const [key, items] of groups) {
    if (key === room) {
      messages.push(...items);
      continue;
    }
    const root = items.find((m) => m.ts === key);
    if (!root) continue;
    messages.push(root);
    replies.set(key, Math.max(root.reply_count ?? 0, items.length - 1));
  }
  return { messages: messages.sort((a, b) => a.ts.localeCompare(b.ts)), replies };
}

export function recentEmoji(previous: string[], name: string) {
  return [name, ...previous.filter((item) => item !== name)].slice(0, 16);
}

export type Destination = { id: string; name: string; direct: boolean };
export function paletteRank(room: { direct: boolean; user?: string }, thread: boolean) {
  if (thread) return 3;
  if (!room.direct) return 2;
  return room.user ? 0 : 1;
}
export function destinations(rooms: Destination[], query: string) {
  const input = query.trim().toLowerCase();
  const terms = input.replace(/^[@#]/, "").trim().split(/\s+/);
  const exact: Destination[] = [],
    prefix: Destination[] = [],
    others: Destination[] = [];
  for (const room of rooms) {
    if ((input.startsWith("#") && room.direct) || (input.startsWith("@") && !room.direct)) continue;
    const name = room.name.toLowerCase();
    if (name === terms.join(" ")) exact.push(room);
    else if (terms.every((t) => name.includes(t) || room.id.toLowerCase() === t))
      (name.startsWith(terms[0]) ? prefix : others).push(room);
  }
  return exact.concat(prefix, others);
}

import type { Part } from "./format";
export function mentions(message: { text?: string; blocks?: Part[] }) {
  const ids: string[] = [];
  function visit(part: Part) {
    if (part.type === "user" && part.user_id) ids.push(part.user_id);
    part.elements?.forEach(visit);
  }
  const rich = message.blocks?.filter((b) => b.type === "rich_text");
  if (rich?.length) rich.forEach(visit);
  else
    for (const match of (message.text ?? "").matchAll(/<@(\w+)(?:\|[^>]*)?>/g)) ids.push(match[1]);
  return ids;
}
export function visibleUnread(
  unread: boolean,
  muted: boolean,
  ids: readonly string[],
  viewer: string,
) {
  return unread && (!muted || ids.includes(viewer));
}

export function syncedSend(
  send: { client_msg_id: string; channel: string; confirmed?: string; fileId?: string },
  channels: readonly {
    id: string;
    messages: readonly { ts: string; client_msg_id?: string; files?: { id?: string }[] }[];
  }[],
) {
  return (
    channels
      .find((c) => c.id === send.channel)
      ?.messages.some(
        (m) =>
          m.ts === send.confirmed ||
          m.client_msg_id === send.client_msg_id ||
          (!!send.fileId && m.files?.some((f) => f.id === send.fileId)),
      ) ?? false
  );
}

type Reaction = { name: string; count: number; users?: string[] };
export function withReaction(
  reactions: Reaction[] = [],
  viewer: string,
  name: string,
  add: boolean,
) {
  const current = reactions.find((r) => r.name === name);
  if (!!current?.users?.includes(viewer) === add) return reactions;
  if (!current) return [...reactions, { name, count: 1, users: [viewer] }];
  const users = current.users ?? [];
  return reactions
    .map((r) =>
      r !== current
        ? r
        : {
            ...r,
            count: r.count + (add ? 1 : -1),
            users: add ? [...users, viewer] : users.filter((id) => id !== viewer),
          },
    )
    .filter((r) => r.count > 0);
}

export function messageLinkKind(href: string) {
  const url = URL.parse(href);
  if (!url || url.username || url.password) return;
  if (githubFile(url)) return "github";
  if (
    url.origin === "https://github.com" &&
    /^\/[^/]+\/[^/]+\/pull\/[1-9]\d*(?:\/|$)/.test(url.pathname)
  )
    return "github";
  if (
    url.origin === "https://linear.app" &&
    /^\/[^/]+\/issue\/[A-Z][A-Z0-9_]*-[1-9]\d*(?:\/|$)/.test(url.pathname)
  )
    return "linear";
}

export function githubFile(url: URL) {
  if (url.origin !== "https://github.com" || url.username || url.password) return;
  const match = /^\/([\w.-]+\/[\w.-]+)\/blob\/([a-f0-9]{7,40})\/(.+)$/i.exec(url.pathname);
  if (!match) return;
  const range = /^#L([1-9]\d*)(?:-L?([1-9]\d*))?$/.exec(url.hash);
  try {
    const path = decodeURIComponent(match[3]);
    return {
      repository: match[1],
      commit: match[2],
      path,
      lines: range ? "R" + range[1] + (range[2] ? "-R" + range[2] : "") : "",
    };
  } catch {
    return;
  }
}

type PrRef = { repository: string; host: string; number: number; projectId: string };
type Query<T> = (target: {
  environmentId: string;
  input: object;
}) => Promise<{ _tag: string; value?: T }>;
export async function resolveFile(
  href: string,
  environmentId: string,
  list: Query<{ entries: PrRef[]; truncated: boolean }>,
  activity: Query<{ commits: { oid: string }[] }>,
) {
  const file = githubFile(new URL(href));
  if (!file) return href;
  if (!environmentId) return;
  const result = await list({
    environmentId,
    input: { host: "github.com", state: "all", involvement: "all", query: file.commit, limit: 25 },
  });
  if (result._tag !== "Success" || !result.value || result.value.truncated) return;
  const matches = result.value.entries.filter(
    (row) =>
      row.host === "github.com" && row.repository.toLowerCase() === file.repository.toLowerCase(),
  );
  if (matches.length !== 1) return;
  const { projectId, repository, host, number } = matches[0];
  const details = await activity({ environmentId, input: { projectId, repository, host, number } });
  if (
    details._tag !== "Success" ||
    details.value?.commits.filter((c) => c.oid.toLowerCase().startsWith(file.commit.toLowerCase()))
      .length !== 1
  )
    return;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.path));
  const digest = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return (
    "https://github.com/" + repository + "/pull/" + number + "/files#diff-" + digest + file.lines
  );
}
