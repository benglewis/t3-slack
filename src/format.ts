import { marked, type Token } from "marked";

interface Task {
  title?: string;
  status?: string;
  details?: string;
}
export function agentTasks(blocks: Part[] = []) {
  return blocks.flatMap((block) => {
    const tasks =
      block.type === "plan" && Array.isArray(block.tasks)
        ? block.tasks
        : block.type === "task_card"
          ? [block]
          : [];
    return tasks.flatMap((task) =>
      typeof task?.title === "string" && typeof task.status === "string"
        ? [
            {
              title: task.title,
              status: task.status.replaceAll("_", " "),
              details: typeof task.details === "string" ? task.details : "",
            },
          ]
        : [],
    );
  });
}
export interface Part extends Task {
  tasks?: Task[];
  type: string;
  text?: string;
  url?: string;
  name?: string;
  user_id?: string;
  channel_id?: string;
  range?: string;
  unicode?: string;
  skin_tone?: number;
  indent?: number;
  offset?: number;
  style?: Record<string, boolean> | string;
  elements?: Part[];
}

export function messageLines(parts: Part[]) {
  const lines: Part[][] = [[]];
  for (const part of parts) {
    if (part.type !== "text" || !part.text?.includes("\n")) {
      lines.at(-1)!.push(part);
      continue;
    }
    part.text.split("\n").forEach((text, i) => {
      if (i) lines.push([]);
      if (text) lines.at(-1)!.push({ ...part, text });
    });
  }
  return lines;
}

export function linkLabel(url: string) {
  try {
    const { hostname, pathname } = new URL(url);
    const github = pathname.match(/^\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/);
    if (hostname === "github.com" && github) return github[1] + "#" + github[3];
    const linear = pathname.match(/\/issue\/([^/]+)(?:\/([^/]+))?/);
    if (hostname === "linear.app" && linear)
      return [linear[1], linear[2]?.replaceAll("-", " ")].filter(Boolean).join(" · ");
  } catch {}
  return url;
}

