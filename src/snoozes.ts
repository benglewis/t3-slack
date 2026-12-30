import { useState, useEffect, useMemo } from "react";
import { partitionReminders, type Reminder } from "./inbox";

function read(key: string): Record<string, Reminder> {
  return JSON.parse(localStorage.getItem(key) ?? "{}");
}
export function useSnoozes(account: string) {
  const key = account + ":snoozes";
  const [version, tick] = useState(0);
  const saved = useMemo(() => read(key), [key, version]);
  const { sleeping, due } = useMemo(() => partitionReminders(saved, Date.now()), [saved]);
  const next = sleeping[0]?.[1].until;
  useEffect(() => {
    function update() {
      tick((v) => v + 1);
    }
    function changed(event: StorageEvent) {
      if (event.key === key || !event.key) update();
    }
    const timer =
      next === undefined
        ? undefined
        : setTimeout(update, Math.min(2147483647, Math.max(0, next - Date.now())));
    window.addEventListener("storage", changed);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", changed);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [key, next, version]);
  function change(id: string, value?: Reminder) {
    const entries = read(key);
    if (value) entries[id] = value;
    else delete entries[id];
    localStorage.setItem(key, JSON.stringify(entries));
    tick((v) => v + 1);
  }
  return { saved, sleeping, due, change };
}
