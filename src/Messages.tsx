import { ImagePreview, AttachmentImage } from "./ImagePreview";
import { markerAction } from "./readState";
import { Author, type Profile } from "./Author";
import { Avatar, mentionAvatar } from "./Avatar";
import { Forward } from "./Forward";
import type { Destination } from "./inbox";
import {
  decodeSlackText,
  displayNames,
  editMentions,
  encodeMentions,
  matchingUsers,
  isMembershipNotice,
  membershipText,
  mentionAt,
  emojiAt,
  matchingEmoji,
  pastedMentions,
} from "./mentions";
import { useMemo, useEffect } from "react";
import {
  LinearPreview,
  Picker,
  Action,
  Editor,
  History,
  MessageAuthorHeading,
  SlackTimestamp,
  type EditorHandle,
} from "./SlackNative";
import { useState, useRef, type ReactNode } from "react";
import data from "emoji-datasource/emoji.json";
import {
  forwardMessage,
  selectedSlackText,
  sessionPrompt,
  formatParagraphs,
  paragraphStyles,
  slackTarget,
  richText,
  markdown,
  linkLabel,
  ticketPreview,
  type PreviewSource,
  messageLines,
  messageButtons,
  composerShortcodes,
  agentTasks,
  type Part,
} from "./format";
import "./messages.css";

import type { DraftStore, Outgoing } from "./Sidebar";
export interface SlackMessage {
  edited?: { ts: string };
  subtype?: string;
  inviter?: string;
  client_msg_id?: string;
  user?: string;
  username?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  reply_count?: number;
  latest_reply?: string;
  blocks?: Part[];
  reactions?: { name: string; count: number; users?: string[] }[];
  attachments?: (PreviewSource & {
    blocks?: Part[];
    actions?: unknown[];
    author_name?: string;
    author_id?: string;
  })[];
  files?: { id?: string; mimetype?: string; name?: string; permalink?: string }[];
}
import { recentEmoji, withReaction } from "./inbox";
interface Props {
  header: (
    author: (id: string, name: string, size: number, open?: () => void) => ReactNode,
  ) => ReactNode;
  timestampLinks: boolean;
  externalThreads: boolean;
  forwardToSession: (prompt: string) => void;
  openDirect: (user: string) => Promise<void>;
  openThread: (ref: NonNullable<ReturnType<typeof slackTarget>>) => Promise<void>;
  drafts: DraftStore;
  saved?: Record<string, string>;
  draftError: boolean;
  pending: Outgoing[];
  post: (item: Outgoing) => Promise<void>;
  dismiss: (id: string) => void;
  profiles?: Record<string, Profile>;
  avatars?: Record<string, string>;
  team: string;
  threadRoot?: string;
  match?: string;
  channel: { id: string; name: string; direct: boolean; user?: string };
  messages: SlackMessage[];
  replies?: Map<string, number>;
  viewer: string;
  users: Record<string, string>;
  emoji: Record<string, string>;
  channels: (Destination & { messages: SlackMessage[] })[];
  api: (
    method: string,
    params: object,
  ) => Promise<{
    ok: boolean;
    error?: string;
    permalink?: string;
    previewId?: string;
    presence?: string;
    image?: Blob;
  }>;
  refresh: () => void;
  vips: Set<string>;
  toggleVip: (id: string) => void;
  unread: (ts: string) => boolean;
  reminder: (message: SlackMessage) => ReactNode;
  mark: (ts: string, value: "seen" | "unread") => void;
}
export function emojiValue(workspace: Record<string, string>, name: string, tone?: number) {
  const [base, modifier] = name.split("::skin-tone-");
  if (modifier) tone = Number(modifier);
  let key = base;
  const seen = new Set<string>();
  while (workspace[key]?.startsWith("alias:") && !seen.has(key)) {
    seen.add(key);
    key = workspace[key]!.slice(6);
  }
  const url = workspace[key];
  if (url?.startsWith("https://")) return { url };
  const glyph = standard.get(key);
  if (glyph && tone && tone >= 2 && tone <= 6) {
    const [first, ...tail] = [...glyph];
    return first + String.fromCodePoint(0x1f3f9 + tone) + tail.join("");
  }
  return glyph;
}

const unicode = (hex: string) =>
  String.fromCodePoint(...hex.split("-").map((s) => parseInt(s, 16)));
const standard = new Map<string, string>();
for (const item of data)
  for (const name of item.short_names) standard.set(name, unicode(item.unified));

function link(url: string | undefined, label?: string) {
  return url && /^https?:\/\//i.test(url) ? (
    <a dir="auto" href={url} target="_blank" rel="noopener noreferrer">
      {label || linkLabel(url)}
    </a>
  ) : (
    label
  );
}

function Picture({
  file,
  channel,
  ts,
  api,
}: {
  file: NonNullable<SlackMessage["files"]>[number];
  channel: string;
  ts: string;
  api: Props["api"];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState("");
  const [failed, fail] = useState(false);
  const id = file.id;
  useEffect(() => {
    let active = true;
    let url = "";
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void api("image", { channel, ts, file: id })
        .then(({ image }) => {
          if (!active) return;
          if (!image) throw Error("missing_image");
          url = URL.createObjectURL(image);
          setSrc(url);
        })
        .catch(() => {
          if (active) fail(true);
        });
    });
    if (ref.current) observer.observe(ref.current);
    return () => {
      active = false;
      observer.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, channel, ts, id]);
  return (
    <div ref={ref} className="sl-picture">
      {failed ? (
        link(file.permalink, file.name || "Open image in Slack")
      ) : src ? (
        <ImagePreview src={src} name={file.name || "Slack image"} onError={() => fail(true)} />
      ) : (
        "Loading image…"
      )}
    </div>
  );
}

function Attachment({ file, remove }: { file: File; remove?: () => void }) {
  return (
    <span className="sl-file">
      {/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) && <AttachmentImage file={file} />}
      <span title={file.name}>{file.name}</span>
      {remove && <Action label="Remove attachment" onClick={remove} />}
    </span>
  );
}

