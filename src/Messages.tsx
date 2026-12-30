import {
  Action,
  Editor,
  History,
  MessageAuthorHeading,
  TimelineRowTimestamp,
  type EditorHandle,
} from "./SlackNative";
import { useState, useRef, type ReactNode } from "react";
import data from "emoji-datasource/emoji.json";
import { richText, markdown, linkLabel, type Part } from "./format";
import "./messages.css";

export interface SlackMessage {
  user?: string;
  username?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  reply_count?: number;
  blocks?: Part[];
  reactions?: { name: string; count: number; users: string[] }[];
  attachments?: {
    title?: string;
    title_link?: string;
    from_url?: string;
    original_url?: string;
    text?: string;
    fallback?: string;
  }[];
  files?: { name?: string; permalink?: string }[];
}
interface Props {
  channel: { id: string; name: string; direct: boolean };
  messages: SlackMessage[];
  viewer: string;
  users: Record<string, string>;
  emoji: Record<string, string>;
  channels: { id: string; name: string }[];
  api: (
    method: string,
    params: object,
  ) => Promise<{ ok: boolean; error?: string; permalink?: string }>;
  refresh: () => void;
  vips: Set<string>;
  toggleVip: (id: string) => void;
  unread: (ts: string) => boolean;
  markUnread: (ts: string) => void;
  observe: (el: HTMLElement | null, ts: string) => void;
}
const unicode = (hex: string) =>
  String.fromCodePoint(...hex.split("-").map((s) => parseInt(s, 16)));
const standard = new Map<string, string>();
for (const item of data)
  for (const name of item.short_names) standard.set(name, unicode(item.unified));

function link(url: string | undefined, label?: string) {
  return url && /^https?:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label || linkLabel(url)}
    </a>
  ) : (
    label
  );
}

