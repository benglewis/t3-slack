import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  readKey,
  readPlan,
  updateMark,
  visibleMessage,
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

type Target = { id: string; ts: string; element: HTMLElement };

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
  const targets = useMemo(() => new Map<string, Target>(), [key]);
  const byElement = useMemo(() => new WeakMap<HTMLElement, Target>(), [key]);
  const suppressed = useMemo(() => new WeakSet<HTMLElement>(), [key]);
  const observer = useRef<IntersectionObserver | null>(null);
  const sent = useMemo(() => new Map<string, string>(), [key]);
  const busy = useMemo(() => new Set<string>(), [key]);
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
  }, [key, sent, busy]);

  const observe = useCallback(
    (id: string, element: HTMLElement | null, ts: string) => {
      const name = id + ":" + ts;
      const previous = targets.get(name);
      if (previous) {
        observer.current?.unobserve(previous.element);
        byElement.delete(previous.element);
      }
      if (!element) {
        targets.delete(name);
        return;
      }
      const target = { id, ts, element };
      targets.set(name, target);
      byElement.set(element, target);
      observer.current?.observe(element);
    },
    [targets, byElement],
  );

  const markUnread = useCallback(
    (id: string, ts: string) => {
      const target = targets.get(id + ":" + ts);
      if (target) suppressed.add(target.element);
      setAccount((current) => ({ key, marks: updateMark(current.marks, id, ts, "unread") }));
    },
    [key, targets, suppressed],
  );

  useEffect(() => {
    if (!key) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible: Target[] = [];
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          if (!entry.isIntersecting) {
            suppressed.delete(element);
            continue;
          }
          if (suppressed.has(element) || !element.isConnected) continue;
          const rect = entry.intersectionRect;
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          if (
            !visibleMessage(
              entry.boundingClientRect,
              rect,
              document.visibilityState === "visible" && document.hasFocus(),
              !!hit && element.contains(hit),
            )
          )
            continue;
          const target = byElement.get(element);
          if (target) visible.push(target);
        }
        if (visible.length)
          setAccount((current) => {
            if (current.key !== key) return current;
            let next = current.marks;
            for (const { id, ts } of visible) next = updateMark(next, id, ts, "seen");
            return next === current.marks ? current : { key, marks: next };
          });
      },
      { threshold: [0, 0.01, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1] },
    );
    observer.current = io;
    function recheck() {
      io.disconnect();
      for (const { element } of targets.values()) io.observe(element);
    }
    recheck();
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      io.disconnect();
      observer.current = null;
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [key, targets, suppressed, byElement]);

  return {
    unread: (id: string, ts: string) => plan.unread.get(id)?.has(ts) ?? false,
    observe,
    markUnread,
    syncError,
  };
}
