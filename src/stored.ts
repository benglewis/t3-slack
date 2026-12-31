import { useCallback, useMemo, useSyncExternalStore } from "react";

export function useStored<T>(key: string, initial: () => T) {
  const subscribe = useCallback(
    (notify: () => void) => {
      function change(event: StorageEvent) {
        if (!event.key || event.key === key) notify();
      }
      window.addEventListener("storage", change);
      return () => window.removeEventListener("storage", change);
    },
    [key],
  );
  const raw = useSyncExternalStore(
    subscribe,
    () => (key ? localStorage.getItem(key) : null),
    () => null,
  );
  function parse(text: string | null): T {
    if (text)
      try {
        return JSON.parse(text);
      } catch {}
    return initial();
  }
  const value = useMemo(() => parse(raw), [raw, key]);
  function update(fn: (current: T) => T) {
    if (!key) return;
    const before = localStorage.getItem(key);
    const after = JSON.stringify(fn(parse(before)));
    if (after === before) return;
    localStorage.setItem(key, after);
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }
  return [value, update] as const;
}