function inline(tokens: Token[], style: Record<string, boolean> = {}): Part[] {
  const props = Object.keys(style).length ? { style } : {};
  const text = (value: string): Part => ({ type: "text", text: value, ...props });
  return tokens.flatMap<Part>((token) => {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
        return inline(token.tokens ?? [], {
          ...style,
          [token.type === "strong" ? "bold" : token.type === "em" ? "italic" : "strike"]: true,
        });
      case "codespan":
        return [{ type: "text", text: token.text, style: { ...style, code: true } }];
      case "br":
        return [text("\n")];
      case "link":
      case "image":
        return /^(https?:\/\/|mailto:)/i.test(token.href)
          ? [
              {
                type: "link",
                url: token.href,
                text: token.text && token.text !== token.href ? token.text : linkLabel(token.href),
                ...props,
              },
            ]
          : [text(token.raw)];
      default: {
        const value: string = token.type === "escape" ? token.text : token.raw;
        return value
          .split(/(<@[UW][A-Z0-9]+>|<#[CG][A-Z0-9]+>|:[\w+-]+:(?::skin-tone-[2-6]:)?)/g)
          .filter(Boolean)
          .map((piece) => {
            if (piece.startsWith("<@") && /^<@[UW][A-Z0-9]+>$/.test(piece))
              return { type: "user", user_id: piece.slice(2, -1), ...props };
            if (/^<#[CG][A-Z0-9]+>$/.test(piece))
              return { type: "channel", channel_id: piece.slice(2, -1), ...props };
            if (/^:[\w+-]+:(?::skin-tone-[2-6]:)?$/.test(piece)) {
              const [, name, , tone] = piece.split(":");
              return { type: "emoji", name, ...(tone ? { skin_tone: Number(tone.at(-1)) } : {}) };
            }
            return text(piece);
          });
      }
    }
  });
}

function blocks(tokens: Token[], indent = 0): Part[] {
  const parts: Part[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "list": {
        let list: Part | undefined;
        let offset = Number(token.start || 1) - 1;
        for (const item of token.items) {
          if (!list) {
            list = {
              type: "rich_text_list",
              style: token.ordered ? "ordered" : "bullet",
              indent,
              elements: [],
              ...(token.ordered ? { offset } : {}),
            };
            parts.push(list);
          }
          const body = item.tokens
            .filter((t: Token) => t.type !== "list")
            .map((t: Token) => t.raw)
            .join("")
            .trim();
          list.elements!.push({
            type: "rich_text_section",
            elements: inline(marked.Lexer.lexInline(body || " ")),
          });
          offset++;
          const nested = item.tokens.filter((t: Token) => t.type === "list");
          if (nested.length) {
            parts.push(...blocks(nested, indent + 1));
            list = undefined;
          }
        }
        break;
      }
      case "code":
        parts.push({
          type: "rich_text_preformatted",
          elements: [{ type: "text", text: token.text || " " }],
        });
        break;
      case "blockquote":
        parts.push({
          type: "rich_text_quote",
          elements: inline(marked.Lexer.lexInline(token.text)),
        });
        break;
      default: {
        const body =
          "tokens" in token && token.tokens ? token.tokens : marked.Lexer.lexInline(token.raw);
        const elements = inline(body, token.type === "heading" ? { bold: true } : {});
        if (elements.length) parts.push({ type: "rich_text_section", elements });
      }
    }
  }
  return parts;
}

export function richText(markdown: string): Part[] {
  return [{ type: "rich_text", elements: blocks(marked.lexer(markdown)) }];
}

export function markdown(p: Part): string {
  const children = p.elements ?? [];
  const content = children.map(markdown).join("");
  let value = p.text ?? content;
  switch (p.type) {
    case "rich_text":
      return children.map(markdown).join("\n\n");
    case "rich_text_preformatted":
      return "```\n" + content + "\n```";
    case "rich_text_quote":
      return content.replace(/^/gm, "> ");
    case "rich_text_list":
      return children
        .map(
          (c, i) =>
            "  ".repeat(p.indent ?? 0) +
            (p.style === "ordered" ? i + 1 + (p.offset ?? 0) + ". " : "- ") +
            markdown(c),
        )
        .join("\n");
    case "user":
      value = "<@" + p.user_id + ">";
      break;
    case "channel":
      value = "<#" + p.channel_id + ">";
      break;
    case "emoji":
      value = ":" + p.name + ":" + (p.skin_tone ? ":skin-tone-" + p.skin_tone + ":" : "");
      break;
    case "link":
      value = "[" + (p.text || p.url) + "](" + p.url + ")";
      break;
  }
  if (typeof p.style === "object") {
    for (const [key, mark] of Object.entries({
      code: "`",
      bold: "**",
      italic: "_",
      strike: "~~",
    })) {
      if (p.style[key]) value = mark + value + mark;
    }
  }
  return value;
}

function forwardBlocks(note: string, source: Part) {
  return [
    {
      type: "rich_text",
      elements: [...(note.trim() ? (richText(note.trim())[0].elements ?? []) : []), source],
    },
  ];
}
export function quoteMessage(channel: string, note: string, text: string) {
  if (!text.trim()) throw Error("Empty message");
  if ([...text].length + [...note].length > 39998)
    throw Error("Message too long to forward intact.");
  return {
    channel,
    blocks: forwardBlocks(note, { type: "rich_text_quote", elements: [{ type: "text", text }] }),
    unfurl_links: false,
    unfurl_media: false,
  };
}
export function forwardMessage(channel: string, note: string, permalink?: string) {
  if (!permalink) throw Error("Missing Slack permalink");
  return {
    channel,
    text: [note.trim(), permalink].filter(Boolean).join("\n"),
    ...(note.trim()
      ? {
          blocks: forwardBlocks(note, {
            type: "rich_text_section",
            elements: [{ type: "link", url: permalink }],
          }),
        }
      : {}),
    unfurl_links: true,
    unfurl_media: true,
  };
}

export function slackTarget(url: string) {
  const match =
    /^https:\/\/[\w-]+\.slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:[?#].*)?$/i.exec(
      url,
    );
  if (!match) return null;
  const root = new URL(url.replaceAll("&amp;", "&")).searchParams.get("thread_ts");
  return {
    channel: match[1],
    ts: match[2] + "." + match[3],
    ...(root && /^\d+\.\d{6}$/.test(root) ? { root } : {}),
  };
}

export const paragraphStyles = {
  plain: "Normal text",
  h1: "Heading 1",
  h2: "Heading 2",
  h3: "Heading 3",
  bullet: "Bulleted list",
  ordered: "Numbered list",
  quote: "Block quote",
} as const;

export function formatParagraphs(
  text: string,
  range: { start: number; end: number },
  style: keyof typeof paragraphStyles,
) {
  const start = text.slice(0, range.start).lastIndexOf("\n") + 1;
  const end = text.indexOf("\n", Math.max(range.start, range.end - 1));
  const stop = end === -1 ? text.length : end;
  const lines = text.slice(start, stop).split("\n");
  const unquote = style === "quote" && lines.every((line) => /^> ?/.test(line));
  const changes: { at: number; before: number; after: number }[] = [];
  let at = start;
  const body = lines
    .map((line, index) => {
      const prefix = line.match(/^(?:#{1,6}[ \t]+|>[ \t]?|[-+*][ \t]+|\d+[.)][ \t]+)/)?.[0] ?? "";
      const marker = {
        plain: "",
        h1: "# ",
        h2: "## ",
        h3: "### ",
        bullet: "- ",
        ordered: index + 1 + ". ",
        quote: unquote ? "" : "> ",
      }[style];
      changes.push({ at, before: prefix.length, after: marker.length });
      at += line.length + 1;
      return marker + line.slice(prefix.length);
    })
    .join("\n");
  function offset(position: number) {
    let delta = 0;
    for (const change of changes) {
      if (position < change.at) break;
      delta += change.after - Math.min(change.before, position - change.at);
    }
    return position + delta;
  }
  return {
    text: text.slice(0, start) + body + text.slice(stop),
    range: { start: offset(range.start), end: offset(range.end) },
    offset,
  };
}

export function messageButtons(source: { blocks?: Part[]; actions?: unknown[] }) {
  const items: unknown[] = [...(source.actions ?? [])];
  for (const block of source.blocks ?? []) {
    if (block.type === "actions") items.push(...(block.elements ?? []));
    if (block.type === "section" && "accessory" in block) items.push(block.accessory);
  }
  return items.flatMap((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("type" in item) ||
      item.type !== "button" ||
      !("text" in item)
    )
      return [];
    const text = item.text;
    const label = typeof text === "object" && text && "text" in text ? text.text : text;
    if (typeof label !== "string" || !label.trim()) return [];
    const url =
      "url" in item &&
      typeof item.url === "string" &&
      /^https?:\/\//i.test(item.url) &&
      URL.canParse(item.url) &&
      !("confirm" in item && item.confirm)
        ? item.url
        : undefined;
    const style = "style" in item && typeof item.style === "string" ? item.style : undefined;
    return [{ label, url, style }];
  });
}

export function selectedSlackText(article: HTMLElement) {
  const selection = article.ownerDocument.getSelection();
  const body = article.querySelector(".sl-body");
  if (!body || !selection || selection.isCollapsed || selection.rangeCount !== 1) return "";
  const range = selection.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return "";
  return selection.toString();
}

export function sessionPrompt(selection: string, permalink?: string) {
  if (!permalink || !slackTarget(permalink)) throw Error("Missing Slack permalink");
  return selection.trim() ? selection + "\n\n" + permalink : permalink;
}

export function appendSlackPrompt(previous: string, forward: string) {
  return previous
    ? previous +
        (previous.endsWith("\n\n") ? "" : previous.endsWith("\n") ? "\n" : "\n\n") +
        forward
    : forward;
}

export type PreviewSource = {
  title?: string;
  title_link?: string;
  original_url?: string;
  from_url?: string;
  fields?: { title?: string; value?: string }[];
  blocks?: unknown[];
  text?: string;
  fallback?: string;
};

export function ticketPreview(source: PreviewSource) {
  const details = new Map<string, string>();
  const lines = new Set<string>();
  const clean = (s: string) => s.replace(/\*([^*\n]+)\*/g, "$1").trim();
  function add(label: string, value: string) {
    const key = clean(label).replace(/:$/, "").trim();
    if (key && value.trim()) details.set(key, clean(value));
  }
  function read(raw: unknown) {
    if (typeof raw !== "string") return;
    const text = clean(raw);
    const field = text.match(
      /^(status|state|assignees?|project|team|priority|labels?|milestone|reviewers?|repository)\s*(?::|\n)\s*([\s\S]+)/i,
    );
    if (field) add(field[1], field[2]);
    else if (text) lines.add(text);
  }
  for (const field of source.fields ?? []) {
    if (field.title && field.value) add(field.title, field.value);
    else read(field.value);
  }
  type Item = { text?: string; alt_text?: string };
  for (const block of (source.blocks ?? []) as {
    type: string;
    text?: Item | string;
    fields?: Item[];
    elements?: Item[];
  }[]) {
    if (block.type === "section" || block.type === "header" || block.type === "markdown") {
      read(typeof block.text === "string" ? block.text : block.text?.text);
      for (const field of block.fields ?? []) read(field.text);
    }
    if (block.type === "context") {
      for (const item of block.elements ?? []) read(item.text ?? item.alt_text);
    }
  }
  const candidates = [source.original_url, source.from_url, source.title_link];
  for (const line of lines)
    candidates.push(...(line.match(/https:\/\/(?:linear\.app|github\.com)\/[^\s<>|]+/g) ?? []));
  const url = candidates.find(
    (s): s is string =>
      !!s &&
      /^https:\/\/(?:linear\.app\/[^/]+\/issue\/[\w]+-\d+|github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+)(?:[/?#]|$)/i.test(
        s,
      ),
  );
  if (!url) return;
  const label = linkLabel(url);
  const [number, slug] = label.split(" · ");
  let title = source.title;
  for (const line of lines) {
    const match = line.match(/^<([^|>]+)\|([^>]+)>$/);
    if (match && match[1] === url) {
      title ||= match[2];
      lines.delete(line);
    }
  }
  if (source.text) read(source.text);
  if (!title && !lines.size && !details.size) read(source.fallback);
  if (title) lines.delete(title);
  const heading = title || slug || "";
  return {
    url,
    heading: heading.includes(number) ? heading : [number, heading].filter(Boolean).join(" · "),
    lines: [...lines],
    fields: [...details],
  };
}

export function composerShortcodes(text: string) {
  const matches = text.matchAll(
    /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|https?:\/\/\S+|:([\w+-]+(?:::skin-tone-[2-6])?):/g,
  );
  return Array.from(matches).flatMap((m) =>
    m[1] ? [{ start: m.index, label: m[0], name: m[1] }] : [],
  );
}

export function compactLinks(text: string) {
  return text.replace(
    /<(https?:\/\/[^>|\s]+)(?:\|([^>]+))?>|https?:\/\/[^\s<>]+/gi,
    (raw, url, label) => {
      const href = url || raw;
      if (label && label !== href) return label;
      const pretty = linkLabel(href);
      if (pretty !== href) return pretty;
      const parsed = URL.parse(href);
      if (!parsed) return href;
      if (parsed.hostname.endsWith(".slack.com") && parsed.pathname.startsWith("/archives/"))
        return "Slack message";
      return (
        parsed.hostname.replace(/^www\./, "") + (parsed.pathname === "/" ? "" : parsed.pathname)
      );
    },
  );
}
