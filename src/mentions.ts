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