export default function Messages(p: Props) {
  const [draft, setDraft] = useState("");
  const [edit, setEdit] = useState<string>();
  const [thread, setThread] = useState<string>();
  const [time, setTime] = useState("");
  const [forward, setForward] = useState("");
  const [picker, setPicker] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<EditorHandle>(null);
  const [scheduling, setScheduling] = useState(false);
  const channel = p.channel.id;
  const root = p.messages[0];
  const target = thread ?? (p.channel.direct ? undefined : (root?.thread_ts ?? root?.ts));

  function emoji(name: string, tone?: number) {
    let key = name;
    const seen = new Set<string>();
    while (p.emoji[key]?.startsWith("alias:") && !seen.has(key)) {
      seen.add(key);
      key = p.emoji[key]!.slice(6);
    }
    const url = p.emoji[key];
    if (url?.startsWith("https://"))
      return <img className="sl-emoji" src={url} loading="lazy" alt={":" + name + ":"} />;
    const glyph = standard.get(key);
    if (glyph && tone && tone >= 2 && tone <= 6) {
      const [first, ...tail] = [...glyph];
      return first + String.fromCodePoint(0x1f3f9 + tone) + tail.join("");
    }
    return glyph ?? ":" + name + ":";
  }

  function part(b: Part, key: number): ReactNode {
    const body = b.elements?.map(part);
    switch (b.type) {
      case "rich_text":
      case "rich_text_section":
        return <div key={key}>{body}</div>;
      case "rich_text_quote":
        return <blockquote key={key}>{body}</blockquote>;
      case "rich_text_preformatted":
        return <pre key={key}>{body}</pre>;
      case "rich_text_list": {
        const List = b.style === "ordered" ? "ol" : "ul";
        return (
          <List
            key={key}
            start={(b.offset ?? 0) + 1}
            style={{ marginInlineStart: (b.indent ?? 0) * 16 }}
          >
            {b.elements?.map((e, i) => (
              <li key={i}>{part(e, i)}</li>
            ))}
          </List>
        );
      }
    }
    let value: ReactNode = b.text;
    if (b.user_id) value = <mark>@{p.users[b.user_id] ?? b.user_id}</mark>;
    if (b.channel_id)
      value = <mark>#{p.channels.find((c) => c.id === b.channel_id)?.name ?? b.channel_id}</mark>;
    if (b.range) value = <mark>@{b.range}</mark>;
    if (b.url) value = link(b.url, b.text);
    if (b.type === "emoji" && b.name) value = emoji(b.name, b.skin_tone);
    if (typeof b.style === "object") {
      if (b.style.bold) value = <strong>{value}</strong>;
      if (b.style.italic) value = <em>{value}</em>;
      if (b.style.strike) value = <s>{value}</s>;
      if (b.style.code) value = <code>{value}</code>;
    }
    return <span key={key}>{value}</span>;
  }

  function fallback(text: string) {
    return text.split(/(<[^>]+>|:[\w+-]+:|https?:\/\/[^\s<>]+)/g).map((s, key) => {
      if (s.startsWith("<")) {
        const [id = "", label] = s.slice(1, -1).split("|");
        if (id.startsWith("@")) return part({ type: "user", user_id: id.slice(1) }, key);
        if (id.startsWith("#")) return part({ type: "channel", channel_id: id.slice(1) }, key);
        if (id.startsWith("http")) return <span key={key}>{link(id, label)}</span>;
      }
      if (s.startsWith("http")) return <span key={key}>{link(s)}</span>;
      if (/^:[\w+-]+:$/.test(s)) return <span key={key}>{emoji(s.slice(1, -1))}</span>;
      return s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    });
  }

  async function call(method: string, params: object) {
    const result = await p.api(method, params);
    if (!result.ok) throw Error(result.error ?? "Slack request failed");
    return result;
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      setPicker("");
      setQuery("");
      p.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    setDraft("");
    setScheduling(false);
    setTime("");
    setEdit(undefined);
    setThread(undefined);
  }
  function send() {
    void run(async () => {
      const text = draft.trim();
      if (!edit && scheduling && !time) throw Error("Choose a delivery time");
      if (!text) throw Error("Enter a message");
      const body = { channel, text, blocks: richText(text) };
      if (edit) await call("chat.update", { ...body, ts: edit });
      else if (time)
        await call("chat.scheduleMessage", {
          ...body,
          thread_ts: target,
          post_at: Math.floor(Date.parse(time) / 1000),
        });
      else await call("chat.postMessage", { ...body, thread_ts: target });
      reset();
    });
  }
  function react(m: SlackMessage, name: string) {
    const mine = m.reactions?.find((r) => r.name === name)?.users.includes(p.viewer);
    void run(async () => {
      await call(mine ? "reactions.remove" : "reactions.add", { channel, timestamp: m.ts, name });
    });
  }
  function insert(value: string, after = "") {
    const el = input.current;
    if (!el) return;
    const { start: a, end: b } = el.readSelectionRange();
    const next = draft.slice(0, a) + value + draft.slice(a, b) + after + draft.slice(b);
    el.requestSelectionRange(next, { start: a + value.length, end: b + value.length });
    setDraft(next);
    setPicker("");
    setQuery("");
    requestAnimationFrame(() => el.focus());
  }
  function toggle(id: string) {
    setPicker(picker === id ? "" : id);
    setQuery("");
  }
  function menu(m?: SlackMessage) {
    const people = picker === "mention";
    const values = people
      ? Object.entries(p.users)
      : [...new Set([...Object.keys(p.emoji), ...standard.keys()])].map(
          (name) => [name, name] as const,
        );
    return (
      <div className="sl-menu">
        <input
          autoFocus
          placeholder={people ? "Find a person" : "Find emoji"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div>
          {values
            .filter(([, name]) => name.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 100)
            .map(([id, name]) => (
              <button
                key={id}
                title={name}
                onClick={() =>
                  people ? insert("<@" + id + "> ") : m ? react(m, id) : insert(":" + id + ":")
                }
              >
                {people ? name : emoji(name)}
              </button>
            ))}
        </div>
      </div>
    );
  }

  return (
    <div className="sl-messages">
      <History
        messages={p.messages}
        unread={p.unread}
        renderRow={(m) => {
          const author = (m.user && p.users[m.user]) || m.username || m.user || "Slack";
          const rich = m.blocks?.filter((b) => b.type === "rich_text");
          return (
            <article
              key={m.ts}
              ref={(el) => p.observe(el, m.ts)}
              data-own={m.user === p.viewer}
              data-unread={p.unread(m.ts)}
              className={m.thread_ts && m.thread_ts !== m.ts ? "sl-reply" : ""}
            >
              <header>
                <MessageAuthorHeading>{author}</MessageAuthorHeading>
                <strong>{author}</strong>
                {m.user && (
                  <Action
                    label="Toggle VIP"
                    aria-pressed={p.vips.has(m.user)}
                    onClick={() => p.toggleVip(m.user!)}
                  />
                )}
                <TimelineRowTimestamp
                  createdAt={new Date(Number(m.ts) * 1000).toISOString()}
                  timestampFormat="locale"
                  alwaysVisible
                />
                {p.unread(m.ts) && <b>Unread</b>}
              </header>
              <div className="sl-body">
                {rich?.length ? rich.map(part) : fallback(m.text ?? "")}
              </div>
              {m.files?.map((f, i) => (
                <div key={i}>{link(f.permalink, f.name)}</div>
              ))}
              {m.attachments?.map((a, i) => (
                <blockquote key={i}>
                  {link(a.title_link ?? a.from_url ?? a.original_url, a.title)}
                  <div>{fallback(a.text ?? a.fallback ?? "")}</div>
                </blockquote>
              ))}
              <div className="sl-actions">
                {m.reactions?.map((r) => (
                  <button
                    key={r.name}
                    aria-pressed={r.users.includes(p.viewer)}
                    onClick={() => react(m, r.name)}
                  >
                    {emoji(r.name)} {r.count}
                  </button>
                ))}
                <Action label="React" onClick={() => toggle(m.ts)} />
                <Action
                  label="Reply in thread"
                  disabled={!!edit}
                  onClick={() => {
                    setThread(m.thread_ts ?? m.ts);
                    input.current?.focus();
                  }}
                />
                <Action
                  label="Forward"
                  onClick={() => {
                    toggle("f" + m.ts);
                    setForward("");
                  }}
                />
                {m.user === p.viewer && (
                  <Action
                    label="Edit"
                    disabled={!!draft || busy}
                    onClick={() => {
                      setEdit(m.ts);
                      setDraft(rich?.length ? rich.map(markdown).join("\n") : (m.text ?? ""));
                      setTime("");
                      input.current?.focus();
                    }}
                  />
                )}
                <Action label="Mark unread" onClick={() => p.markUnread(m.ts)} />
              </div>
              {picker === m.ts && menu(m)}
              {picker === "f" + m.ts && (
                <div className="sl-actions">
                  <select
                    aria-label="Forward to"
                    value={forward}
                    onChange={(e) => setForward(e.target.value)}
                  >
                    <option value="">Choose destination</option>
                    {p.channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <Action
                    label="Send"
                    disabled={!forward || busy}
                    onClick={() =>
                      void run(async () => {
                        const { permalink } = await call("chat.getPermalink", {
                          channel,
                          message_ts: m.ts,
                        });
                        if (!permalink) throw Error("Missing Slack permalink");
                        await call("chat.postMessage", { channel: forward, text: permalink });
                      })
                    }
                  />
                </div>
              )}
            </article>
          );
        }}
      />
      <div className="sl-compose" data-chat-composer-form="true">
        {error && <div role="alert">{error}</div>}
        {(edit || thread) && (
          <div>
            {edit
              ? "Editing message"
              : "Replying to " +
                (p.messages.find((m) => m.ts === thread)?.text ?? "thread").slice(0, 80)}{" "}
            <Action label="Cancel" onClick={() => (edit ? reset() : setThread(undefined))} />
          </div>
        )}
        {(picker === "emoji" || picker === "mention") && menu()}
        <div className="sl-actions">
          <Action label="Bold" onClick={() => insert("**", "**")} />
          <Action label="Italic" onClick={() => insert("_", "_")} />
          <Action label="Strike" onClick={() => insert("~~", "~~")} />
          <Action label="Code" onClick={() => insert("`", "`")} />
          <Action label="Link" onClick={() => insert("[", "](https://)")} />
          <Action label="Mention" onClick={() => toggle("mention")} />
          <Action label="Emoji" onClick={() => toggle("emoji")} />
        </div>
        <Editor
          editorRef={input}
          disabled={busy}
          value={draft}
          change={setDraft}
          send={send}
          placeholder={target ? "Reply in thread" : "Message " + p.channel.name}
        />
        <div className="sl-actions">
          {!edit && (
            <Action
              label="Schedule"
              aria-pressed={scheduling}
              onClick={() => {
                setScheduling(!scheduling);
                setTime("");
              }}
            />
          )}
          {!edit && scheduling && (
            <input
              aria-label="Schedule message"
              type="datetime-local"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          )}
          <span style={{ marginLeft: "auto" }}>
            <Action
              label={edit ? "Save" : time ? "Schedule" : "Send"}
              disabled={!draft.trim() || busy || (!edit && scheduling && !time)}
              onClick={send}
            />
          </span>
        </div>
      </div>
    </div>
  );
}
