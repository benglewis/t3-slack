import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Messages, { type SlackMessage } from "./Messages";
import { useReads } from "./reads";
import { filters, inPane, type Pane, type Preferences } from "./inbox";
import "./sidebar.css";

type Channel = {
  id: string;
  name: string;
  direct: boolean;
  last_read: string;
  complete: boolean;
  messages: SlackMessage[];
};
type Snapshot = {
  team: string;
  viewer: string;
  channels: Channel[];
  users: Record<string, string>;
  emoji: Record<string, string>;
  loading?: boolean;
  errors?: string[];
};
const defaults: Preferences = {
  regular: { visible: true, filter: "all" },
  settled: { visible: true, filter: "all" },
};
function rows(data: Snapshot) {
  return data.channels
    .flatMap((channel) => {
      const groups = new Map<string, SlackMessage[]>();
      for (const msg of channel.messages) {
        const key = channel.direct ? channel.id : msg.thread_ts || msg.ts;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(msg);
      }
      return Array.from(groups, ([key, messages]) => {
        messages.sort((a, b) => a.ts.localeCompare(b.ts));
        const last = messages[messages.length - 1];
        const title = channel.direct ? channel.name : "#" + channel.name;
        const preview =
          (channel.direct ? last : messages[0]).text?.replace(
            /<@(\w+)>/g,
            (_, id) => "@" + (data.users[id] || id),
          ) || "Attachment";
        return { id: channel.id + ":" + key, channel, messages, title, preview, latest: last.ts };
      });
    })
    .sort((a, b) => b.latest.localeCompare(a.latest));
}

