import type { Profile } from "./Author";
import { Avatar } from "./Avatar";
import {
  sidebarPreview,
  isMembershipNotice,
  membershipText,
  previewText,
  matchingUsers,
  conversationHits,
  type ConversationHit,
} from "./mentions";
import { messageLinkKind, resolveFile } from "./inbox";
import { MessageLinkRouter, RateNotice, overlayOpen, onOverlayClose } from "./SlackNative";
import { restore, request, forget, pair, type Session } from "./session";
import {
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Snooze,
  Picker,
  ConversationRow as NativeRow,
  activityTime,
  Action,
  SidebarInset,
  useNavigation,
  useSlackSettle,
  useSlackFind,
  ThreadFindBar,
  useThreadFindHighlights,
  findThreadSearchOccurrences,
} from "./SlackNative";
import Messages, { emojiValue, type SlackMessage } from "./Messages";
import { Forward } from "./Forward";
import { compactLinks, quoteMessage, slackTarget } from "./format";
import { useStored } from "./stored";
import { useReads } from "./reads";
import {
  syncedSend,
  mentions,
  visibleUnread,
  groupPosts,
  roomTimeline,
  destinations,
  paletteRank,
  interleave,
  filters,
  inPane,
  keepUnreadActive,
  hasNewUnread,
  type Pane,
  type Preferences,
} from "./inbox";
import "./sidebar.css";
import { useSnoozes } from "./snoozes";
import type { Reminder } from "./inbox";

type Channel = {
  user?: string;
  id: string;
  name: string;
  direct: boolean;
  last_read: string;
  complete: boolean;
  before?: string;
  messages: SlackMessage[];
};
type Snapshot = {
  drafts?: Record<string, string>;
  profiles?: Record<string, Profile>;
  socketMode?: "connected" | "reconnecting" | "off";
  avatars?: Record<string, string>;
  team: string;
  viewer: string;
  channels: Channel[];
  users: Record<string, string>;
  emoji: Record<string, string>;
  loading?: boolean;
  progress?: { phase: "recent" | "unread"; retryAt?: number; checked: number; total: number };
  errors?: string[];
};
const defaults: Preferences = {
  regular: { visible: true, filter: "all" },
  settled: { visible: true, filter: "all" },
};
function roomId(channel: string) {
  return channel + ":" + channel;
}
function roomTitle(channel: Channel, thread = false) {
  const name = channel.direct ? channel.name : "#" + channel.name;
  return thread ? "Thread in " + name : name;
}
function emptyConversation(channel: Channel): ReturnType<typeof rows>[number] {
  return {
    id: roomId(channel.id),
    channel,
    title: roomTitle(channel),
    messages: [],
    threadRoot: undefined,
    preview: "",
    latest: "0",
  };
}
function rows(data: Snapshot, pending: Outgoing[]) {
  return data.channels
    .flatMap((channel) => {
      const roots = pending.flatMap((item) =>
        item.channel === channel.id && item.thread_ts ? [item.thread_ts] : [],
      );
      const groups = groupPosts(channel.id, channel.messages, roots);
      return Array.from(groups, ([key, messages]) => {
        messages.sort((a, b) => a.ts.localeCompare(b.ts));
        const last =
          messages.findLast((m) => !isMembershipNotice(m.subtype)) ?? messages[messages.length - 1];
        const source = key === channel.id ? last : messages[0];

        const preview = previewText(
          isMembershipNotice(source.subtype)
            ? membershipText(source, channel).replace("<#" + channel.id + ">", "#" + channel.name)
            : source.text || "Attachment",
          data.users,
        );
        return {
          id: channel.id + ":" + key,
          threadRoot: key === channel.id ? undefined : key,
          channel,
          messages,
          title: roomTitle(channel, key !== channel.id),
          preview,
          latest:
            key !== channel.id && Number(messages[0].latest_reply) > Number(last.ts)
              ? messages[0].latest_reply!
              : last.ts,
        };
      });
    })
    .sort((a, b) => b.latest.localeCompare(a.latest));
}

function findMessageRow(all: ReturnType<typeof rows>, channel: string, ts: string) {
  return all.find((row) => row.channel.id === channel && row.messages.some((m) => m.ts === ts));
}
export type Outgoing = {
  channel: string;
  thread_ts?: string;
  text: string;
  blocks: NonNullable<SlackMessage["blocks"]>;
  client_msg_id: string;
  confirmed?: string;
  failed?: string;
  uploads?: File[];
  fileId?: string;
};

function draftStore(api: (method: string, params: object) => Promise<unknown>) {
  const values = new Map<string, string>();
  const writes = new Map<string, Promise<void>>();
  function save(key: string, text: string) {
    values.set(key, text);
    const [channel, thread_ts] = key.split(":");
    const write = (writes.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (values.get(key) === text) await api("saveDraft", { channel, thread_ts, text });
      })
      .finally(() => {
        if (writes.get(key) === write) writes.delete(key);
      });
    writes.set(key, write);
    return write;
  }
  return { read: (key: string, initial: string) => values.get(key) ?? initial, save };
}
export type DraftStore = ReturnType<typeof draftStore>;

type SendApi = (
  method: string,
  params: object,
) => Promise<{ ts?: string; id?: string; fileId?: string }>;
async function upload(file: File, api: SendApi) {
  let id: string | undefined;
  const step = 512 * 1024;
  for (let offset = 0; offset < file.size; offset += step) {
    const bytes = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384)
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    const result = await api("uploadChunk", {
      id,
      name: file.name,
      size: file.size,
      offset,
      data: btoa(binary),
    });
    if (result.fileId) return { id: result.fileId, title: file.name };
    if (!result.id) break;
    id = result.id;
  }
  throw Error("upload_failed");
}

