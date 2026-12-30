type Message = { subtype?: string; ts: string; user?: string; thread_ts?: string };
export type Snapshot = {
  team: string;
  viewer: string;
  channels: {
    id: string;
    direct: boolean;
    last_read: string;
    messages: Message[];
    complete: boolean;
  }[];
};
export type Marks = Record<string, Record<string, "seen" | "unread">>;

export function readKey({ team, viewer }: Snapshot) {
  return `slack.reads.v1:${team}:${viewer}`;
}

export function updateMark(marks: Marks, id: string, ts: string, value: "seen" | "unread"): Marks {
  if (marks[id]?.[ts] === value) return marks;
  return { ...marks, [id]: { ...marks[id], [ts]: value } };
}

// Compare Slack's fixed-width fractional seconds without floating-point rounding.
function after(ts: string, cursor: string) {
  const [seconds, fraction = ""] = ts.split(".");
  const [base, remainder = ""] = cursor.split(".");
  return (
    Number(seconds) > Number(base) ||
    (Number(seconds) === Number(base) && fraction.padEnd(6, "0") > remainder.padEnd(6, "0"))
  );
}

export function readPlan(snapshot: Snapshot | null, marks: Marks) {
  const unread = new Map<string, Set<string>>();
  const advance = new Map<string, string>();
  for (const channel of snapshot?.channels ?? []) {
    const { id, last_read, direct } = channel;
    const messages = [...channel.messages].sort((a, b) =>
      after(a.ts, b.ts) ? 1 : a.ts === b.ts ? 0 : -1,
    );
    const pending = new Set<string>();
    const group = (message: Message) => (direct ? id : (message.thread_ts ?? message.ts));
    const known = Number(last_read) > 0;
    const unseen = new Set<string>();
    const candidates = messages.filter(
      ({ user, ts, subtype }) =>
        marks[id]?.[ts] === "unread" ||
        (known &&
          !subtype?.endsWith("_unread_ignore") &&
          user !== snapshot?.viewer &&
          after(ts, last_read)),
    );
    for (const message of candidates) {
      if (marks[id]?.[message.ts] !== "seen") {
        pending.add(group(message));
        unseen.add(message.ts);
      }
    }
    const remaining = new Set(candidates.filter((m) => pending.has(group(m))).map((m) => m.ts));
    unread.set(id, unseen);
    if (!channel.complete || !known) continue;
    // Slack's cursor spans every post in the channel, including hidden rows.
    for (const { ts, thread_ts } of messages) {
      if (remaining.has(ts)) break;
      if (after(ts, last_read) && (!thread_ts || ts === thread_ts) && marks[id]?.[ts] === "seen") {
        advance.set(id, ts);
      }
    }
  }
  return { unread, advance };
}

export function visibleMessage(
  rect: Pick<DOMRectReadOnly, "width" | "height">,
  intersection: Pick<DOMRectReadOnly, "width" | "height">,
  focused: boolean,
  unobstructed: boolean,
) {
  return (
    focused &&
    unobstructed &&
    rect.height > 0 &&
    rect.width > 0 &&
    intersection.height >= Math.min(80, rect.height * 0.8) &&
    intersection.width >= rect.width * 0.5
  );
}
