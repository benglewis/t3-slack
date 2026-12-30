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
  unread: boolean;
}

export interface Conversation {
  direct: boolean;
  messages: readonly Activity[];
}

export function inPane(
  row: Conversation,
  pane: Pane,
  preferences: Preferences,
  viewer: string,
  vips: ReadonlySet<string>,
): boolean {
  const { visible, filter } = preferences[pane];
  const unread = row.messages.some((message) => message.unread);
  if (!visible || !row.messages.length || unread !== (pane === "regular")) return false;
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