export default function Messages(p: Props) {
  const lookup = useMemo(() => {
    const entries = new Map<string, { until: number; value: Promise<string | undefined> }>();
    const api = p.api;
    return (user: string) => {
      const previous = entries.get(user);
      if (previous && previous.until > Date.now()) return previous.value;
      const value = api("presence", { user }).then((r) => r.presence);
      entries.set(user, { value, until: Date.now() + 55000 });
      return value;
    };
  }, [p.api]);
  const keyFor = (root?: string) => p.channel.id + ":" + (root ?? p.threadRoot ?? "");
  function restore(root?: string) {
    const key = keyFor(root);
    const bindings: Parameters<typeof encodeMentions>[1] = [];
    const saved = p.drafts.read(key, p.saved?.[key] ?? "");
    const sending = p.pending.some(
      (item) => item.thread_ts === (root ?? p.threadRoot) && item.text === saved.trim(),
    );
    const text = displayNames(sending ? "" : saved, p.users, bindings);
    return { text, bindings };
  }
  const [initial] = useState(() => restore());
  const [draft, write] = useState(initial.text);
  const bound = useRef(initial.bindings);
  const [saveFailed, failSave] = useState(false);
  const queued = useRef<(() => void) | null>(null);
  function persist(text: string) {
    const key = keyFor(thread);
    void p.drafts.save(key, text).then(
      () => failSave(false),
      () => failSave(true),
    );
  }
  useEffect(() => {
    const flush = () => queued.current?.();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  function switchReply(root?: string) {
    setScheduling(false);
    setTime("");
    queued.current?.();
    const next = restore(root);
    bound.current = next.bindings;
    write(next.text);
    complete(null);
    setThread(root);
  }
  const timer = useRef<number>(undefined);
  function setDraft(next: string, caret?: number) {
    bound.current = editMentions(draft, next, bound.current, caret);
    write(next);
    if (edit) return;
    clearTimeout(timer.current);
    const flush = () => {
      clearTimeout(timer.current);
      queued.current = null;
      persist(encodeMentions(next, bound.current));
    };
    queued.current = flush;
    timer.current = window.setTimeout(flush, 250);
  }
  function beginEdit(text: string) {
    bound.current = [];
    write(displayNames(text, p.users, bound.current));
  }
  const [edit, setEdit] = useState<string>();
  const [thread, setThread] = useState<string>();
  const [time, setTime] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const {
    input,
    complete,
    options,
    picker,
    setPicker,
    setQuery,
    remember,
    quickReactions,
    emoji,
    popup,
    composer,
  } = useSlackComposer(p, draft, bound, setDraft, busy, setError, react);
  const [scheduling, setScheduling] = useState(false);
  const channel = p.channel.id;
  const target = thread ?? p.threadRoot;
  const pickerRef = useRef<HTMLInputElement>(null);
  const [byTarget, setFiles] = useState<Record<string, File[]>>({});
  const uploads = byTarget[target ?? ""] ?? [];
  function replaceFiles(files: File[]) {
    setFiles((previous) => ({ ...previous, [target ?? ""]: files }));
  }
  function attach(files: FileList) {
    if (edit || scheduling || busy) {
      setError("Attach files to an immediate message or reply.");
      return;
    }
    const next = [...uploads, ...Array.from(files)];
    if (next.length > 10 || next.some((f) => !f.size || f.size > 25 * 1024 * 1024)) {
      setError("Choose up to 10 nonempty files, each 25 MiB or smaller.");
      return;
    }
    setError("");
    replaceFiles(next);
    input.current?.focus();
  }
  const [failedLink, setFailedLink] = useState("");
  function messageLink(url: string, label?: string) {
    const ref = slackTarget(url);
    if (!ref) return link(url, label);
    const room = p.channels.find((c) => c.id === ref.channel);

    const location = room ? (room.direct ? room.name : "#" + room.name) : "Slack";
    const text = label && label !== url ? label : "View message in " + location;
    return (
      <a
        dir="auto"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          setFailedLink("");
          if (p.externalThreads) {
            void call("openMessage", { channel: ref.channel, ts: ref.ts }).catch(() =>
              window.open(url, "_blank", "noopener,noreferrer"),
            );
          } else void p.openThread(ref).catch(() => setFailedLink(url));
        }}
      >
        {text}
      </a>
    );
  }
  async function openSlack(room: string, ts: string) {
    try {
      await call("openMessage", { channel: room, ts });
    } catch {
      try {
        const { permalink } = await call("chat.getPermalink", { channel: room, message_ts: ts });
        if (!permalink || !/^https:\/\/([a-z0-9-]+\.)*slack\.com\//i.test(permalink)) throw Error();
        window.open(permalink, "_blank", "noopener,noreferrer");
      } catch {
        setError("Couldn’t open this message in Slack.");
      }
    }
  }
  function buttons(source: { blocks?: Part[]; actions?: unknown[] }, ts: string) {
    const items = messageButtons(source);
    const author = items.length ? p.messages.find((m) => m.ts === ts)?.user : undefined;
    const agent =
      author &&
      p.profiles?.[author]?.bot &&
      /^(linear|claude)(?: ai| for slack)?$/i.test(p.users[author]);
    const tasks = agentTasks(source.blocks);
    if (!items.length && !tasks.length) return null;
    return (
      <>
        {!!tasks.length && (
          <div role="status" className="grid gap-1 py-1">
            {tasks.map((task, i) => (
              <div key={i} dir="auto">
                <strong>{task.title}</strong> · <span className="capitalize">{task.status}</span>
                {task.details && <div>{fallback(task.details)}</div>}
              </div>
            ))}
          </div>
        )}
        <div className="sl-block-actions">
          {items.map(({ label, url, style }, i) =>
            url ? (
              <a key={i} data-style={style} href={url} target="_blank" rel="noopener noreferrer">
                {label}
              </a>
            ) : agent && /^(cancel|stop generating|stop response|cancel task)$/i.test(label) ? (
              <button
                type="button"
                key={i}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    try {
                      await call("cancelAgent", { channel, ts });
                    } catch {
                      throw Error(
                        "Couldn’t confirm cancellation. Open the message in Slack to check.",
                      );
                    }
                  })
                }
              >
                {label}
              </button>
            ) : (
              <button type="button" key={i} onClick={() => void openSlack(channel, ts)}>
                {label} · Open in Slack
              </button>
            ),
          )}
        </div>
      </>
    );
  }
  function timestamp(room: string, ts: string) {
    const stamp = <SlackTimestamp createdAt={new Date(Number(ts) * 1000).toISOString()} />;
    if (!p.timestampLinks) return stamp;
    return (
      <button
        type="button"
        className="cursor-pointer hover:underline"
        aria-label="Open message in Slack"
        title="Open message in Slack"
        onClick={() => void openSlack(room, ts)}
      >
        {stamp}
      </button>
    );
  }
  function previews(m: SlackMessage) {
    const urls = new Set<string>(
      m.text?.match(/https:\/\/(?:[\w-]+\.slack\.com\/archives|linear\.app)\/[^\s<>|]+/gi) ?? [],
    );
    function collect(b: Part) {
      if (b.url) urls.add(b.url);
      b.elements?.forEach(collect);
    }
    m.blocks?.forEach(collect);
    const cards = new Map<string, ReactNode>();
    const attached = new Set(m.attachments?.map((a) => ticketPreview(a)?.url));
    for (const url of urls) {
      if (
        url.startsWith("https://linear.app/") &&
        !attached.has(url) &&
        !m.blocks?.some((b) => b.type === "section" || b.type === "header")
      ) {
        const card = ticketPreview({ original_url: url });
        if (card)
          cards.set(
            url,
            <LinearPreview key={url} url={url}>
              {(issue) => (issue ? <blockquote>{ticketBody(card, issue)}</blockquote> : null)}
            </LinearPreview>,
          );
      }
      const ref = slackTarget(url);
      if (!ref) continue;
      const room = p.channels.find((c) => c.id === ref.channel);
      const source = room?.messages.find((x) => x.ts === ref.ts);
      if (!room || !source || source === m) continue;
      const id = ref.channel + ":" + ref.ts;
      const author = p.users[source.user ?? ""] || source.username || "Slack";
      cards.set(
        id,
        <blockquote className="sl-forward-card" key={id}>
          <Avatar name={author} url={p.avatars?.[source.user ?? ""]} /> <strong>{author}</strong> ·{" "}
          {messageLink(url, (room.direct ? "" : "#") + room.name)}
          <div>{fallback(source.text || source.files?.[0]?.name || "Attachment")}</div>
          {timestamp(room.id, source.ts)}
        </blockquote>,
      );
    }
    return cards;
  }
  function renderLines(section: Part) {
    return messageLines(section.elements ?? []).map((line, i) => (
      <div key={i} dir={i ? "auto" : undefined}>
        {line.length ? line.map(part) : <br />}
      </div>
    ));
  }
  function part(b: Part, key: number): ReactNode {
    switch (b.type) {
      case "rich_text":
        return <div key={key}>{b.elements?.map(part)}</div>;
      case "rich_text_section":
      case "rich_text_quote": {
        const lines = renderLines(b);
        return b.type === "rich_text_quote" ? (
          <blockquote key={key} dir="auto">
            {lines}
          </blockquote>
        ) : (
          <div key={key} dir="auto">
            {lines}
          </div>
        );
      }
      case "rich_text_preformatted":
        return (
          <pre dir="ltr" key={key}>
            {b.elements?.map((e) => e.text).join("")}
          </pre>
        );
      case "rich_text_list": {
        const List = b.style === "ordered" ? "ol" : "ul";
        return (
          <List
            key={key}
            start={(b.offset ?? 0) + 1}
            style={{ marginInlineStart: (b.indent ?? 0) * 16 }}
          >
            {b.elements?.map((e, i) => (
              <li dir="auto" key={i}>
                {e.type === "rich_text_section" ? renderLines(e) : part(e, i)}
              </li>
            ))}
          </List>
        );
      }
    }
    let value: ReactNode = b.text;
    if (b.type === "text" && b.text && !(typeof b.style === "object" && b.style.code)) {
      value = b.text
        .split(/(<@\w+(?:\|[^>]+)?>|:[\w+-]+:(?::skin-tone-[2-6]:)?)/g)
        .map((piece, i) => {
          if (!(i % 2)) return piece;
          if (piece.startsWith("<@")) return <span key={i}>{fallbackLine(piece)}</span>;
          return <span key={i}>{emoji(piece.slice(1, -1))}</span>;
        });
    }
    if (b.user_id)
      value = renderAuthor(
        b.user_id,
        p.users[b.user_id] ?? b.text ?? "Unknown user",
        38,
        undefined,
        true,
      );
    if (b.channel_id)
      value = (
        <mark dir="auto">
          #{p.channels.find((c) => c.id === b.channel_id)?.name ?? b.channel_id}
        </mark>
      );
    if (b.range) value = <mark dir="auto">@{b.range}</mark>;
    if (b.url) value = messageLink(b.url, b.text);
    if (b.type === "emoji" && b.name) value = emoji(b.name, b.skin_tone);
    if (typeof b.style === "object") {
      if (b.style.bold) value = <strong>{value}</strong>;
      if (b.style.italic) value = <em>{value}</em>;
      if (b.style.strike) value = <s>{value}</s>;
      if (b.style.code) value = <code dir="ltr">{value}</code>;
    }
    return <span key={key}>{value}</span>;
  }

  type Ticket = NonNullable<ReturnType<typeof ticketPreview>>;
  function ticketCard(card: Ticket) {
    return card.url.startsWith("https://linear.app/") ? (
      <LinearPreview url={card.url}>{(issue) => ticketBody(card, issue)}</LinearPreview>
    ) : (
      ticketBody(card, null)
    );
  }
  function ticketBody(
    card: Ticket,
    issue: { heading: string; status: string; assignee: string } | null,
  ) {
    const fields = issue
      ? [
          ["Status", issue.status],
          ["Assignee", issue.assignee],
          ...card.fields.filter(([label]) => !/^(state|status|assignees?)$/i.test(label)),
        ]
      : card.fields;
    return (
      <div className="sl-ticket">
        <strong dir="auto">
          {messageLink(card.url, issue?.heading ?? decodeSlackText(card.heading))}
        </strong>
        {card.lines.map((line) => (
          <div key={line}>{fallback(line)}</div>
        ))}
        {!!fields.length && (
          <dl>
            {fields.map(([name, value]) => (
              <div key={name}>
                <dt>{decodeSlackText(name)}</dt>
                <dd>{fallback(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    );
  }

  function fallback(text: string) {
    return text.split("\n").map((line, i) => (
      <div key={i} dir="auto">
        {line ? fallbackLine(line) : <br />}
      </div>
    ));
  }
  function fallbackLine(text: string) {
    return text.split(/(<[^>]+>|:[\w+-]+:|https?:\/\/[^\s<>]+)/g).map((s, key) => {
      if (s.startsWith("<")) {
        const [id = "", label] = s.slice(1, -1).split("|");
        if (id.startsWith("@"))
          return part({ type: "user", user_id: id.slice(1), text: label }, key);
        if (id.startsWith("#")) return part({ type: "channel", channel_id: id.slice(1) }, key);
        if (id.startsWith("http")) return <span key={key}>{messageLink(id, label)}</span>;
      }
      if (s.startsWith("http")) return <span key={key}>{messageLink(s)}</span>;
      if (/^:[\w+-]+:$/.test(s)) return <span key={key}>{emoji(s.slice(1, -1))}</span>;
      return decodeSlackText(s);
    });
  }

  async function call(method: string, params: object) {
    const result = await p.api(method, params);
    if (!result.ok) throw Error(result.error ?? "Slack request failed");
    return result;
  }
  async function run(fn: () => Promise<void>, refresh = true) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      setPicker("");
      setQuery("");
      if (refresh) p.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    complete(null);
    bound.current = [];
    write("");
    setScheduling(false);
    setTime("");
    setEdit(undefined);
    if (thread && !p.threadRoot) switchReply();
    else setThread(undefined);
  }
  function send() {
    void run(async () => {
      const text = encodeMentions(draft, bound.current).trim();
      if (!edit && scheduling && !time) throw Error("Choose a delivery time");
      if (!text && !uploads.length) throw Error("Enter a message");
      const body = { channel, text, blocks: richText(text) };
      if (!edit) {
        if (queued.current) queued.current();
        else persist(encodeMentions(draft, bound.current));
      }
      if (edit) await call("chat.update", { ...body, ts: edit });
      else if (time)
        await call("chat.scheduleMessage", {
          ...body,
          thread_ts: target,
          post_at: Math.floor(Date.parse(time) / 1000),
        });
      else {
        void p.post({
          ...body,
          uploads: uploads.length ? uploads : undefined,
          thread_ts: target,
          client_msg_id: crypto.randomUUID(),
        });
        if (uploads.length) replaceFiles([]);
      }
      if (!edit && time) persist("");
      reset();
    }, !!edit || !!time);
  }
  type Change = { ts: string; name: string; add: boolean; confirmed: boolean };
  const [changes, setChanges] = useState<Change[]>([]);
  const inFlight = useRef(new Set<string>());
  const timelineMessages = useMemo(() => {
    if (!changes.length) return p.messages;
    const rows = new Map(p.messages.map((m) => [m.ts, m]));
    for (const { ts, name, add } of changes) {
      const m = rows.get(ts);
      if (m) rows.set(ts, { ...m, reactions: withReaction(m.reactions, p.viewer, name, add) });
    }
    return [...rows.values()];
  }, [p.messages, p.viewer, changes]);
  useEffect(() => {
    if (!changes.some((c) => c.confirmed)) return;
    const remaining = changes.filter((c) => {
      if (!c.confirmed) return true;
      const m = p.messages.find((m) => m.ts === c.ts);
      return (
        m && !!m.reactions?.find((r) => r.name === c.name)?.users?.includes(p.viewer) !== c.add
      );
    });
    if (remaining.length !== changes.length) {
      setChanges(remaining);
      return;
    }
  }, [p.messages, p.viewer, changes]);
  useEffect(() => {
    if (!changes.some((c) => c.confirmed)) return;
    const timeout = window.setTimeout(
      () => setChanges((old) => old.filter((c) => !c.confirmed)),
      30000,
    );
    return () => window.clearTimeout(timeout);
  }, [changes]);
  async function react(m: SlackMessage, name: string) {
    const key = m.ts + ":" + name;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    const add = !m.reactions?.find((r) => r.name === name)?.users?.includes(p.viewer);
    const change = { ts: m.ts, name, add, confirmed: false };
    const other = (c: Change) => c.ts !== m.ts || c.name !== name;
    const previous = changes.find((c) => !other(c));
    setChanges((old) => [...old.filter(other), change]);
    setPicker("");
    setQuery("");
    setError("");
    try {
      await call(add ? "reactions.add" : "reactions.remove", { channel, timestamp: m.ts, name });
      if (add) remember(name, true);
      setChanges((old) => old.map((c) => (c === change ? { ...c, confirmed: true } : c)));
    } catch (error) {
      setChanges((old) => (previous ? [...old.filter(other), previous] : old.filter(other)));
      setError(error instanceof Error ? error.message : "Couldn’t update reaction");
    } finally {
      inFlight.current.delete(key);
      p.refresh();
    }
  }
  const [approval, setApproval] = useState<{
    id: string;
    destination: string;
    source: string;
    status?: string;
  }>();
  async function sharePreview() {
    if (!approval) return;
    setApproval({ ...approval, status: "Checking Slack…" });
    try {
      await call("showPreview", { id: approval.id });
      setApproval((current) =>
        current?.id === approval.id
          ? { ...approval, status: "Clicked Show preview in Slack." }
          : current,
      );
    } catch (err) {
      const status =
        err instanceof Error && err.message === "browser_login_required"
          ? "Sign in with browser-login first."
          : err instanceof Error && err.message === "browser_busy"
            ? "Browser busy. Try again shortly."
            : "Couldn’t confirm the preview. Check the forwarded message in Slack.";
      setApproval((current) => (current?.id === approval.id ? { ...approval, status } : current));
    }
  }
  const forwardSelection = useRef({ ts: "", text: "" });
  async function permalinkFor(ts: string) {
    return (await call("chat.getPermalink", { channel, message_ts: ts })).permalink;
  }
  const dmDialog = useRef<HTMLDialogElement>(null);
  const [recipient, setRecipient] = useState<{ id: string; name: string }>();
  const [dmError, setDmError] = useState("");
  const [opening, setOpening] = useState(false);
  async function switchToDM() {
    if (!recipient || opening) return;
    setOpening(true);
    try {
      await p.openDirect(recipient.id);
      dmDialog.current?.close();
    } catch (e) {
      setDmError(
        e instanceof Error && e.message === "missing_scope"
          ? "Add im:write to the Slack app’s user scopes and reinstall it."
          : "Couldn’t open this DM. Try again or check Slack.",
      );
    } finally {
      setOpening(false);
    }
  }
  function renderAuthor(
    id: string | undefined,
    name: string,
    size = 38,
    open?: () => void,
    mention = false,
  ) {
    return (
      <Author
        open={
          open ??
          (!p.channel.user && id && id !== p.viewer && /^[UW][A-Z0-9]+$/.test(id)
            ? () => {
                setRecipient({ id, name });
                setDmError("");
                dmDialog.current?.showModal();
              }
            : undefined)
        }
        mention={mention}
        size={size}
        key={id ?? name}
        id={id}
        name={name}
        url={p.avatars?.[id ?? ""]}
        profile={p.profiles?.[id ?? ""]}
        lookup={lookup}
        vip={!!id && p.vips.has(id)}
        toggle={() => id && p.toggleVip(id)}
        emoji={emoji}
      />
    );
  }
  const timeline = useRef<HTMLDivElement>(null);
  const list = useRef<{
    scrollToIndex(options: { index: number; animated: boolean; viewPosition: number }): void;
  } | null>(null);
  const lastJump = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!p.match) {
      lastJump.current = undefined;
      return;
    }
    if (lastJump.current === p.match) return;
    const index = p.messages.findIndex((m) => m.ts === p.match);
    if (index < 0) return;
    lastJump.current = p.match;
    const frame = requestAnimationFrame(() =>
      list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 }),
    );
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [p.match, p.messages]);
  const mouseMoved = useRef(true);
  const pendingFocus = useRef("");
  const [confirmation, confirmDelete] = useState<{ message: SlackMessage; keyboard: boolean }>();
  const deleting = confirmation?.message;
  const deleteButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!confirmation || !deleteButton.current) return;
    deleteButton.current.autofocus = confirmation.keyboard;
    dialog.current?.showModal();
  }, [confirmation]);
  function startEdit(m: SlackMessage) {
    if (draft || uploads.length || busy || edit) return;
    const rich = m.blocks?.filter((b) => b.type === "rich_text");
    setEdit(m.ts);
    beginEdit(rich?.length ? rich.map(markdown).join("\n") : (m.text ?? ""));
    setTime("");
    requestAnimationFrame(() => input.current?.focus());
  }
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      const root = timeline.current;
      const target = e.target;
      if (
        !root ||
        !(target instanceof HTMLElement) ||
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        busy ||
        deleting ||
        picker ||
        options.length ||
        document.querySelector(
          'dialog[open],[role="dialog"]:not([hidden]),[role="menu"]:not([hidden])',
        )
      )
        return;
      const composer = target.isContentEditable && root.contains(target);
      if (composer && (draft || edit || e.key !== "ArrowUp")) return;
      if (
        !composer &&
        target !== document.body &&
        !target.matches('.sl-open[aria-current="true"]') &&
        !(root.contains(target) && target.matches("article[data-ts]"))
      )
        return;
      const focused = target.dataset.ts;
      const hovered = root.querySelector<HTMLElement>("article[data-ts]:hover")?.dataset.ts;
      const arrow = e.key === "ArrowUp" || e.key === "ArrowDown";
      const ts = composer
        ? undefined
        : mouseMoved.current
          ? (hovered ?? focused)
          : (focused ?? hovered);
      const index = p.messages.findIndex((m) => m.ts === ts);
      if (arrow) {
        if (!p.messages.length || (index < 0 && e.key === "ArrowDown")) return;
        e.preventDefault();
        e.stopPropagation();
        mouseMoved.current = false;
        const next =
          index < 0 ? p.messages.length - 1 : Math.max(0, index + (e.key === "ArrowUp" ? -1 : 1));
        if (next === p.messages.length) {
          input.current?.focus();
          return;
        }
        const id = p.messages[next].ts;
        const article = root.querySelector<HTMLElement>(
          'article[data-ts="' + CSS.escape(id) + '"]',
        );
        if (article) {
          article.focus({ preventScroll: true });
          article.scrollIntoView({ block: "nearest" });
        } else {
          pendingFocus.current = id;
          list.current?.scrollToIndex({ index: next, animated: false, viewPosition: 0.5 });
        }
        return;
      }
      const m = p.messages[index];
      if (
        !m ||
        m.user !== p.viewer ||
        isMembershipNotice(m.subtype) ||
        edit ||
        e.repeat ||
        !["e", "E", "Delete", "Backspace"].includes(e.key)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key.toLowerCase() === "e") startEdit(m);
      else confirmDelete({ message: m, keyboard: true });
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  const firstUnread = p.messages.find((m) => p.unread(m.ts))?.ts;
  return (
    <>
      {p.header(renderAuthor)}
      <div className="sl-messages" ref={timeline}>
        <dialog
          ref={dmDialog}
          className="sl-delete sl-direct"
          aria-labelledby="sl-dm-title"
          onCancel={(e) => {
            if (opening) e.preventDefault();
          }}
          onClose={() => setRecipient(undefined)}
        >
          <strong id="sl-dm-title">
            Switch to a DM with <bdi>{recipient?.name}</bdi>?
          </strong>
          <p>{dmError || "Only your one-on-one conversation will open."}</p>
          <div>
            <button type="button" disabled={opening} onClick={() => dmDialog.current?.close()}>
              Cancel
            </button>
            <button type="button" disabled={opening} onClick={() => void switchToDM()}>
              {opening ? "Opening…" : "Open DM"}
            </button>
          </div>
        </dialog>
        {approval && (
          <div
            className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-base"
            role="status"
          >
            <span>
              Forwarded to <strong>{approval.destination}</strong>. Showing the preview can reveal
              the original message to everyone there.
            </span>
            <bdi className="w-full truncate text-muted-foreground">
              {displayNames(
                p.messages.find((m) => m.ts === approval.source)?.text ?? "Attachment",
                p.users,
              )}
            </bdi>
            {approval.status && <span>{approval.status}</span>}
            {(!approval.status || approval.status.startsWith("Browser busy")) && (
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1 hover:bg-accent"
                onClick={() => void sharePreview()}
              >
                Show preview
              </button>
            )}
            <button
              type="button"
              className="rounded-md px-3 py-1 hover:bg-accent"
              onClick={() => setApproval(undefined)}
            >
              Dismiss
            </button>
          </div>
        )}
        <dialog
          ref={dialog}
          className="sl-delete"
          aria-labelledby="sl-delete-title"
          onClose={() => confirmDelete(undefined)}
        >
          <strong id="sl-delete-title">Delete this Slack message?</strong>
          <p dir="auto">
            {displayNames(deleting?.text || deleting?.files?.[0]?.name || "Attachment", p.users)}
          </p>
          <div>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button
              type="button"
              ref={deleteButton}
              disabled={busy || !deleting}
              onClick={() => {
                if (!deleting) return;
                const ts = deleting.ts;
                dialog.current?.close();
                void run(async () => {
                  await call("chat.delete", { channel, ts });
                });
              }}
            >
              Delete
            </button>
          </div>
        </dialog>
        <History
          listRef={list}
          match={p.match}
          messages={
            p.pending.length
              ? [
                  ...timelineMessages,
                  ...p.pending.map((item) => ({ ...item, user: p.viewer, ts: item.client_msg_id })),
                ]
              : timelineMessages
          }
          unread={(ts) => !p.pending.some((item) => item.client_msg_id === ts) && p.unread(ts)}
          renderRow={(m) => {
            const local = p.pending.find((item) => item.client_msg_id === m.ts);
            const action = markerAction(m.ts, firstUnread);
            const cards = previews(m);
            const replies = p.replies?.get(m.ts);
            const author = (m.user && p.users[m.user]) || m.username || m.user || "Slack";
            const notice = isMembershipNotice(m.subtype);
            const appCard =
              !m.attachments?.length &&
              m.blocks?.some((b) => b.type === "section" || b.type === "header")
                ? ticketPreview({ blocks: m.blocks })
                : undefined;
            const rich = m.blocks?.filter((b) => b.type === "rich_text");
            return (
              <article
                key={m.ts}
                onMouseMove={() => {
                  mouseMoved.current = true;
                }}
                tabIndex={-1}
                data-timeline-row-id={local ? undefined : m.ts}
                data-ts={local ? undefined : m.ts}
                onPointerDownCapture={(event) => {
                  if ((event.target as Element).closest('button[aria-label="Forward"]'))
                    forwardSelection.current = {
                      ts: m.ts,
                      text: selectedSlackText(event.currentTarget),
                    };
                }}
                onKeyDownCapture={(event) => {
                  if (
                    (event.key === "Enter" || event.key === " ") &&
                    (event.target as Element).closest('button[aria-label="Forward"]')
                  )
                    forwardSelection.current = {
                      ts: m.ts,
                      text: selectedSlackText(event.currentTarget),
                    };
                }}
                ref={(el) => {
                  if (el && pendingFocus.current === m.ts) {
                    pendingFocus.current = "";
                    el.focus({ preventScroll: true });
                  }
                }}
                data-match={m.ts === p.match}
                data-notice={notice}
                data-own={m.user === p.viewer}
                data-unread={!local && p.unread(m.ts)}
                className={m.thread_ts && m.thread_ts !== m.ts ? "sl-reply" : ""}
              >
                {notice ? (
                  <div className="sl-membership">
                    <div className="sl-body" data-thread-find-text="">
                      {fallback(membershipText(m, p.channel))}
                    </div>
                    {timestamp(channel, m.ts)}
                  </div>
                ) : (
                  <>
                    <header>
                      <MessageAuthorHeading>{author}</MessageAuthorHeading>
                      {renderAuthor(m.user, author)}
                      {!local && timestamp(channel, m.ts)}
                      {m.edited?.ts && (
                        <span
                          className="text-muted-foreground text-xs"
                          title={new Date(Number(m.edited.ts) * 1000).toLocaleString()}
                        >
                          (edited)
                        </span>
                      )}
                      {!local && p.unread(m.ts) && <span className="sl-unread">Unread</span>}
                    </header>
                    <div className="sl-body" data-thread-find-text="">
                      {rich?.length
                        ? rich.map(part)
                        : appCard
                          ? ticketCard(appCard)
                          : fallback(m.text ?? "")}
                    </div>
                  </>
                )}
                {buttons(m, m.ts)}
                {local?.uploads?.map((file, i) => (
                  <Attachment key={i} file={file} />
                ))}
                {m.files?.map((f, i) =>
                  f.id && f.mimetype?.startsWith("image/") ? (
                    <Picture key={f.id} file={f} channel={channel} ts={m.ts} api={p.api} />
                  ) : (
                    <div key={i}>{link(f.permalink, f.name)}</div>
                  ),
                )}
                {Array.from(cards.values())}
                {m.attachments?.map((a, i) => {
                  const url = a.from_url ?? a.original_url ?? a.title_link;
                  const ref = url && slackTarget(url);
                  if (ref && cards.has(ref.channel + ":" + ref.ts)) return null;
                  const card = ticketPreview(a);
                  if (card)
                    return (
                      <blockquote key={i}>
                        {ticketCard(card)}
                        {buttons(a, m.ts)}
                      </blockquote>
                    );
                  const author = p.users[a.author_id ?? ""] || a.author_name;
                  return (
                    <blockquote className={ref ? "sl-forward-card" : undefined} key={i}>
                      {author && (
                        <>
                          <Avatar name={author} url={p.avatars?.[a.author_id ?? ""]} />{" "}
                          <strong>{author} </strong>
                        </>
                      )}
                      {url ? messageLink(url, a.title) : a.title}
                      {buttons(a, m.ts)}
                      <div>{fallback(a.text ?? a.fallback ?? "")}</div>
                    </blockquote>
                  );
                })}
                {replies !== undefined && (
                  <button
                    type="button"
                    className="mt-1 block cursor-pointer rounded px-1 py-0.5 font-medium text-sky-700 hover:underline dark:text-sky-400"
                    onClick={() =>
                      void run(() => p.openThread({ channel, root: m.ts, ts: m.ts }), false)
                    }
                  >
                    {replies
                      ? replies + " " + (replies === 1 ? "reply" : "replies")
                      : "View thread"}{" "}
                    ›
                  </button>
                )}
                {!!m.reactions?.length && (
                  <div className="sl-reactions" role="group" aria-label="Reactions">
                    {m.reactions?.map((r) => (
                      <button
                        key={r.name}
                        disabled={changes.some(
                          (c) => !c.confirmed && c.ts === m.ts && c.name === r.name,
                        )}
                        aria-label={r.name + " · " + r.count}
                        title={(r.users ?? []).map((id) => p.users[id] ?? id).join(", ") || r.name}
                        aria-pressed={r.users?.includes(p.viewer) ?? false}
                        onClick={() => react(m, r.name)}
                      >
                        {emoji(r.name)} {r.count}
                      </button>
                    ))}
                  </div>
                )}
                {local ? (
                  <div className="sl-actions" role="status">
                    {local.failed ? (
                      <>
                        <span>{local.failed}</span>
                        <Action label="Retry send" onClick={() => void p.post(local)} />
                        <Action
                          label="Dismiss message"
                          onClick={() => p.dismiss(local.client_msg_id)}
                        />
                      </>
                    ) : local.confirmed ? (
                      "Sent"
                    ) : (
                      "Sending…"
                    )}
                  </div>
                ) : (
                  <div className="sl-actions">
                    {quickReactions.map((name) => {
                      const pressed =
                        m.reactions?.some((r) => r.name === name && r.users?.includes(p.viewer)) ??
                        false;
                      return (
                        <button
                          key={name}
                          type="button"
                          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-accent aria-pressed:bg-accent disabled:opacity-60"
                          aria-label={"React with :" + name + ":"}
                          title={(pressed ? "Remove " : "React with ") + ":" + name + ":"}
                          aria-pressed={pressed}
                          disabled={changes.some(
                            (c) => !c.confirmed && c.ts === m.ts && c.name === name,
                          )}
                          onClick={() => void react(m, name)}
                        >
                          {emoji(name)}
                        </button>
                      );
                    })}
                    {popup("React", m.ts, m)}
                    <Action
                      label="Reply in thread"
                      disabled={!!edit}
                      onClick={() => {
                        switchReply(m.thread_ts ?? m.ts);
                        input.current?.focus();
                      }}
                    />
                    <Picker
                      label="Forward"
                      open={picker === "f" + m.ts}
                      onOpenChange={(open) => setPicker(open ? "f" + m.ts : "")}
                    >
                      {picker === "f" + m.ts && (
                        <Forward
                          rooms={p.channels}
                          directory={p}
                          busy={busy}
                          session={() => {
                            const selection = forwardSelection.current;
                            void run(async () => {
                              const prompt = sessionPrompt(
                                selection.ts === m.ts ? selection.text : "",
                                await permalinkFor(m.ts),
                              );
                              setPicker("");
                              p.forwardToSession(prompt);
                            }, false);
                          }}
                          send={(destination, note) =>
                            void run(async () => {
                              const permalink = await permalinkFor(m.ts);
                              const { previewId } = await call(
                                "chat.postMessage",
                                forwardMessage(destination, note, permalink),
                              );
                              const room = p.channels.find((c) => c.id === destination);
                              setApproval(
                                previewId && room
                                  ? {
                                      id: previewId,
                                      destination: (room.direct ? "" : "#") + room.name,
                                      source: m.ts,
                                    }
                                  : undefined,
                              );
                            })
                          }
                        />
                      )}
                    </Picker>
                    {!notice && m.user === p.viewer && (
                      <>
                        <Action
                          label="Edit"
                          disabled={!!edit || !!draft || !!uploads.length || busy}
                          onClick={() => startEdit(m)}
                        />
                        <Action
                          label="Delete"
                          disabled={!!edit || busy}
                          onClick={() => confirmDelete({ message: m, keyboard: false })}
                        />
                      </>
                    )}
                    {p.reminder(m)}
                    {!notice && m.user !== p.viewer && (
                      <Action
                        label={
                          action === "seen"
                            ? "Mark read"
                            : action === "unread"
                              ? "Mark unread"
                              : "Earlier unread message"
                        }
                        disabled={!action}
                        onClick={() => action && p.mark(m.ts, action)}
                      />
                    )}
                  </div>
                )}
              </article>
            );
          }}
        />
        {composer({
          allowEmpty: !!uploads.length,
          placeholder: target ? "Reply in thread" : "Message " + p.channel.name,
          send,
          events: {
            onPasteCapture: (e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                e.stopPropagation();
                attach(e.clipboardData.files);
              }
            },
            onDragOverCapture: (e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "copy";
              }
            },
            onDropCapture: (e) => {
              if (e.dataTransfer.files.length) {
                e.preventDefault();
                e.stopPropagation();
                attach(e.dataTransfer.files);
              }
            },
          },
          before: (
            <>
              {" "}
              {(saveFailed || p.draftError) && (
                <div role="alert">Couldn’t sync draft with the companion.</div>
              )}
              {failedLink && (
                <div role="alert">
                  Couldn’t open this message here. {link(failedLink, "Open in Slack")}{" "}
                  <Action label="Cancel" onClick={() => setFailedLink("")} />
                </div>
              )}
              {error && <div role="alert">{error}</div>}
              {(edit || thread) && (
                <div>
                  {edit
                    ? "Editing message"
                    : "Replying to " +
                      (p.messages.find((m) => m.ts === thread)?.text ?? "thread").slice(0, 80)}{" "}
                  <Action label="Cancel" onClick={() => (edit ? reset() : switchReply())} />
                </div>
              )}
              <input
                hidden
                multiple
                type="file"
                ref={pickerRef}
                onChange={(e) => {
                  if (e.target.files?.length) attach(e.target.files);
                  e.target.value = "";
                }}
              />
              {!!uploads.length && (
                <div className="sl-files">
                  {uploads.map((file, i) => (
                    <Attachment
                      file={file}
                      key={i + file.name + file.lastModified}
                      remove={() => replaceFiles(uploads.filter((_, index) => index !== i))}
                    />
                  ))}
                </div>
              )}
            </>
          ),
          leading: (
            <>
              {" "}
              {!edit && !scheduling && (
                <Action
                  label="Attach files"
                  disabled={busy}
                  onClick={() => pickerRef.current?.click()}
                />
              )}
            </>
          ),
          after: (
            <>
              {" "}
              {!edit && !uploads.length && (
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
                  disabled={
                    (!draft.trim() && !uploads.length) || busy || (!edit && scheduling && !time)
                  }
                  onClick={send}
                />
              </span>
            </>
          ),
        })}
      </div>
    </>
  );
}