function useOutbox(
  snapshot: Snapshot | null,
  api: SendApi,
  refresh: () => void,
  drafts: DraftStore,
) {
  const account = JSON.stringify([snapshot?.team, snapshot?.viewer]);
  const [draftError, setDraftError] = useState(false);
  const [owner, setOwner] = useState(account);
  const [items, setItems] = useState<Outgoing[]>([]);
  const pending = useMemo(
    () =>
      owner === account && snapshot
        ? items.filter((item) => !syncedSend(item, snapshot.channels))
        : [],
    [account, owner, items, snapshot?.channels],
  );
  if (owner !== account) setOwner(account);
  if (pending.length !== items.length) setItems(pending);

  async function post(item: Outgoing) {
    const { channel, thread_ts, text, blocks, client_msg_id } = item;
    const body = { channel, thread_ts, text, blocks, client_msg_id, uploads: item.uploads };
    const same = (entry: Outgoing) => entry.client_msg_id === client_msg_id;
    setItems((list) =>
      list.some(same) ? list.map((entry) => (same(entry) ? body : entry)) : [...list, body],
    );
    try {
      let confirmed: string;
      if (item.uploads?.length) {
        const files = [];
        for (const file of item.uploads) files.push(await upload(file, api));
        const fileId = files[0].id;
        setItems((list) => list.map((entry) => (same(entry) ? { ...body, fileId } : entry)));
        await api("shareFiles", { channel, thread_ts, files, blocks: text ? blocks : undefined });
        confirmed = fileId;
      } else {
        const result = await api("chat.postMessage", {
          channel,
          thread_ts,
          text,
          blocks,
          client_msg_id,
        });
        if (!result.ts) throw Error("Missing message timestamp");
        confirmed = result.ts;
      }
      const key = channel + ":" + (thread_ts ?? "");
      if (drafts.read(key, "").trim() === text)
        void drafts.save(key, "").catch(() => setDraftError(true));
      setItems((list) => list.map((entry) => (same(entry) ? { ...entry, confirmed } : entry)));
    } catch (error) {
      const failed =
        error instanceof Error && error.message === "agent_check_slack"
          ? "Delivery unconfirmed. Check Slack and its draft before retrying."
          : error instanceof Error && error.message === "browser_login_required"
            ? "Sign in with node service.mjs browser-login to send agent messages."
            : error instanceof Error && error.message === "browser_busy"
              ? "Slack browser busy. Retry shortly."
              : item.uploads?.length && error instanceof Error && error.message === "missing_scope"
                ? "Add files:write to Slack user scopes and reinstall the Slack app."
                : "Delivery unconfirmed";
      setItems((list) => list.map((entry) => (same(entry) ? { ...entry, failed } : entry)));
    }
    refresh();
  }
  return {
    pending,
    draftError,
    post,
    dismiss: (id: string) => setItems((list) => list.filter((item) => item.client_msg_id !== id)),
  };
}

type PickSession = (prompt: string, leave: () => void) => void;
function mergeSnapshot(previous: Snapshot | null, next: Snapshot & { delta?: boolean }): Snapshot {
  if (!previous || !next.delta) return next;
  const changes = new Map<string, Channel>(next.channels.map((c: Channel) => [c.id, c]));
  const channels = changes.size
    ? previous.channels.map((c) => changes.get(c.id) ?? c)
    : previous.channels;
  if (
    !next.users &&
    channels === previous.channels &&
    previous.socketMode === next.socketMode &&
    previous.loading === next.loading &&
    JSON.stringify(previous.progress) === JSON.stringify(next.progress) &&
    JSON.stringify(previous.errors) === JSON.stringify(next.errors)
  )
    return previous;
  return {
    ...previous,
    ...(next.users
      ? {
          users: { ...previous.users, ...next.users },
          avatars: { ...previous.avatars, ...next.avatars },
          profiles: { ...previous.profiles, ...next.profiles },
        }
      : {}),
    channels,
    progress: next.progress,
    socketMode: next.socketMode,
    loading: next.loading,
    errors: next.errors,
  };
}

