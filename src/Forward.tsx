import { useId, useState, useRef, useEffect, useMemo } from "react";
import { Action } from "./SlackNative";
import { destinations, type Destination } from "./inbox";

export function Forward({
  rooms,
  busy,
  send,
}: {
  rooms: Destination[];
  busy: boolean;
  send: (id: string, note: string) => void;
}) {
  const id = useId();
  const [note, setNote] = useState("");
  const [query, type] = useState("");
  const [selected, select] = useState<Destination>();
  const [active, highlight] = useState(0);
  const [limit, show] = useState(50);
  const current = useRef<HTMLButtonElement>(null);
  const matches = useMemo(() => destinations(rooms, query), [rooms, query]);
  const index = Math.min(active, matches.length - 1);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [index, query, selected]);
  function choose(room: Destination) {
    select(room);
    type((room.direct ? "@" : "#") + room.name);
  }
  const ready = selected && !busy && rooms.some((r) => r.id === selected.id);
  function submit() {
    if (ready) send(selected.id, note.trim());
  }
  return (
    <div className="sl-menu sl-forward">
      <div style={{ display: "flex", gap: 6 }}>
        <input
          autoFocus
          role="combobox"
          aria-label="Forward to"
          placeholder="Find a channel or person"
          aria-autocomplete="list"
          aria-expanded={!selected}
          aria-controls={selected ? undefined : id}
          aria-activedescendant={!selected && index >= 0 ? id + "-" + index : undefined}
          value={query}
          disabled={busy}
          onChange={(e) => {
            type(e.target.value);
            select(undefined);
            highlight(0);
            show(50);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Enter"].includes(e.key))
              return;
            e.preventDefault();
            e.stopPropagation();
            if (selected || index < 0) return;
            if (e.key === "Enter") {
              choose(matches[index]);
              return;
            }
            const next = Math.max(
              0,
              Math.min(matches.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)),
            );
            highlight(next);
            show((n) => Math.max(n, next + 1));
          }}
        />
        <Action label="Send" disabled={!ready} onClick={submit} />
      </div>
      {selected && (
        <textarea
          autoFocus
          dir="auto"
          className="w-full resize-y rounded-lg border border-border px-3 py-2 text-base"
          aria-label="Add a message"
          placeholder="Add a message (optional)"
          rows={3}
          disabled={busy}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              submit();
            }
          }}
        />
      )}
      {!selected && (
        <div
          className="sl-menu-scroll"
          id={id}
          role="listbox"
          aria-label="Destinations"
          onScroll={(e) => {
            const list = e.currentTarget;
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 80) show((n) => n + 50);
          }}
        >
          {matches.slice(0, limit).map((room, i) => (
            <button
              type="button"
              key={room.id}
              id={id + "-" + i}
              role="option"
              tabIndex={-1}
              ref={i === index ? current : null}
              aria-selected={index === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(room)}
            >
              {room.direct ? "@" : "#"}
              {room.name} <span>{room.id}</span>
            </button>
          ))}
        </div>
      )}
      {!selected && !matches.length && <p role="status">No matching conversations</p>}
    </div>
  );
}
