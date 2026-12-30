import { useState } from "react";
export function Avatar({ name, url, size = 24 }: { name: string; url?: string; size?: number }) {
  const [failed, fail] = useState("");
  return (
    <span
      aria-hidden="true"
      className="sl-avatar"
      style={{ width: size, height: size, fontSize: size * 0.45 }}
    >
      {url && url !== failed && avatarUrl(url) ? (
        <img
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          src={url}
          alt=""
          onError={() => fail(url)}
        />
      ) : (
        initials(name)
      )}
    </span>
  );
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
}
export function avatarUrl(url?: string) {
  return url &&
    /^https:\/\/(?:avatars\.slack-edge\.com|secure\.gravatar\.com|ca\.slack-edge\.com)\//i.test(url)
    ? url
    : undefined;
}
export function mentionAvatar(name: string, url?: string) {
  const node = document.createElement("span");
  node.className = "sl-avatar sl-inline-avatar";
  node.setAttribute("aria-hidden", "true");
  node.contentEditable = "false";
  const fallback = () => {
    node.textContent = initials(name);
  };
  const src = avatarUrl(url);
  if (src) {
    const image = document.createElement("img");
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.onerror = fallback;
    image.src = src;
    node.append(image);
  } else fallback();
  return node;
}