function useInbox(pickSession: PickSession) {
  const [token, setToken] = useState<Session | null>(null);
  const [connecting, setConnecting] = useState(true);
  const [snapshot, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const { selected, match, select } = useNavigation(
    JSON.stringify([snapshot?.team, snapshot?.viewer]),
  );
  const [version, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  const api = useCallback(
    async (method: string, params: object) => {
      if (!token) throw Error("Pair Slack first");
      const res = await request(token, method, params);
      if (res.status === 401) {
        await forget(token);
        setToken((current) => (current === token ? null : current));
        setData(null);
        setError("Slack session expired. Pair again.");
        throw Error("Session expired");
      }
      if (method === "image" && res.ok && res.headers.get("Content-Type")?.startsWith("image/"))
        return { ok: true, image: await res.blob() };
      const result = await res.json();
      if (!res.ok || !result.ok) throw Error(result.error || "Slack connection failed");
      return result;
    },
    [token],
  );
  const drafts = useMemo(() => draftStore(api), [api]);
  const outbox = useOutbox(snapshot, api, refresh, drafts);
  const reads = useReads(snapshot, api);
  const all = useMemo(
    () => (snapshot ? rows(snapshot, outbox.pending) : []),
    [snapshot?.channels, snapshot?.users, outbox.pending],
  );
  const activeId =
    (selected && match?.ts
      ? findMessageRow(all, selected.split(":")[0], match.ts)?.id
      : undefined) ?? selected;
  const hasSnapshot = useEffectEvent(() => !!snapshot);
  const focus = useEffectEvent(() => (document.hidden ? "" : activeId));
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    wake.current();
  }, [activeId]);
  useEffect(() => {
    if (!token) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    let since: number | undefined;
    let latest: Snapshot | null = null;
    let initialSync = !hasSnapshot();
    let failure = "";
    let buffered = false;
    function publish() {
      if (!active) return;
      buffered = overlayOpen();
      if (buffered) return;
      if (latest) setData(latest);
      setError(failure);
    }
    const unsubscribe = onOverlayClose(() => {
      if (buffered) publish();
    });
    let polling = false,
      again = false;
    function resume() {
      if (document.hidden) return;
      clearTimeout(timer);
      if (polling) again = true;
      else void poll();
    }
    async function poll() {
      polling = true;
      let interval = 12000;
      try {
        const visible = focus();
        const next = await api("snapshot", { since, focus: visible });
        if (active) {
          interval = document.hidden ? 12000 : visible ? 1200 : next.loading ? 2000 : 4000;
          since = next.revision;
          if (!next.loading) initialSync = false;
          if (!initialSync && next.progress?.phase !== "unread" && !next.progress?.retryAt) {
            next.loading = false;
            next.progress = undefined;
          }
          failure = "";
          latest = mergeSnapshot(latest, next);
          publish();
        }
      } catch (e) {
        if (active) {
          failure = String(e);
          publish();
        }
      }
      polling = false;
      if (active) timer = setTimeout(poll, again ? 0 : interval);
      again = false;
    }
    wake.current = resume;
    document.addEventListener("visibilitychange", resume);
    void poll();
    return () => {
      unsubscribe();
      wake.current = () => {};
      document.removeEventListener("visibilitychange", resume);
      active = false;
      clearTimeout(timer);
    };
  }, [api, version, token]);
  const key = "slack.sidebar:" + snapshot?.team + ":" + snapshot?.viewer;
  const reminders = useSnoozes(key);
  type Settings = {
    prefs: Preferences;
    ids: string[];
    externalThreads?: boolean;
    timestampLinks?: boolean;
    mutedIds?: string[];
  };
  const [saved, save] = useState<Record<string, Settings>>({});
  const {
    prefs,
    ids,
    externalThreads = false,
    timestampLinks = true,
    mutedIds = [],
  } = useMemo<Settings>(
    () =>
      saved[key] ?? JSON.parse(localStorage.getItem(key) || "null") ?? { prefs: defaults, ids: [] },
    [saved, key],
  );
  function persist(
    prefs: Preferences,
    ids: string[],
    muted = mutedIds,
    links = timestampLinks,
    external = externalThreads,
  ) {
    const next = {
      prefs,
      ids,
      mutedIds: muted,
      externalThreads: external,
      timestampLinks: links,
    };
    localStorage.setItem(key, JSON.stringify(next));
    save({ ...saved, [key]: next });
  }
  const muted = new Set(mutedIds);
  type Row = ReturnType<typeof rows>[number];
  const activeKey = key + ":active.v2";
  const [membership, saveMembership] = useStored<Record<string, string>>(
    snapshot ? key + ":membership.v3" : "",
    () =>
      Object.fromEntries(
        (JSON.parse(localStorage.getItem(activeKey) ?? "[]") as string[]).map((id) => [
          id,
          "active",
        ]),
      ),
  );
  const baseline = useMemo(
    () => new Set(Object.keys(membership).filter((id) => membership[id] === "active")),
    [membership],
  );
  function isRead(row: Row | undefined) {
    return !!row && !row.messages.some((m) => reads.unread(row.channel.id, m.ts));
  }
  const activeRows = keepUnreadActive(
    baseline,
    all,
    (row) =>
      !hasNewUnread(row.messages, membership[row.id], (ts) => reads.unread(row.channel.id, ts)),
  );
  useEffect(() => {
    if (activeRows === baseline) return;
    saveMembership((current) => {
      for (const id of activeRows)
        if (!baseline.has(id) && current[id] === membership[id]) current[id] = "active";
      return current;
    });
  }, [activeRows, baseline, membership, saveMembership]);
  function isSettled(row: Row) {
    return !activeRows.has(row.id);
  }
  function changeSettlement(row: Row, settled: boolean) {
    if (row.threadRoot) {
      const reply = row.messages.findLast(
        (m) => m.ts !== row.threadRoot && m.thread_ts === row.threadRoot,
      );
      if (reply || !settled)
        void api("threadRead", {
          channel: row.channel.id,
          root: row.threadRoot,
          ts: reply?.ts,
          cancel: !settled,
        }).catch(() => setError("Couldn’t update the Slack browser sync queue."));
    }
    saveMembership((current) => ({ ...current, [row.id]: settled ? row.latest : "active" }));
  }
  function toggleMute(id: string) {
    persist(prefs, ids, muted.has(id) ? mutedIds.filter((x) => x !== id) : [...mutedIds, id]);
  }
  const vips = new Set(ids);
  function toggleVip(id: string) {
    persist(prefs, vips.has(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }
  const [fetching, setFetching] = useState("");
  const [historyError, setHistoryError] = useState("");
  async function loadHistory(channel: string, ts?: string) {
    setFetching(channel);
    setHistoryError("");
    try {
      await api(ts ? "thread" : "older", { channel, ts });
      refresh();
    } catch (e) {
      setHistoryError(String(e));
    } finally {
      setFetching("");
    }
  }
  useEffect(() => {
    let active = true;
    restore()
      .then((session) => {
        if (active) setToken(session);
      })
      .catch(() => {
        if (active) setError("Could not restore Slack session.");
      })
      .finally(() => {
        if (active) setConnecting(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function connect(value: string, remember = false) {
    setConnecting(true);
    setError("");
    try {
      if (value) {
        const next = await pair(value, remember);
        setData(null);
        setToken(next);
      } else if (token) {
        const result = await request(token, "disconnect", {});
        if (result.status !== 401 && (!result.ok || !(await result.json()).ok))
          throw Error("Disconnect failed");
        await forget(token);
        setData(null);
        setToken(null);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setConnecting(false);
    }
  }
  return {
    pickSession,
    reminders,
    connect,
    connecting,
    fetching,
    loadHistory,
    historyError,
    token,
    outbox,
    drafts,
    snapshot,
    error: error || reads.syncError || snapshot?.errors?.[0],
    reads,
    isRead,
    all,
    prefs,
    vips,
    timestampLinks,
    externalThreads,
    setExternalThreads: (enabled: boolean) =>
      persist(prefs, ids, mutedIds, timestampLinks, enabled),
    setTimestampLinks: (enabled: boolean) => persist(prefs, ids, mutedIds, enabled),
    isSettled,
    reopen: (row: Row) => changeSettlement(row, false),
    settle(row: Row) {
      if (isSettled(row) && !reminders.saved[row.id]) {
        changeSettlement(row, false);
        return;
      }
      changeSettlement(row, true);
      reads.settle(row.channel.id, row.messages);
      for (const [id, value] of Object.entries(reminders.saved)) {
        if ((findMessageRow(all, value.channel, value.ts)?.id ?? id) === row.id)
          reminders.change(id);
      }
      if (row.id === activeId) select("");
    },
    toggleMute,
    muted,
    toggleVip,
    update: (p: Preferences) => persist(p, ids),
    selected: activeId,
    match,
    select,
    api,
    refresh,
  };
}
const Context = createContext<ReturnType<typeof useInbox> | null>(null);
function previewParts(text: string, workspace: Record<string, string>, images: boolean) {
  return compactLinks(text)
    .split(/(:[\w+-]+:(?::skin-tone-[2-6]:)?)/g)
    .map((piece, i) => {
      if (i % 2 === 0) return piece;
      const value = emojiValue(workspace, piece.slice(1, -1));
      if (typeof value === "string") return value;
      return value && images ? (
        <img key={i} className="sl-preview-emoji" loading="lazy" src={value.url} alt={piece} />
      ) : (
        piece
      );
    });
}
function ConversationRow(props: React.ComponentProps<typeof NativeRow>) {
  const workspace = useContext(Context)?.snapshot?.emoji ?? {};
  const parts = previewParts(props.preview, workspace, true);
  return (
    <NativeRow
      {...props}
      preview={parts.map((part) => (typeof part === "string" ? part : part.props.alt)).join("")}
      content={parts}
    />
  );
}
function useLinearLinks() {
  return useStored("t3.linear.openInIssues", () => true);
}
export function useSlackLinkSettings() {
  const [linear, saveLinear] = useLinearLinks();
  const state = useContext(Context);
  return {
    linear,
    setLinear: (enabled: boolean) => saveLinear(() => enabled),
    connected: !!state?.snapshot,
    external: state?.externalThreads ?? false,
    setExternal: state?.setExternalThreads,
    enabled: state?.timestampLinks ?? true,
    setEnabled: state?.setTimestampLinks,
  };
}
async function openSlackTarget(state: Inbox, ref: NonNullable<ReturnType<typeof slackTarget>>) {
  const room = state.snapshot?.channels.find((c) => c.id === ref.channel);
  if (!room) throw Error("unknown_channel");
  const target = findMessageRow(state.all, room.id, ref.ts);
  const root = target?.threadRoot ?? ref.root ?? ref.ts;
  await openHit(
    room,
    target?.id ?? room.id + ":" + root,
    { ...ref, root },
    state.api,
    state.refresh,
    state.select,
  );
}
export { appendSlackPrompt } from "./format";
export function SlackProvider({
  children,
  pickSession,
}: {
  children: ReactNode;
  pickSession: PickSession;
}) {
  const state = useInbox(pickSession);
  const [linear] = useLinearLinks();
  useEffect(() => {
    if (!state.snapshot || state.externalThreads) return;
    function open(event: Event) {
      const { href, fallback } = (event as CustomEvent<{ href: string; fallback: () => void }>)
        .detail;
      const ref = slackTarget(href);
      if (!ref || !state.snapshot?.channels.some((room) => room.id === ref.channel)) return;
      event.preventDefault();
      void openSlackTarget(state, ref).catch(fallback);
    }
    window.addEventListener("t3-slack-open-message", open);
    return () => window.removeEventListener("t3-slack-open-message", open);
  }, [state]);
  return (
    <Context.Provider value={state}>
      <MessageLinkRouter resolveFile={resolveFile} classify={messageLinkKind} linear={linear} />
      {children}
    </Context.Provider>
  );
}
function AddPeople({
  room,
  snapshot,
  api,
}: {
  room: Channel;
  snapshot: Snapshot;
  api: Inbox["api"];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [members, setMembers] = useState<Set<string>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || room.direct) return;
    let live = true;
    api("channelMembers", { channel: room.id }).then(
      (r) => {
        if (live) setMembers(new Set<string>(r.members));
      },
      () => {
        if (live) setError("Couldn’t load members. Close and try again.");
      },
    );
    return () => {
      live = false;
    };
  }, [open, room.id, room.direct, api]);
  function toggle(next: boolean) {
    if (busy) return;
    setOpen(next);
    setQuery("");
    setSelected([]);
    setMembers(undefined);
    setError("");
  }
  async function submit() {
    if (busy || (!room.direct && !selected.length)) return;
    setBusy(true);
    setError("");
    try {
      if (room.direct) await api("openDM", { channel: room.id });
      else await api("invitePeople", { channel: room.id, users: selected });
      toggle(false);
    } catch (err) {
      setError(
        room.direct
          ? "Couldn’t open Slack."
          : "Slack couldn’t add everyone. Check membership before retrying. " + String(err),
      );
    } finally {
      setBusy(false);
    }
  }
  const matches = members
    ? matchingUsers(snapshot.users, query.trim().replace(/^@/, "").toLowerCase())
        .filter((id) => id !== snapshot.viewer && !members.has(id) && !selected.includes(id))
        .slice(0, 50)
    : [];
  return (
    <Picker label="Add people" open={open} onOpenChange={toggle}>
      <div className="flex flex-col gap-3 p-2 text-base">
        <strong>
          Add people to <bdi>{roomTitle(room)}</bdi>
        </strong>
        {room.direct ? (
          <p>
            In Slack, click the names at the top of this DM, choose Add people and select how much
            history to share.
          </p>
        ) : (
          <>
            <input
              autoFocus
              aria-label="Find people"
              placeholder="Find people"
              className="rounded-md border border-border px-3 py-2"
              value={query}
              disabled={busy}
              onChange={(e) => setQuery(e.target.value)}
            />
            {selected.length > 0 && (
              <div className="flex max-h-28 flex-wrap gap-1 overflow-auto">
                {selected.map((id) => (
                  <button
                    type="button"
                    key={id}
                    disabled={busy}
                    aria-label={"Remove " + snapshot.users[id]}
                    className="rounded-md bg-accent px-2 py-1"
                    onClick={() => setSelected(selected.filter((x) => x !== id))}
                  >
                    {snapshot.users[id]} ×
                  </button>
                ))}
              </div>
            )}
            <div className="sl-menu-scroll">
              {!members && !error && "Loading members…"}
              {members && !matches.length && "No matching people to add"}
              {matches.map((id) => (
                <button
                  type="button"
                  key={id}
                  disabled={busy}
                  className="flex w-full items-center gap-2 rounded-md p-2 text-start hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    setSelected([...selected, id]);
                    setQuery("");
                  }}
                >
                  <Avatar name={snapshot.users[id]} url={snapshot.avatars?.[id]} />
                  <bdi>{snapshot.users[id]}</bdi>
                  <small className="ml-auto text-muted-foreground">{id}</small>
                </button>
              ))}
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
          disabled={busy || (!room.direct && !selected.length)}
          onClick={() => void submit()}
        >
          {room.direct
            ? "Open DM in Slack"
            : selected.length
              ? "Add " + selected.length + (selected.length === 1 ? " person" : " people")
              : "Add people"}
        </button>
      </div>
    </Picker>
  );
}
export function SlackContent({ children }: { children: ReactNode }) {
  const state = useContext(Context)!;
  const { selected, select, snapshot, all, reads } = state;
  const loaded =
    (state.match?.ts && selected
      ? findMessageRow(all, selected.split(":")[0], state.match.ts)
      : undefined) ?? all.find((r) => r.id === selected);
  const room = !loaded && selected && snapshot?.channels.find((c) => roomId(c.id) === selected);
  const row = loaded ?? (room ? emptyConversation(room) : undefined);
  const timeline = useMemo(() => {
    if (!row || row.threadRoot) return;
    const id = row.channel.id;
    return roomTimeline<SlackMessage>(
      all.filter((r) => r.channel.id === id).map((r) => [r.threadRoot ?? id, r.messages]),
      id,
    );
  }, [all, row?.channel.id, row?.threadRoot]);

  useSlackSettle(!!loaded, () => {
    if (row) state.settle(row);
  });
  if (!row || !snapshot) return children;
  return (
    <SidebarInset>
      <ConversationFind
        key={row.channel.id}
        room={row.channel}
        state={state}
        users={snapshot.users}
      >
        {(controls, findMatch, searching) => (
          <Messages
            header={(author) => (
              <header data-chat-header className="sl-topbar">
                {row.threadRoot ? (
                  <>
                    {row.channel.user ? (
                      author(row.channel.user, row.channel.name, 24, () =>
                        select(roomId(row.channel.id)),
                      )
                    ) : (
                      <button
                        type="button"
                        className="sl-header-title cursor-pointer hover:underline"
                        onClick={() => select(roomId(row.channel.id))}
                      >
                        {roomTitle(row.channel)}
                      </button>
                    )}
                    <span aria-hidden="true">›</span>
                    <span className="sl-header-title">
                      Thread · <bdi>{previewParts(row.preview, snapshot.emoji, true)}</bdi>
                    </span>
                  </>
                ) : row.channel.user ? (
                  author(row.channel.user, row.channel.name, 24)
                ) : (
                  <span className="sl-header-title">{row.title}</span>
                )}
                {controls}
                <AddPeople
                  key={row.channel.id}
                  room={row.channel}
                  snapshot={snapshot}
                  api={state.api}
                />
                {loaded && (
                  <Action
                    label={
                      state.isSettled(row) && !state.reminders.saved[row.id]
                        ? "Un-settle thread"
                        : "Settle thread"
                    }
                    onClick={() => state.settle(row)}
                  />
                )}{" "}
                <Action
                  label={state.muted.has(row.channel.id) ? "Unmute in T3" : "Mute in T3"}
                  aria-pressed={state.muted.has(row.channel.id)}
                  onClick={() => state.toggleMute(row.channel.id)}
                />
                {!row.threadRoot && row.channel.before && (
                  <Action
                    label="Load older messages"
                    disabled={!!state.fetching}
                    onClick={() => void state.loadHistory(row.channel.id)}
                  />
                )}
                {state.fetching === row.channel.id && <span>Loading history…</span>}
                {state.historyError && <span role="alert">{state.historyError}</span>}
              </header>
            )}
            key={row.id}
            match={searching ? findMatch : state.match?.ts}
            channel={row.channel}
            messages={timeline?.messages ?? row.messages}
            replies={timeline?.replies}
            timestampLinks={state.timestampLinks}
            externalThreads={state.externalThreads}
            openThread={(ref) => openSlackTarget(state, ref)}
            forwardToSession={(prompt) => state.pickSession(prompt, () => select(""))}
            openDirect={async (user) => {
              const existing = snapshot.channels.find((c) => c.user === user);
              if (existing) {
                select(roomId(existing.id));
                return;
              }
              const { channel } = await state.api("directMessage", { user });
              state.refresh();
              select(roomId(channel));
            }}
            drafts={state.drafts}
            saved={snapshot.drafts}
            draftError={state.outbox.draftError}
            post={(item) => {
              const sending = state.outbox.post(item);
              if (item.thread_ts && !row.threadRoot)
                select(row.channel.id + ":" + item.thread_ts, item.thread_ts);
              return sending;
            }}
            dismiss={state.outbox.dismiss}
            pending={state.outbox.pending.filter(
              (item) =>
                item.channel === row.channel.id &&
                (item.thread_ts
                  ? row.messages.some((m) => m.ts === item.thread_ts)
                  : !row.threadRoot),
            )}
            team={snapshot.team}
            threadRoot={row.threadRoot}
            viewer={snapshot.viewer}
            profiles={snapshot.profiles}
            avatars={snapshot.avatars}
            users={snapshot.users}
            emoji={snapshot.emoji}
            channels={snapshot.channels}
            api={state.api}
            refresh={state.refresh}
            vips={state.vips}
            toggleVip={state.toggleVip}
            unread={(ts) => reads.unread(row.channel.id, ts)}
            reminder={(m) => (
              <ReminderButton
                id={timeline?.replies.has(m.ts) ? row.channel.id + ":" + m.ts : row.id}
                target={target(row.channel.id, m)}
              />
            )}
            mark={(ts, value) => {
              const owner = timeline?.replies.has(ts)
                ? findMessageRow(all, row.channel.id, ts)
                : row;
              if (owner && value === "unread") state.reopen(owner);
              reads.mark(row.channel.id, ts, value);
            }}
          />
        )}
      </ConversationFind>
    </SidebarInset>
  );
}
function rowKey(node: ReactNode) {
  return isValidElement(node) ? String(node.key) : "";
}
export function useSlackSnoozedCount() {
  return useContext(Context)!.reminders.sleeping.length;
}
function target(channel: string, m: SlackMessage) {
  return { channel, root: m.thread_ts || m.ts, ts: m.ts };
}
function ReminderButton({ id, target }: { id: string; target: Omit<Reminder, "until"> }) {
  const { reminders, selected, select } = useContext(Context)!;
  const saved = reminders.saved[id];
  const cancel = () => reminders.change(id);
  if (saved?.ts === target.ts && reminders.sleeping.some(([key]) => key === id))
    return <Action label="Unsnooze" onClick={cancel} />;
  return (
    <Snooze
      dismiss={saved?.ts === target.ts ? cancel : undefined}
      schedule={(until) => {
        reminders.change(id, { ...target, until });
        if (selected === id) select("");
      }}
    />
  );
}
function ReminderRow({
  id,
  value,
  awake = false,
}: {
  id: string;
  value: Reminder;
  awake?: boolean;
}) {
  const { snapshot, api, refresh, select, all, settle, isRead } = useContext(Context)!;
  const row = findMessageRow(all, value.channel, value.ts);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const room = snapshot?.channels.find((c) => c.id === value.channel);
  const message = room?.messages.find((m) => m.ts === value.ts);
  async function open() {
    setBusy(true);
    setError("");
    try {
      if (!message) {
        await api("openResult", { channel: value.channel, root: value.root });
        refresh();
      }
      select(id, value.ts);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ConversationRow
      read={isRead(row)}
      name={row?.threadRoot ? row.title : (room?.name ?? "Slack")}
      direct={!!room?.direct}
      preview={error || previewText(message?.text || "Open Slack message", snapshot?.users ?? {})}
      status={awake ? "Woke" : new Date(value.until).toLocaleString()}
      settle={awake && row ? () => settle(row) : undefined}
      disabled={busy || !room}
      open={() => void open()}
    >
      <ReminderButton id={id} target={value} />
    </ConversationRow>
  );
}
export function SlackList({
  items,
  expanded,
  sleepingExpanded,
}: {
  sleepingExpanded: boolean;
  items: ReactNode[];
  expanded: boolean;
}) {
  const { reminders } = useContext(Context)!;
  const split = items.findIndex((n) => rowKey(n) === "settled-shelf-header");
  const start = items.findIndex((n) => rowKey(n) === "pinned-divider") + 1;
  const boundary = items.findIndex((n) =>
    ["working-shelf-header", "snoozed-shelf-header", "settled-shelf-header"].includes(rowKey(n)),
  );
  const end = boundary < 0 ? items.length : boundary;
  const settled = items.findIndex((n) => rowKey(n) === "settled-placeholder") + 1;
  return (
    <>
      {items.slice(0, start)}
      <SlackPane pane="regular" code={items.slice(start, end)} />
      {items.slice(end, split < 0 ? items.length : split)}
      {sleepingExpanded &&
        reminders.sleeping.map(([id, value]) => <ReminderRow key={id} id={id} value={value} />)}
      {split >= 0 && items.slice(split, settled || items.length)}
      {expanded && <SlackPane pane="settled" code={settled ? items.slice(settled) : []} />}
    </>
  );
}
function groupRows(nodes: ReactNode[]) {
  const groups: { time: number; rows: ReactNode[] }[] = [];
  let folder = false;
  for (const node of nodes) {
    const key = rowKey(node);
    const props = isValidElement<{
      thread?: unknown;
      outline?: { members: unknown[] };
      navigationParent?: string;
    }>(node)
      ? node.props
      : {};
    const previous = groups.at(-1);
    if (key.startsWith("project-folder:")) folder = true;
    const time = (thread: unknown) => Date.parse(activityTime(thread) ?? "") || 0;
    const at = props.thread
      ? time(props.thread)
      : (props.outline?.members.reduce<number>((max, m) => Math.max(max, time(m)), 0) ?? 0);
    if (
      previous &&
      (key.startsWith("project-folder-more:") ||
        (props.thread &&
          (folder || (props.navigationParent && !props.navigationParent.startsWith("shelf:")))))
    ) {
      previous.rows.push(node);
      previous.time = Math.max(previous.time, at);
    } else groups.push({ time: at, rows: [node] });
  }
  return groups;
}
function SlackPane({ pane, code }: { pane: Pane; code: ReactNode[] }) {
  const [older, setOlder] = useState("");
  const {
    reminders,
    connect,
    connecting,
    token,
    snapshot,
    error,
    reads,
    isRead,
    isSettled,
    all,
    prefs,
    vips,
    muted,
    update,
    select,
    selected,
    fetching,
    loadHistory,
    historyError,
    settle,
  } = useContext(Context)!;
  const [limit, more] = useState(12);
  const regular = pane === "regular";
  if (!snapshot)
    return (
      <>
        {regular ? (
          <div className="slack-pane">
            {connecting || (token && !error) ? (
              "Connecting to Slack…"
            ) : token ? (
              <Action label="Disconnect Slack" onClick={() => void connect("")} />
            ) : (
              <form
                style={{ flexWrap: "wrap" }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void connect(String(data.get("code")).trim(), data.has("remember"));
                }}
              >
                <input
                  type="password"
                  name="code"
                  autoComplete="off"
                  placeholder="Slack pairing code"
                  aria-label="Slack pairing code"
                  required
                />
                <Action label="Connect" type="submit" />
                <label style={{ width: "100%" }}>
                  <input type="checkbox" name="remember" /> Remember this device
                </label>
              </form>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        ) : null}
        {code}
      </>
    );
  const setting = prefs[pane];
  const retry = snapshot.progress?.retryAt;
  const limited = retry && retry > Date.now();
  function matches(
    channel: Channel,
    messages: SlackMessage[],
    row?: ReturnType<typeof rows>[number],
  ) {
    const activity = messages.map((m) => ({ author: m.user || "", mentions: mentions(m) }));
    const settled =
      !!row &&
      (isSettled(row) ||
        (muted.has(channel.id) &&
          !activity.some((m, i) =>
            visibleUnread(
              reads.unread(channel.id, messages[i].ts),
              true,
              m.mentions,
              snapshot!.viewer,
            ),
          )));
    return inPane(
      { direct: channel.direct, settled, messages: activity },
      pane,
      prefs,
      snapshot!.viewer,
      vips,
    );
  }
  const hidden = new Set(
    Object.entries(reminders.saved).map(
      ([id, value]) => findMessageRow(all, value.channel, value.ts)?.id ?? id,
    ),
  );
  const woke =
    regular && setting.visible
      ? reminders.due.filter(([id, value]) => {
          const row =
            findMessageRow(all, value.channel, value.ts) ?? all.find((row) => row.id === id);
          if (row) return matches(row.channel, row.messages);
          const room = snapshot.channels.find((c) => c.id === value.channel);
          return setting.filter === "all" || (!!room && matches(room, [{ ts: value.ts }]));
        })
      : [];
  function mentionTarget(row: ReturnType<typeof rows>[number]) {
    if (!regular || !muted.has(row.channel.id)) return;
    return row.messages.findLast((m) =>
      visibleUnread(reads.unread(row.channel.id, m.ts), true, mentions(m), snapshot!.viewer),
    );
  }
  const items = all.filter(
    (row) =>
      row.messages.some((m) => !isMembershipNotice(m.subtype)) &&
      (regular || row.id !== selected) &&
      !hidden.has(row.id) &&
      (regular || !older || row.channel.id === older) &&
      matches(row.channel, row.messages, row),
  );
  const active = regular
    ? all.find(
        (row) =>
          row.id === selected &&
          !woke.some(
            ([id, value]) =>
              id === row.id || findMessageRow(all, value.channel, value.ts)?.id === row.id,
          ),
      )
    : undefined;
  const visible = active && !items.includes(active) ? [...items, active] : items;
  const ranked = visible
    .map((row) => {
      const mention = mentionTarget(row);
      return { row, mention, time: Number(mention?.ts ?? row.latest) * 1000 };
    })
    .sort((a, b) => b.time - a.time);
  return (
    <>
      <section className="slack-pane" aria-label={regular ? "Active Slack" : "Settled Slack"}>
        <div className="slack-controls">
          <button
            title={
              snapshot.socketMode === "connected"
                ? "Slack Socket Mode connected"
                : snapshot.socketMode === "reconnecting"
                  ? "Slack Socket Mode reconnecting · polling"
                  : "Slack · adaptive polling"
            }
            aria-pressed={setting.visible}
            onClick={() => update({ ...prefs, [pane]: { ...setting, visible: !setting.visible } })}
          >
            Slack {setting.visible ? items.length + woke.length : "off"}
          </button>
          <select
            aria-label={regular ? "Filter active Slack" : "Filter settled Slack"}
            value={setting.filter}
            onChange={(e) =>
              update({ ...prefs, [pane]: { visible: true, filter: e.target.value } })
            }
          >
            {Object.entries(filters).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          {regular && <Action label="Disconnect Slack" onClick={() => connect("")} />}
        </div>
        {regular && error && <p role="alert">{error}</p>}
        {regular && (snapshot.loading || !!limited) && (
          <div className="sl-progress">
            <span role="status">
              {snapshot.progress
                ? (snapshot.progress.phase === "recent"
                    ? "Checking conversations"
                    : "Loading unread history") +
                  " · " +
                  snapshot.progress.checked +
                  " / " +
                  snapshot.progress.total
                : "Refreshing Slack…"}
            </span>
            <span>
              {limited && retry ? (
                <RateNotice
                  label={"Slack rate limit · retry at " + new Date(retry).toLocaleTimeString()}
                />
              ) : null}
            </span>
          </div>
        )}
        {!regular && setting.visible && (older || snapshot.channels.some((c) => c.before)) && (
          <div className="slack-controls">
            <select
              aria-label="Older Slack history"
              value={older}
              onChange={(e) => setOlder(e.target.value)}
            >
              <option value="">Older history…</option>
              {snapshot.channels
                .filter((c) => c.before || c.id === older)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.direct ? c.name : "#" + c.name}
                  </option>
                ))}
            </select>
            <Action
              label="Load older messages"
              disabled={!!fetching || !snapshot.channels.some((c) => c.id === older && c.before)}
              onClick={() => {
                more(limit + 50);
                void loadHistory(older);
              }}
            />
          </div>
        )}
        {!regular && historyError && <p role="alert">{historyError}</p>}
      </section>
      {interleave<ReactNode>(groupRows(code), [
        ...woke.map(([id, value]) => ({
          time: value.until,
          rows: [<ReminderRow awake key={id} id={id} value={value} />],
        })),
        ...ranked
          .filter(({ row }, i) => i < limit || row === active)
          .map(({ row, mention, time }) => ({
            time,
            rows: [
              <ConversationRow
                key={"slack:" + row.id}
                active={selected === row.id}
                settle={regular || isSettled(row) ? () => settle(row) : undefined}
                reopen={isSettled(row)}
                read={isRead(row)}
                name={row.threadRoot ? row.title : row.channel.name}
                direct={row.channel.direct}
                avatar={
                  row.channel.user ? (
                    <Avatar
                      size={18}
                      name={row.channel.name}
                      url={snapshot.avatars?.[row.channel.user]}
                    />
                  ) : undefined
                }
                muted={muted.has(row.channel.id)}
                time={new Date(time).toISOString()}
                preview={
                  regular
                    ? sidebarPreview(
                        row,
                        snapshot,
                        (ts) => reads.unread(row.channel.id, ts),
                        mention,
                      )
                    : row.preview
                }
                replyCount={
                  row.threadRoot
                    ? Math.max(row.messages[0].reply_count ?? 0, row.messages.length - 1)
                    : undefined
                }
                open={() => {
                  select(row.id, mention?.ts);
                  const root = row.messages[0];
                  if (row.threadRoot && (root.reply_count ?? 0) > row.messages.length - 1)
                    void loadHistory(row.channel.id, row.threadRoot);
                }}
              >
                <ReminderButton id={row.id} target={target(row.channel.id, row.messages.at(-1)!)} />
              </ConversationRow>,
            ],
          })),
      ])}
      {items.length > limit && (
        <Action label="Show more Slack conversations" onClick={() => more(limit + 24)} />
      )}
    </>
  );
}

type Hit = ConversationHit;
function searchRows(
  snapshot: Snapshot,
  all: ReturnType<typeof rows>,
  query: string,
  remote: Hit[],
) {
  const term = query.trim().toLowerCase();
  const hits = new Map<string, Hit>();
  if (term)
    for (const room of destinations(snapshot.channels, term)) {
      hits.set(roomId(room.id), {
        channel: room.id,
        ts: "",
        root: "",
        text: room.direct ? "Direct message" : "Channel",
      });
    }
  const names = new Set(hits.keys());
  for (const row of all) {
    if (names.has(row.id)) continue;
    const msg =
      row.messages.findLast(
        (m) =>
          previewText(m.text ?? "", snapshot.users)
            .toLowerCase()
            .includes(term) || snapshot.users[m.user ?? ""]?.toLowerCase().includes(term),
      ) ?? (names.has(roomId(row.channel.id)) ? row.messages[0] : undefined);
    if (msg)
      hits.set(row.id, {
        channel: row.channel.id,
        root: msg.thread_ts || msg.ts,
        ts: msg.ts,
        text: msg.text || "Attachment",
      });
  }
  const channels = new Map(snapshot.channels.map((c) => [c.id, c]));
  for (const hit of remote) {
    const room = channels.get(hit.channel);
    if (!room) continue;
    const key = findMessageRow(all, room.id, hit.ts)?.id ?? room.id + ":" + hit.root;
    if (!hits.has(key)) hits.set(key, hit);
  }
  return { hits, channels };
}
type Inbox = ReturnType<typeof useInbox>;
async function openHit(
  room: Channel,
  id: string,
  hit: Pick<Hit, "root" | "ts">,
  api: Inbox["api"],
  refresh: Inbox["refresh"],
  select: Inbox["select"],
) {
  if (!hit.ts) {
    select(id);
    return;
  }
  const root = room.messages.find((m) => m.ts === hit.root);
  if (
    !root ||
    !room.messages.some((m) => m.ts === hit.ts) ||
    (root.reply_count &&
      room.messages.filter((m) => m.thread_ts === root.ts && m.ts !== root.ts).length <
        root.reply_count)
  ) {
    await api("openResult", { channel: room.id, root: hit.root });
    refresh();
  }
  select(id, hit.ts);
}
type PaletteResult = {
  id: string;
  title: string;
  description: string;
  keepOpen?: boolean;
  run: () => Promise<void>;
};
export function useSlackPalette(query: string): PaletteResult[] {
  const inbox = useContext(Context);
  const [remote, setRemote] = useState<{
    query: string;
    hits: Hit[];
    more: boolean;
    page: number;
    error?: string;
  }>();
  const current = remote?.query === query ? remote : undefined;
  const snapshot = inbox?.snapshot;
  const matches = useMemo(
    () =>
      snapshot && inbox && query.trim()
        ? searchRows(snapshot, inbox.all, query, current?.hits ?? [])
        : null,
    [snapshot, inbox?.all, query, current],
  );
  if (!inbox || !snapshot || !matches) return [];
  const { api, select, refresh } = inbox;
  function rank([id, hit]: [string, Hit]) {
    return paletteRank(matches!.channels.get(hit.channel)!, id !== roomId(hit.channel));
  }
  const results: PaletteResult[] = Array.from(matches.hits)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 40 + (current?.hits.length ?? 0))
    .map(([id, hit]) => {
      const room = matches.channels.get(hit.channel)!;
      return {
        id,
        title: roomTitle(
          room,
          id !== roomId(room.id) &&
            (hit.root !== hit.ts || inbox.all.some((r) => r.id === id && r.threadRoot)),
        ),
        description: previewParts(
          previewText(hit.text, snapshot.users),
          snapshot.emoji,
          false,
        ).join(""),
        run: () => openHit(room, id, hit, api, refresh, select),
      };
    });
  if (!current || current.more)
    results.push({
      id: "remote",
      title: current?.error ? "Retry Slack search" : current ? "More from Slack" : "Search Slack",
      description: current?.error ?? "Search older workspace messages",
      keepOpen: true,
      run: async () => {
        const page = (current?.page ?? 0) + 1;
        try {
          const result = await api("search", { query, page });
          setRemote({
            query,
            hits: [...(current?.hits ?? []), ...result.matches],
            more: result.more,
            page,
          });
        } catch (error) {
          setRemote({
            query,
            hits: current?.hits ?? [],
            page: page - 1,
            more: true,
            error: String(error),
          });
        }
      },
    });
  if (!results.length && current)
    results.push({
      id: "empty",
      title: "No Slack matches",
      description: query,
      keepOpen: true,
      run: async () => {},
    });
  return results;
}
export function SlackSearch({ query, clear }: { query: string; clear: () => void }) {
  const { snapshot, all, api, select, refresh, isRead } = useContext(Context)!;
  const [remote, setRemote] = useState<Hit[]>([]);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(8);
  if (!snapshot) return null;
  const { hits, channels } = searchRows(snapshot, all, query, remote);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="slack-pane" aria-label="Slack search">
      <div className="slack-controls">
        <strong>Slack · {hits.size}</strong>
        {page > 0 && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await api("search", { query, page });
                setRemote([...remote, ...result.matches]);
                setPage(result.more ? page + 1 : 0);
                setLimit(limit + 20);
              })
            }
          >
            {page === 1 ? "Search Slack" : "More from Slack"}
          </button>
        )}
      </div>
      {busy && <p>Loading…</p>}
      {error && <p role="alert">{error}</p>}
      {Array.from(hits)
        .slice(0, limit)
        .map(([id, hit]) => {
          const room = channels.get(hit.channel)!;
          return (
            <ConversationRow
              read={isRead(all.find((row) => row.id === id))}
              name={
                all.find((r) => r.id === id && r.threadRoot)?.title ??
                (hit.root !== hit.ts ? roomTitle(room, true) : room.name)
              }
              direct={room.direct}
              preview={previewText(hit.text, snapshot.users)}
              key={id}
              disabled={busy}
              open={() =>
                void run(async () => {
                  await openHit(room, id, hit, api, refresh, select);
                  clear();
                })
              }
            />
          );
        })}
      {hits.size > limit && (
        <Action label="Show more Slack conversations" onClick={() => setLimit(limit + 20)} />
      )}
    </section>
  );
}