export type Directory = Pick<Props, "users" | "profiles" | "avatars" | "emoji" | "team" | "viewer">;
function useSlackComposer(
  p: Directory,
  draft: string,
  bound: { current: Parameters<typeof encodeMentions>[1] },
  setDraft: (text: string, caret?: number) => void,
  busy: boolean,
  setError: (error: string) => void,
  react?: (m: SlackMessage, name: string) => Promise<void>,
) {
  function addMention(id: string, start: number, end: number) {
    const label = "@" + p.users[id];
    const tail = draft.slice(end);
    const before = draft.slice(0, start) + label + (/^[\s.,!?;:)]/.test(tail) ? "" : " ");
    const next = before + tail;
    input.current?.requestSelectionRange(next, { start: before.length, end: before.length });
    setDraft(next, start);
    bound.current.push({ start, label, id });
    complete(null);
    setPicker("");
    setQuery("");
    requestAnimationFrame(() => input.current?.focus());
  }
  const [picker, setPicker] = useState("");
  const [query, setQuery] = useState("");
  const input = useRef<EditorHandle>(null);
  const recentKey = "slack.emoji:" + p.team + ":" + p.viewer;
  const [recent, setRecent] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem(recentKey) ?? "[]"),
  );
  const [limit, setLimit] = useState(120);
  const recentRef = useRef(recent);
  const reactionKey = recentKey + ":reactions";
  const [shortcuts, setShortcuts] = useState<string[]>(
    () => JSON.parse(localStorage.getItem(reactionKey) ?? "null") ?? recent,
  );
  const quickReactions = useMemo(
    () =>
      shortcuts.filter((name) => standard.has(name.split("::")[0]) || p.emoji[name]).slice(0, 3),
    [shortcuts, p.emoji],
  );
  function remember(name: string, reaction = false) {
    const next = recentEmoji(recentRef.current, name);
    recentRef.current = next;
    setRecent(next);
    try {
      localStorage.setItem(recentKey, JSON.stringify(next));
      if (reaction) {
        const updated = recentEmoji(
          JSON.parse(localStorage.getItem(reactionKey) ?? "null") ?? shortcuts,
          name,
        );
        setShortcuts(updated);
        localStorage.setItem(reactionKey, JSON.stringify(updated));
      } else if (!localStorage.getItem(reactionKey))
        localStorage.setItem(reactionKey, JSON.stringify(shortcuts));
    } catch {
      setError("Couldn’t save recent emoji on this device.");
    }
  }

  function emoji(name: string, tone?: number) {
    const value = emojiValue(p.emoji, name, tone);
    return typeof value === "object" ? (
      <img className="sl-emoji" src={value.url} loading="lazy" alt={":" + name + ":"} />
    ) : (
      (value ?? ":" + name + ":")
    );
  }
  const previews = useMemo(
    () =>
      composerShortcodes(draft).flatMap(({ name, start, label }) => {
        const value = emojiValue(p.emoji, name);
        if (!value) return [];
        return [
          {
            start,
            label,
            replace: true,
            key: JSON.stringify([start, label, value]),
            render: () => {
              const node = document.createElement("span");
              node.className = "sl-composer-emoji";
              node.title = label;
              node.contentEditable = "false";
              if (typeof value === "string") node.textContent = value;
              else {
                const img = document.createElement("img");
                img.className = "sl-emoji";
                img.alt = label;
                img.src = value.url;
                node.append(img);
              }
              return node;
            },
          },
        ];
      }),
    [draft, p.emoji],
  );
  function decorations() {
    return [
      ...previews,
      ...bound.current.map(({ id, label, start }) => ({
        start,
        label,
        key: JSON.stringify([id, label, p.avatars?.[id]]),
        render: () => mentionAvatar(label.slice(1), p.avatars?.[id]),
      })),
    ];
  }

  const [completion, complete] = useState<ReturnType<typeof mentionAt>>(null);
  const [active, highlight] = useState(0);
  const [shown, show] = useState(40);
  const isEmoji = !!completion && draft[completion.start] === ":";
  const emojiNames = useMemo(
    () => [...new Set([...Object.keys(p.emoji), ...standard.keys()])],
    [p.emoji],
  );
  const options = useMemo(
    () =>
      !completion
        ? []
        : isEmoji
          ? matchingEmoji(emojiNames, completion.term)
          : matchingUsers(p.users, completion.term),
    [p.users, completion, isEmoji, emojiNames],
  );
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest" });
  }, [active, completion]);
  function emojiLabel(id: string) {
    const term = completion?.term ?? "";
    const index = id.toLowerCase().indexOf(term);
    if (index < 0) return id;
    return (
      <>
        {id.slice(0, index)}
        <mark>{id.slice(index, index + term.length)}</mark>
        {id.slice(index + term.length)}
      </>
    );
  }
  function choose(id: string) {
    if (!completion || !input.current) return;
    if (!isEmoji) return addMention(id, completion.start, completion.end);
    const { start, end } = completion;
    const range = input.current.readSelectionRange();
    if (range.start !== range.end || range.start < start || range.start > end)
      return complete(null);
    const tail = draft.slice(end);
    const before = draft.slice(0, start) + ":" + id + ":" + (/^[\s.,!?;:)]/.test(tail) ? "" : " ");
    const next = before + tail;
    input.current.requestSelectionRange(next, { start: before.length, end: before.length });
    setDraft(next, start);
    remember(id);
    complete(null);
    requestAnimationFrame(() => input.current?.focus());
  }
  function formatLines(style: keyof typeof paragraphStyles) {
    const editor = input.current;
    if (!editor || busy) return;
    const result = formatParagraphs(draft, editor.readSelectionRange(), style);
    const bindings = bound.current.map((b) => ({ ...b, start: result.offset(b.start) }));
    editor.requestSelectionRange(result.text, result.range);
    setDraft(result.text);
    bound.current = bindings;
    complete(null);
    setPicker("");
    requestAnimationFrame(() => editor.focus());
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
  function popup(label: string, id: string, m?: SlackMessage) {
    return (
      <Picker
        label={label}
        open={picker === id}
        onOpenChange={(open) => {
          setLimit(120);
          setPicker((current) => (open ? id : current === id ? "" : current));
          setQuery("");
        }}
      >
        {picker === id && menu(m)}
      </Picker>
    );
  }
  const menuScroll = useRef<HTMLDivElement>(null);
  function menu(m?: SlackMessage) {
    const people = picker === "mention";
    const term = query.trim().toLowerCase().replace(/^:|:$/g, "");
    const names = people ? [] : emojiNames.filter((id) => id.toLowerCase().includes(term));
    const favorites = recent.filter((id) => names.includes(id));
    const groups = people
      ? [{ title: "People", ids: matchingUsers(p.users, term).slice(0, limit) }]
      : [
          { title: "Recently used", ids: favorites },
          {
            title: "All emoji",
            ids: names.filter((id) => !favorites.includes(id)).slice(0, limit),
          },
        ];
    return (
      <div className="sl-menu" data-people={people}>
        <input
          autoFocus
          aria-label={people ? "Find a person" : "Find emoji"}
          placeholder={people ? "Find a person" : "Find emoji"}
          value={query}
          onChange={(e) => {
            if (menuScroll.current) menuScroll.current.scrollTop = 0;
            setLimit(120);
            setQuery(e.target.value);
          }}
        />
        <div
          ref={menuScroll}
          className="sl-menu-scroll"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) setLimit((n) => n + 120);
          }}
        >
          {groups.every((g) => !g.ids.length) && (
            <div role="status">{people ? "No people found" : "No emoji found"}</div>
          )}
          {groups.map(
            (g) =>
              g.ids.length > 0 && (
                <section key={g.title}>
                  <strong>{g.title}</strong>
                  <div>
                    {g.ids.map((id) => (
                      <button
                        type="button"
                        key={id}
                        aria-label={people ? p.users[id] : id}
                        title={people ? p.users[id] : id}
                        onClick={() => {
                          if (people) {
                            const range = input.current?.readSelectionRange();
                            if (range) addMention(id, range.start, range.end);
                          } else if (m) void react?.(m, id);
                          else {
                            remember(id);
                            insert(":" + id + ":");
                          }
                        }}
                      >
                        {people ? (
                          <>
                            <Avatar size={30} name={p.users[id]} url={p.avatars?.[id]} />
                            {p.users[id]}
                          </>
                        ) : (
                          emoji(id)
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              ),
          )}
        </div>
        {groups.every((g) => !g.ids.length) && <p>No matches</p>}
      </div>
    );
  }

  function composer({
    allowEmpty,
    placeholder,
    send,
    events,
    before,
    leading,
    after,
  }: {
    allowEmpty: boolean;
    placeholder: string;
    send: () => void;
    events?: Pick<
      import("react").HTMLAttributes<HTMLDivElement>,
      "onPasteCapture" | "onDropCapture" | "onDragOverCapture"
    >;
    before?: ReactNode;
    leading?: ReactNode;
    after: ReactNode;
  }) {
    return (
      <div
        className="sl-compose-wrap"
        onBlur={(e) => {
          if (e.target.isContentEditable) complete(null);
        }}
        onKeyDownCapture={(e) => {
          if (
            e.defaultPrevented ||
            !e.currentTarget.contains(e.target as Node) ||
            e.nativeEvent.isComposing ||
            e.metaKey ||
            e.ctrlKey ||
            e.altKey ||
            e.shiftKey
          )
            return;
          if (isEmoji && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) complete(null);
          if (!options.length) {
            if (e.key !== "Escape" || picker || busy) return;
            const target = e.target as HTMLElement;
            const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>(
              ".sl-compose button[data-sl-dismiss]:enabled",
            );
            const dismiss =
              target
                .closest(".sl-file")
                ?.querySelector<HTMLButtonElement>("button[data-sl-dismiss]:enabled") ??
              Array.from(buttons).find((button) => button.contains(target)) ??
              buttons[buttons.length - 1];
            if (!dismiss) return;
            e.preventDefault();
            e.stopPropagation();
            dismiss.click();
            requestAnimationFrame(() => input.current?.focus());
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Escape", "Enter", "Tab"].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") complete(null);
          else if (e.key === "Enter" || e.key === "Tab") choose(options[active]);
          else {
            const next = Math.max(
              0,
              Math.min(options.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)),
            );
            show((n) => Math.max(n, next + 1));
            highlight(next);
          }
        }}
      >
        {options.length > 0 && (
          <div
            className="sl-suggestions"
            role="listbox"
            data-emoji={isEmoji}
            aria-label={isEmoji ? "Slack emoji" : "Slack users"}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) show((n) => n + 40);
            }}
          >
            {options.slice(0, shown).map((id, i) => (
              <button
                key={id}
                ref={active === i ? chosen : null}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(id)}
              >
                {isEmoji ? (
                  <>
                    <span aria-hidden="true">{emoji(id)}</span>
                    <bdi>:{emojiLabel(id)}:</bdi>
                  </>
                ) : (
                  <>
                    <Avatar size={30} name={p.users[id]} url={p.avatars?.[id]} />
                    {p.users[id]} <span>{id}</span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
        <div
          className="sl-compose"
          data-chat-composer-form="true"
          {...events}
          onPasteCapture={(event) => {
            events?.onPasteCapture?.(event);
            const editor = input.current;
            if (
              !editor ||
              busy ||
              event.defaultPrevented ||
              !(event.target as HTMLElement).isContentEditable
            )
              return;
            const raw = event.clipboardData.getData("text/plain");
            if (!raw.includes("@")) return;
            const pasted = pastedMentions(raw, p.users, p.profiles);
            if (!pasted.bindings.length) return;
            event.preventDefault();
            event.stopPropagation();
            const { start, end } = editor.readSelectionRange();
            const next = draft.slice(0, start) + pasted.text + draft.slice(end);
            const caret = start + pasted.text.length;
            editor.requestSelectionRange(next, { start: caret, end: caret });
            setDraft(next, start);
            for (const binding of pasted.bindings)
              bound.current.push({ ...binding, start: start + binding.start });
            complete(null);
          }}
        >
          {before}
          <Editor
            hasFiles={allowEmpty}
            avatars={decorations()}
            editorRef={input}
            disabled={busy}
            value={draft}
            change={(text, caret) => {
              setDraft(text, caret);
              const candidate = bound.current.some(
                (b) => caret > b.start && caret <= b.start + b.label.length,
              )
                ? null
                : (mentionAt(text, caret) ?? emojiAt(text, caret));
              const range = candidate && input.current?.readSelectionRange();
              complete(range && range.start !== range.end ? null : candidate);
              highlight(0);
              show(40);
            }}
            send={send}
            placeholder={placeholder}
          />
          <div className="sl-actions">
            {leading}
            <Picker
              label="Paragraph styles"
              open={picker === "paragraph"}
              onOpenChange={(open) => setPicker(open ? "paragraph" : "")}
            >
              <div className="sl-paragraphs">
                {(Object.keys(paragraphStyles) as (keyof typeof paragraphStyles)[]).map((style) => (
                  <button
                    key={style}
                    type="button"
                    data-style={style}
                    disabled={busy}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => formatLines(style)}
                  >
                    {paragraphStyles[style]}
                  </button>
                ))}
              </div>
            </Picker>
            <Action
              label="Block quote"
              disabled={busy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => formatLines("quote")}
            />
            <Action label="Bold" onClick={() => insert("**", "**")} />
            <Action label="Italic" onClick={() => insert("_", "_")} />
            <Action label="Strike" onClick={() => insert("~~", "~~")} />
            <Action label="Code" onClick={() => insert("`", "`")} />
            <Action label="Link" onClick={() => insert("[", "](https://)")} />
            {popup("Mention", "mention")}
            {popup("Emoji", "emoji")}
            {after}{" "}
          </div>
        </div>
      </div>
    );
  }
  return {
    input,
    complete,
    options,
    picker,
    setPicker,
    setQuery,
    remember,
    quickReactions,
    emoji,
    popup,
    composer,
  };
}
export function ForwardNote({
  directory,
  busy,
  send,
}: {
  directory: Directory;
  busy: boolean;
  send: (note: string) => void;
}) {
  const [draft, write] = useState("");
  const [error, setError] = useState("");
  const bound = useRef<Parameters<typeof encodeMentions>[1]>([]);
  const { composer, input } = useSlackComposer(
    directory,
    draft,
    bound,
    (text, caret) => {
      bound.current = editMentions(draft, text, bound.current, caret);
      write(text);
    },
    busy,
    setError,
  );
  useEffect(() => {
    input.current?.focus();
  }, [input]);
  function submit() {
    if (!busy) send(encodeMentions(draft, bound.current).trim());
  }
  return (
    <div className="sl-messages sl-forward-note">
      {error && <div role="alert">{error}</div>}
      {composer({
        allowEmpty: true,
        placeholder: "Add a message (optional)",
        send: submit,
        after: <Action label="Send" disabled={busy} onClick={submit} />,
      })}
    </div>
  );
}
