import { useState } from "react";
export function Avatar({ name, url, size = 24 }: { name: string; url?: string; size?: number }) {
  const [failed, fail] = useState("");
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="sl-avatar"
      style={{ width: size, height: size, fontSize: size * 0.45 }}
    >
      {url &&
      url !== failed &&
      /^https:\/\/(?:avatars\.slack-edge\.com|secure\.gravatar\.com|ca\.slack-edge\.com)\//i.test(
        url,
      ) ? (
        <img
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          src={url}
          alt=""
          onError={() => fail(url)}
        />
      ) : (
        initials
      )}
    </span>
  );
}