export function SlackForward({ text }: { text: string }) {
  const [quote, setQuote] = useState("");
  return (
    <Picker
      label="Forward to Slack"
      open={!!quote}
      onOpenChange={(open) => setQuote(open ? text : "")}
    >
      {quote && <QuotePicker quote={quote} close={() => setQuote("")} />}
    </Picker>
  );
}
function QuotePicker({ quote, close }: { quote: string; close: () => void }) {
  const inbox = useContext(Context);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const snapshot = inbox?.snapshot;
  if (!snapshot || !inbox) return <p>Connect Slack in the sidebar to forward messages.</p>;
  async function send(channel: string, note: string) {
    if (!inbox || busy) return;
    setBusy(true);
    setError("");
    try {
      await inbox.api("chat.postMessage", quoteMessage(channel, note, quote));
      inbox.refresh();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t forward the message.");
      setBusy(false);
    }
  }
  return (
    <>
      <strong>Forward to Slack</strong>
      <blockquote
        dir="auto"
        className="my-2 max-h-32 overflow-auto border-l-2 border-border pl-3 text-base whitespace-pre-wrap wrap-anywhere"
      >
        {quote}
      </blockquote>
      {error && <p role="alert">{error}</p>}
      <Forward directory={snapshot} rooms={snapshot.channels} busy={busy} send={send} />
    </>
  );
}

