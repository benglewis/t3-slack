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
