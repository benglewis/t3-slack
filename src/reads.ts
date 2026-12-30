import { useEffect, useEffectEvent, useMemo, useState } from "react";
import {
  readKey,
  readPlan,
  updateMark,
  settleMessages,
  type Snapshot,
  type Marks,
} from "./readState";

function load(key: string): Marks {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function useReads(
  snapshot: Snapshot | null,
  api: (method: string, params: object) => Promise<unknown>,
) {
  const key = snapshot ? readKey(snapshot) : "";
  const [account, setAccount] = useState(() => ({ key, marks: load(key) }));
  const [syncError, setError] = useState<string | null>(null);
  if (account.key !== key) setAccount({ key, marks: load(key) });
  const { marks } = account;
  const plan = useMemo(() => readPlan(snapshot, marks), [snapshot, marks]);
  const sync = useEffectEvent(() => {
    return { api, plan };
  });

  useEffect(() => {
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(marks));
    } catch {
      setError("Slack read marks couldn't be saved on this device.");
    }
  }, [key, marks]);

  useEffect(() => {
    if (!key) return;
    const sent = new Map<string, string>();
    const busy = new Set<string>();
    const timer = setInterval(() => {
      const { api, plan } = sync();
      for (const [channel, ts] of plan.advance) {
        if (busy.has(channel) || Number(sent.get(channel) ?? 0) >= Number(ts)) continue;
        busy.add(channel);
        void api("conversations.mark", { channel, ts })
          .then(
            () => {
              sent.set(channel, ts);
              setError(null);
            },
            () => {
              setError("Slack read sync failed. Retrying automatically.");
            },
          )
          .finally(() => {
            busy.delete(channel);
          });
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [key]);

  return {
    unread: (id: string, ts: string) => plan.unread.get(id)?.has(ts) ?? false,
    settle(id: string, messages: readonly { ts: string }[]) {
      setAccount((current) =>
        current.key === key ? { key, marks: settleMessages(current.marks, id, messages) } : current,
      );
    },
    mark(id: string, ts: string, value: "seen" | "unread") {
      setAccount((current) =>
        current.key === key ? { key, marks: updateMark(current.marks, id, ts, value) } : current,
      );
    },
    syncError,
  };
}