function ConversationFind({
  room,
  state,
  users,
  children,
}: {
  room: Channel;
  state: Inbox;
  users: Snapshot["users"];
  children: (controls: ReactNode, match: string | undefined, searching: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState("");
  const [remote, setRemote] = useState<Hit[]>([]);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [focus, setFocus] = useState(0);
  const [navigation, setNavigation] = useState(0);
  const stepRef = useRef<((delta: 1 | -1) => void) | null>(null);
  const retry = useRef<() => void>(() => {});
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  function show() {
    setOpen(true);
    setFocus((n) => n + 1);
  }
  useSlackFind(show);
  const hits = useMemo(
    () =>
      open
        ? conversationHits(room, users, query, remote).flatMap((hit) => {
            const count = Math.max(1, findThreadSearchOccurrences(hit.text, query.trim()).length);
            return Array.from({ length: count }, (_, occurrence) => ({
              ...hit,
              occurrence,
              key: hit.ts + ":" + occurrence,
            }));
          })
        : [],
    [open, room, users, query, remote],
  );
  const index = hits.findIndex((hit) => hit.key === current);
  const hit = hits[index];
  useThreadFindHighlights({
    container: host,
    query: open ? query.trim() : "",
    activeRowId: hit?.ts ?? null,
    activeOccurrence: hit?.occurrence ?? 0,
    navigationId: navigation,
    onActiveRange: (range) => {
      if (!range || !host) return;
      const box = range.getBoundingClientRect(),
        bounds = host.getBoundingClientRect();
      if (box.top < bounds.top + 100 || box.bottom > bounds.bottom - 130) {
        const row = range.startContainer.parentElement?.closest("article");
        row?.scrollIntoView({ block: "center" });
      }
    },
  });
  const autoFind = useEffectEvent(() => {
    if (current || busy || !hits.length || error) return;
    const selected = state.all.find((row) => row.id === state.selected);
    const visible = new Set(selected?.messages.map((m) => m.ts));
    const preferred = hits.findIndex((h) => visible.has(h.ts));
    void go(preferred < 0 ? 0 : preferred);
  });
  useEffect(() => {
    if (!open || !query.trim() || !hits.length || current) return;
    const timer = setTimeout(autoFind, 180);
    return () => clearTimeout(timer);
  }, [open, query, hits.length, current]);
  function change(value: string) {
    request.current++;
    setQuery(value);
    setNavigation((n) => n + 1);
    setCurrent("");
    setRemote([]);
    setPage(1);
    setBusy(false);
    setError("");
  }
  function close() {
    change("");
    setOpen(false);
    requestAnimationFrame(() =>
      host?.querySelector<HTMLElement>('.sl-compose [contenteditable="true"]')?.focus(),
    );
  }
  useEffect(() => {
    if (!open) return;
    function escape(e: KeyboardEvent) {
      if (
        e.key !== "Escape" ||
        e.isComposing ||
        !host?.querySelector("[data-thread-find-bar]")?.contains(e.target as Node)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, host]);
  function step(direction: number) {
    if (!hits.length || busy) return;
    void go(
      index < 0
        ? direction > 0
          ? 0
          : hits.length - 1
        : (index + direction + hits.length) % hits.length,
    );
  }
  async function go(position: number) {
    const target = hits[position];
    if (!target) return;
    retry.current = () => void go(position);
    setNavigation((n) => n + 1);
    const owner = findMessageRow(state.all, room.id, target.ts);
    const serial = ++request.current;
    setBusy(true);
    setError("");
    try {
      await openHit(
        room,
        owner?.id ?? roomId(room.id),
        target,
        state.api,
        state.refresh,
        (id, ts) => {
          if (serial !== request.current) return;
          setCurrent(target.key);
          if (id !== state.selected) state.select(id, ts);
        },
      );
    } catch {
      if (serial === request.current) setError("Couldn’t open this result.");
    } finally {
      if (serial === request.current) setBusy(false);
    }
  }
  async function older() {
    retry.current = () => void older();
    const serial = ++request.current;
    setBusy(true);
    setError("");
    try {
      const scope = !room.direct && /^[\w-]+$/.test(room.name) ? " in:" + room.name : "";
      const result = await state.api("search", { query: query.trim() + scope, page });
      if (serial !== request.current) return;
      setRemote((previous) =>
        previous.concat(result.matches.filter((hit: Hit) => hit.channel === room.id)),
      );
      setPage(result.more ? page + 1 : 0);
    } catch {
      if (serial === request.current)
        setError("Slack search unavailable. Showing loaded messages.");
    } finally {
      if (serial === request.current) setBusy(false);
    }
  }
  const controls = (
    <>
      <Action label="Find in conversation" onClick={show} />
      {open && query.trim() && page > 0 && (
        <Action
          label={page === 1 ? "Search Slack" : "Load more results"}
          disabled={busy}
          onClick={() => void older()}
        />
      )}
    </>
  );
  return (
    <div className="sl-find-host" ref={setHost} data-thread-find-highlights={open ? "" : undefined}>
      <div className="sl-find-anchor">
        <ThreadFindBar
          open={open}
          query={query}
          matchCount={hits.length}
          activeIndex={Math.max(0, index)}
          status={busy ? "loading" : error ? "error" : null}
          onRetry={() => retry.current()}
          navigationId={navigation}
          settled={!busy}
          focusRequestId={focus}
          onQueryChange={change}
          stepRef={stepRef}
          onStep={step}
          onClose={close}
        />
      </div>
      {children(controls, hit?.ts, open)}
    </div>
  );
}
