import { useState, useRef, useEffect, type ReactNode } from "react";
import { Avatar } from "./Avatar";
import { Action, ProfileTrigger } from "./SlackNative";
export type Profile = {
  title?: string;
  zone?: string;
  status?: string;
  emoji?: string;
  expires?: number;
};
function localTime(zone?: string) {
  if (!zone) return;
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: zone,
      timeZoneName: "short",
    }).format(new Date());
  } catch {
    return;
  }
}
export function Author({
  name,
  size,
  id,
  url,
  profile,
  lookup,
  vip,
  toggle,
  emoji,
}: {
  name: string;
  size: number;
  id?: string;
  url?: string;
  profile?: Profile;
  lookup: (id: string) => Promise<string | undefined>;
  vip: boolean;
  toggle: () => void;
  emoji: (name: string) => ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [state, set] = useState<string>();
  const [, tick] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || !id) return;
    let timer: ReturnType<typeof setInterval> | undefined,
      visible = false;
    function check() {
      if (!visible || document.hidden) return;
      tick((n) => n + 1);
      void lookup(id!)
        .then((result) => {
          if (visible) set(result);
        })
        .catch(() => {
          if (visible) set(undefined);
        });
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      clearInterval(timer);
      if (visible) {
        check();
        timer = setInterval(check, 60000);
      }
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", check);
    return () => {
      visible = false;
      observer.disconnect();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [lookup, id]);
  const time = localTime(profile?.zone);
  const show = !profile?.expires || profile.expires * 1000 > Date.now();
  const label = (
    <span className="sl-profile">
      <strong>{name}</strong>
      {profile?.title && <span>{profile.title}</span>}
      {time && <span>{time} local time</span>}
      {state && <span>{state === "active" ? "Active" : "Away"}</span>}
      {show && (profile?.status || profile?.emoji) && (
        <span>
          {profile?.emoji && emoji(profile.emoji.replace(/^:|:$/g, ""))} {profile?.status}
        </span>
      )}
    </span>
  );
  return (
    <span className="sl-author" ref={ref}>
      <ProfileTrigger label={label} name={name}>
        <span className="sl-portrait">
          <Avatar size={size} name={name} url={url} />
          {state && <span aria-label={state} className="sl-presence" data-state={state} />}
        </span>
        <strong>{name}</strong>
      </ProfileTrigger>
      {id && (
        <span className="sl-vip">
          <Action label="Toggle VIP" aria-pressed={vip} onClick={toggle} />
        </span>
      )}
    </span>
  );
}