function useInbox() {
  const [token, setToken] = useState("");
  const [snapshot, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [selected, select] = useState("");
  const [version, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  const api = useCallback(
    async (method: string, params: object) => {
      const res = await fetch("http://127.0.0.1:47477/api", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ method, params }),
        signal: AbortSignal.timeout(30000),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw Error(result.error || "Slack connection failed");
      return result;
    },
    [token],
  );
  useEffect(() => {
    if (!token) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    let since: number | undefined;
    async function poll() {
      try {
        const next = await api("snapshot", {since});
        if (active) {
          since = next.revision;
          setData((previous) => {
            if (!previous || !next.delta) return next;
            const changes = new Map<string, Channel>(next.channels.map((c: Channel) => [c.id, c]));
            const channels = changes.size
              ? previous.channels.map(c => changes.get(c.id) ?? c)
              : previous.channels;
            if (channels === previous.channels && previous.loading === next.loading &&
              JSON.stringify(previous.errors) === JSON.stringify(next.errors)) return previous;
            return {...previous, channels, loading: next.loading, errors: next.errors};
          });
          setError("");
        }
      } catch (e) {
        if (active) setError(String(e));
      }
      if (active) timer = setTimeout(poll, 12000);
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, version, token]);
  const reads = useReads(snapshot, api);
  const all = useMemo(() => (snapshot ? rows(snapshot) : []), [snapshot]);
  const key = "slack.sidebar:" + snapshot?.team + ":" + snapshot?.viewer;
  const [saved, save] = useState<Record<string, { prefs: Preferences; ids: string[] }>>({});
  const { prefs, ids } = useMemo(
    () =>
      saved[key] ?? JSON.parse(localStorage.getItem(key) || "null") ?? { prefs: defaults, ids: [] },
    [saved, key],
  ) as { prefs: Preferences; ids: string[] };
  function persist(prefs: Preferences, ids: string[]) {
    localStorage.setItem(key, JSON.stringify({ prefs, ids }));
    save({ ...saved, [key]: { prefs, ids } });
  }
  const vips = new Set(ids);
  function toggleVip(id: string) {
    persist(prefs, vips.has(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }
  function connect(value: string) {
    select("");
    setData(null);
    setError("");
    setToken(value);
    refresh();
  }
  return {
    connect,
    token,
    snapshot,
    error: error || reads.syncError || snapshot?.errors?.[0],
    reads,
    all,
    prefs,
    vips,
    toggleVip,
    update: (p: Preferences) => persist(p, ids),
    selected,
    select,
    api,
    refresh,
  };
}
const Context = createContext<ReturnType<typeof useInbox> | null>(null);
export function SlackProvider({ children }: { children: ReactNode }) {
  const state = useInbox();
  const { selected, select, snapshot, all, reads } = state;
  const row = all.find((r) => r.id === selected);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (row && !dialog.current?.open) dialog.current?.showModal();
  }, [row]);
  return (
    <Context.Provider value={state}>
      {children}
      {row &&
        snapshot &&
        createPortal(
          <dialog className="slack-dialog" ref={dialog} onClose={() => select("")}>
            <header>
              <strong>{row.title}</strong>
              <button onClick={() => select("")}>Close ×</button>
            </header>
            <Messages
              key={row.id}
              channel={row.channel}
              messages={row.messages}
              viewer={snapshot.viewer}
              users={snapshot.users}
              emoji={snapshot.emoji}
              channels={snapshot.channels}
              api={state.api}
              refresh={state.refresh}
              vips={state.vips}
              toggleVip={state.toggleVip}
              unread={(ts) => reads.unread(row.channel.id, ts)}
              markUnread={(ts) => reads.markUnread(row.channel.id, ts)}
              observe={(el, ts) => reads.observe(row.channel.id, el, ts)}
            />
          </dialog>,
          document.body,
        )}
    </Context.Provider>
  );
}
export function SlackPane({ pane }: { pane: Pane }) {
  const { connect, token, snapshot, error, reads, all, prefs, vips, update, select } =
    useContext(Context)!;
  const [limit, more] = useState(12);
  const regular = pane === "regular";
  if (!snapshot)
    return regular ? (
      <div className="slack-pane">
        {token && !error ? (
          "Connecting to Slack…"
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              connect(String(new FormData(e.currentTarget).get("code")).trim());
            }}
          >
            <input
              type="password"
              name="code"
              placeholder="Slack pairing code"
              aria-label="Slack pairing code"
              required
            />
            <button>Connect</button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    ) : null;
  const setting = prefs[pane];
  const items = all.filter((row) =>
    inPane(
      {
        direct: row.channel.direct,
        messages: row.messages.map((m) => ({
          author: m.user || "",
          mentions: Array.from((m.text || "").matchAll(/<@(\w+)(?:\|[^>]*)?>/g), (x) => x[1]),
          unread: reads.unread(row.channel.id, m.ts),
        })),
      },
      pane,
      prefs,
      snapshot.viewer,
      vips,
    ),
  );
  return (
    <section className="slack-pane" aria-label={regular ? "Unread Slack" : "Settled Slack"}>
      <div className="slack-controls">
        <button
          aria-pressed={setting.visible}
          onClick={() => update({ ...prefs, [pane]: { ...setting, visible: !setting.visible } })}
        >
          Slack {setting.visible ? items.length : "off"}
        </button>
        <select
          aria-label={regular ? "Filter unread Slack" : "Filter settled Slack"}
          value={setting.filter}
          onChange={(e) => update({ ...prefs, [pane]: { visible: true, filter: e.target.value } })}
        >
          {Object.entries(filters).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {regular && (
          <button
            title="Disconnect Slack"
            aria-label="Disconnect Slack"
            onClick={() => connect("")}
          >
            ×
          </button>
        )}
      </div>
      {regular && error && <p role="alert">{error}</p>}
      {regular && snapshot.loading && <p>Syncing Slack…</p>}
      {items.slice(0, limit).map((row) => (
        <button className="slack-row" key={row.id} onClick={() => select(row.id)}>
          <span>
            {regular && <i />}
            {row.title}
          </span>
          <small>{row.preview}</small>
          {!row.channel.direct && row.messages.length > 1 && (
            <small>
              ↳ {row.messages.length - 1} {row.messages.length === 2 ? "reply" : "replies"}
            </small>
          )}
        </button>
      ))}
      {items.length > limit && (
        <button onClick={() => more(limit + 24)}>Show more Slack conversations</button>
      )}
    </section>
  );
}
