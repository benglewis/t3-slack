export function mentionAt(text: string, caret: number) {
  const match = /(?:^|[\s([{“"'!,:;])@([\p{L}\p{M}\p{N}._+\-]*)$/u.exec(text.slice(0, caret));
  if (!match) return null;
  const suffix = text.slice(caret).match(/^[\p{L}\p{M}\p{N}_-]*/u)![0];
  return {
    start: caret - match[1].length - 1,
    end: caret + suffix.length,
    term: match[1].toLowerCase(),
  };
}
export function matchingUsers(users: Record<string, string>, term: string) {
  const prefix: string[] = [],
    rest: string[] = [];
  for (const [id, name] of Object.entries(users)) {
    const label = name.toLowerCase();
    if (label.startsWith(term)) prefix.push(id);
    else if (label.includes(term) || id.toLowerCase().includes(term)) rest.push(id);
  }
  return prefix.concat(rest);
}

type Binding = { start: number; label: string; id: string };
export function displayNames(text: string, users: Record<string, string>, bindings?: Binding[]) {
  let delta = 0;
  return text.replace(/<@(\w+)(?:\|([^>]+))?>/g, (raw, id, alias, offset) => {
    const label = "@" + (users[id] || alias || "Unknown user");
    bindings?.push({ start: offset + delta, label, id });
    delta += label.length - raw.length;
    return label;
  });
}
export function editMentions(previous: string, next: string, bindings: Binding[], caret?: number) {
  let left = 0,
    right = 0;
  while (
    left < Math.min(previous.length, next.length, caret ?? Infinity) &&
    previous[left] === next[left]
  )
    left++;
  while (
    right < Math.min(previous.length, next.length) - left &&
    previous.at(-1 - right) === next.at(-1 - right)
  )
    right++;
  return bindings.flatMap((b) =>
    b.start + b.label.length <= left
      ? [b]
      : b.start >= previous.length - right
        ? [{ ...b, start: b.start + next.length - previous.length }]
        : [],
  );
}
export function encodeMentions(text: string, bindings: Binding[]) {
  for (const { start, label, id } of [...bindings].sort((a, b) => b.start - a.start)) {
    if (text.startsWith(label, start))
      text = text.slice(0, start) + "<@" + id + ">" + text.slice(start + label.length);
  }
  return text;
}

export function decodeSlackText(s: string) {
  return s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

export function previewText(text: string, users: Record<string, string>) {
  return decodeSlackText(displayNames(text, users));
}

export type ConversationHit = { channel: string; ts: string; root: string; text: string };
export function conversationHits(
  room: {
    id: string;
    messages: readonly {
      ts: string;
      thread_ts?: string;
      text?: string;
      user?: string;
      files?: { name?: string }[];
    }[];
  },
  users: Record<string, string>,
  query: string,
  remote: readonly ConversationHit[],
) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const found = new Map<string, ConversationHit>();
  for (const hit of remote)
    if (hit.channel === room.id) found.set(hit.ts, { ...hit, text: previewText(hit.text, users) });
  for (const m of room.messages) {
    const text = previewText(m.text ?? "", users);
    const files = m.files
      ?.map((f) => f.name)
      .filter(Boolean)
      .join(" ");
    const content = [text, files].filter(Boolean).join(" ");
    if (content.toLowerCase().includes(term) || users[m.user ?? ""]?.toLowerCase().includes(term)) {
      found.set(m.ts, {
        channel: room.id,
        root: m.thread_ts || m.ts,
        ts: m.ts,
        text: content || "Attachment",
      });
    }
  }
  return [...found.values()].sort((a, b) => Number(b.ts) - Number(a.ts));
}

type PreviewMessage = { ts: string; user?: string; text?: string };
export function sidebarPreview(
  row: { messages: readonly PreviewMessage[]; preview: string; threadRoot?: string },
  snapshot: { viewer: string; users: Record<string, string> },
  unread: (ts: string) => boolean,
  mention?: PreviewMessage,
) {
  if (row.threadRoot && row.messages[0]?.user !== snapshot.viewer) return row.preview;
  const message = mention ?? row.messages.findLast((m) => unread(m.ts));
  return message ? previewText(message.text || "Attachment", snapshot.users) : row.preview;
}

export function isMembershipNotice(subtype?: string) {
  return /^(channel|group|mpim)_(join|leave|invite)$/.test(subtype ?? "");
}
export function membershipText(
  message: { user?: string; inviter?: string; subtype?: string; text?: string },
  room: { id: string; direct: boolean },
) {
  const { user, inviter, subtype, text } = message;
  const members = Array.from(
    new Set(Array.from((text ?? "").matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g), (m) => m[1])),
  );
  const subject = user || members[0];
  if (!subject) return text || "Membership changed";
  const person = "<@" + subject + ">";
  const where = room.direct ? "this conversation" : "<#" + room.id + ">";
  if (subtype?.endsWith("_leave")) return person + " left " + where + ".";
  if (!inviter && members.length > 1) return text!;
  const extra = members.filter((id) => id !== subject && id !== inviter);
  const main = inviter
    ? person + " was added to " + where + " by <@" + inviter + ">."
    : person + " joined " + where + ".";
  return extra.length
    ? main + " Also, " + extra.map((id) => "<@" + id + ">").join(", ") + " joined."
    : main;
}

export function pastedMentions(
  text: string,
  users: Record<string, string>,
  profiles?: Record<string, { handle?: string }>,
) {
  const names = new Map<string, string | null>();
  let longest = 0;
  for (const [id, display] of Object.entries(users)) {
    for (const name of [display, profiles?.[id]?.handle]) {
      if (!name || name === id) continue;
      const key = name.toLowerCase();
      longest = Math.max(longest, name.length);
      names.set(key, names.has(key) && names.get(key) !== id ? null : id);
    }
  }
  const bindings: Binding[] = [];
  const tokens =
    /```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/\S+|<@([UW][A-Z0-9]+)(?:\|[^>]+)?>|(?<![^\s([{“"'!,:;])@/gu;
  const result = text.replace(/\r\n?/g, "\n");
  let output = "",
    offset = 0;
  for (const match of result.matchAll(tokens)) {
    const start = match.index;
    if (start < offset || (!match[1] && match[0] !== "@")) continue;
    let id = match[1],
      end = start + match[0].length;
    if (!id) {
      const tail = result.slice(start + 1, start + 1 + longest);
      for (let size = tail.length; size > 0; size--) {
        const rest = result.slice(start + 1 + size);
        if (/^[\p{L}\p{M}\p{N}_+@-]|^\.[\p{L}\p{N}]/u.test(rest)) continue;
        const found = names.get(tail.slice(0, size).toLowerCase());
        if (found === undefined) continue;
        if (found) {
          id = found;
          end = start + 1 + size;
        }
        break;
      }
    }
    if (!id || !users[id]) continue;
    output += result.slice(offset, start);
    const label = "@" + users[id];
    bindings.push({ start: output.length, label, id });
    output += label;
    offset = end;
  }
  return { text: output + result.slice(offset), bindings };
}

export function emojiAt(text: string, caret: number) {
  const prefix = text.slice(0, caret);
  const match = /(?:^|[\s([{“"'!,;]):([\w+-]+)$/.exec(prefix);
  if (!match || (prefix.match(/`/g)?.length ?? 0) % 2) return null;
  const suffix = /^[\w+-]*:?/.exec(text.slice(caret))![0];
  return {
    start: caret - match[1].length - 1,
    end: caret + suffix.length,
    term: match[1].toLowerCase(),
  };
}

export function matchingEmoji(names: string[], term: string) {
  const groups: string[][] = [[], [], [], []];
  for (const id of names) {
    const name = id.toLowerCase();
    if (name === term) groups[0].push(id);
    else if (name.startsWith(term)) groups[1].push(id);
    else if (name.includes(term)) groups[2].push(id);
    else if (term === "like" && name === "+1") groups[0].push(id);
    else if (term.length >= 3) {
      let i = 0;
      for (const ch of name) if (ch === term[i] && ++i === term.length) break;
      if (i === term.length) groups[3].push(id);
    }
  }
  return groups.flat();
}
