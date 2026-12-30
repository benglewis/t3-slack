import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { vault } from "./sync.mjs";

const interval = 300000;
export function browserStore(dir, token) {
  return vault(join(dir, "browser-state"), token);
}
export async function launchProfile(dir, headless) {
  const { chromium } = createRequire(join(dir, "service.mjs"))("playwright-core");
  const profile = join(dir, "slack-chrome");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const canary = process.platform === "darwin" && !existsSync("/Applications/Google Chrome.app");
  const env = Object.fromEntries(
    [
      "HOME",
      "PATH",
      "TMPDIR",
      "LANG",
      "DISPLAY",
      "WAYLAND_DISPLAY",
      "XDG_RUNTIME_DIR",
      "DBUS_SESSION_BUS_ADDRESS",
      "XAUTHORITY",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  return chromium.launchPersistentContext(profile, {
    channel: canary ? "chrome-canary" : "chrome",
    headless,
    env,
    chromiumSandbox: true,
    acceptDownloads: false,
    timeout: 20000,
  });
}
export function activityURL(team) {
  if (!/^T[A-Z0-9]+$/.test(team)) throw Error("Invalid workspace");
  return "https://app.slack.com/client/" + team + "/activity";
}
export function permalink(href, host) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return;
  }
  if (url.origin !== "https://" + host) return;
  const m = /^\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})\/?$/.exec(url.pathname);
  if (!m || url.searchParams.getAll("thread_ts").length !== 1) return;
  const root = url.searchParams.get("thread_ts");
  if (!/^\d{10}\.\d{6}$/.test(root)) return;
  return { channel: m[1], root, ts: m[2] + "." + m[3] };
}

export function exactMatch(rows, config, item) {
  const matches = [];
  for (const [index, links] of rows.entries()) {
    const refs = links.map((h) => permalink(h, config.host)).filter(Boolean);
    if (!refs.some((r) => r.channel === item.channel && r.root === item.root)) continue;
    if (
      links.length !== 1 ||
      !refs.every((r) => r.channel === item.channel && r.root === item.root && r.ts === item.ts)
    )
      return -1;
    matches.push(index);
  }
  return matches.length === 1 ? matches[0] : -1;
}

const rowSelector =
  '[role="listitem"],[role="row"],[data-qa="activity_item"],[data-qa="activity-item"]';
const timestampSelector =
  'a.c-timestamp,a[data-qa="message_timestamp"],a[data-qa="timestamp"],a:has(time)';
export async function markNotification(page, config, item, enabled) {
  const rows = page.locator(rowSelector).filter({ visible: true });
  const links = () =>
    rows.evaluateAll((nodes) =>
      nodes
        .slice(0, 201)
        .map((node) => Array.from(node.querySelectorAll('a[href*="/archives/"]'), (a) => a.href)),
    );
  const safe = () => enabled() && page.url().split(/[?#]/)[0] === activityURL(config.team);
  if (!safe()) return false;
  const snapshot = await links();
  if (snapshot.length > 200) return false;
  const idx = exactMatch(snapshot, config, item);
  if (idx < 0) return false;
  const row = rows.nth(idx);
  await row.hover({ timeout: 1500 });
  const button = row.getByRole("button", { name: /^mark as read(?:\s*\(R\))?$/i });
  if ((await button.count()) !== 1 || !(await button.isVisible())) return false;
  const handle = await button.elementHandle({ timeout: 1000 });
  if (exactMatch(await links(), config, item) !== idx || !safe()) return false;
  const href = snapshot[idx].find((h) => permalink(h, config.host)?.ts === item.ts);
  const clicked = await handle.evaluate(
    (el, { href, rowSelector, timestampSelector, activity }) => {
      const row = el.closest(rowSelector);
      const links = row?.querySelectorAll('a[href*="/archives/"]');
      if (
        location.origin + location.pathname !== activity ||
        !el.isConnected ||
        el.disabled ||
        !/^mark as read(?:\s*\(R\))?$/i.test(
          el.getAttribute("aria-label") || el.innerText.trim(),
        ) ||
        links?.length !== 1 ||
        !links[0].matches(timestampSelector) ||
        !links[0].getClientRects().length ||
        links[0].href !== href
      )
        return false;
      el.click();
      return true;
    },
    { href, rowSelector, timestampSelector, activity: activityURL(config.team) },
  );
  if (clicked) await button.waitFor({ state: "hidden", timeout: 2500 }).catch(() => {});
  return clicked;
}

export function browserWorker(dir, store, launch = launchProfile, now = Date.now) {
  let busy = false;
  function enqueue(identity, item, cancel = false) {
    const cfg = store.read("config");
    if (!cfg || cfg.team !== identity.team || cfg.viewer !== identity.viewer) return false;
    const queue = store.read("queue") ?? [];
    const keep = queue.filter((q) => q.channel !== item.channel || q.root !== item.root);
    store.write("queue", cancel ? keep : [...keep, { ...item, at: now() }].slice(-100));
    return true;
  }
  async function run(currentReply = () => true) {
    if (busy) return;
    const cfg = store.read("config");
    const queue = store.read("queue") ?? [];
    if (!cfg || !queue.length || store.read("status")?.paused) return;
    const enabled = () => store.read("config")?.id === cfg.id;
    busy = true;
    let context, timer;
    const status = { at: now(), clicked: 0, skipped: 0 };
    try {
      context = await launch(dir, true);
      timer = setTimeout(() => void context.close().catch(() => {}), 45000);
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(activityURL(cfg.team), { waitUntil: "domcontentloaded", timeout: 20000 });
      await page
        .locator(rowSelector + ',input[type="email"]')
        .first()
        .waitFor({ timeout: 12000 })
        .catch(() => {});
      if (
        page.url().split(/[?#]/)[0] !== activityURL(cfg.team) ||
        (await page.locator('input[type="email"]').first().isVisible())
      ) {
        status.paused = true;
        return;
      }
      for (const item of queue.slice(0, 10)) {
        if (!enabled()) break;
        const fresh = () =>
          enabled() &&
          currentReply(item) &&
          (store.read("queue") ?? []).some(
            (q) =>
              q.at === item.at &&
              q.channel === item.channel &&
              q.root === item.root &&
              q.ts === item.ts,
          );
        const expired = now() - item.at > 86400000;
        const clicked =
          !expired && (await markNotification(page, cfg, item, fresh).catch(() => false));
        if (!enabled()) break;
        if (clicked) status.clicked++;
        else status.skipped++;
        const latest = store.read("queue") ?? [];
        const i = latest.findIndex(
          (q) =>
            q.at === item.at &&
            q.root === item.root &&
            q.channel === item.channel &&
            q.ts === item.ts,
        );
        if (i < 0) continue;
        latest.splice(i, 1);
        if (!clicked && !expired && (item.tries ?? 0) < 2)
          latest.push({ ...item, tries: (item.tries ?? 0) + 1 });
        store.write("queue", latest);
      }
    } catch {
      status.paused = true;
    } finally {
      clearTimeout(timer);
      await context?.close().catch(() => {});
      busy = false;
      if (enabled()) store.write("status", status);
    }
  }
  return {
    enqueue,
    run,
    start(currentReply) {
      setInterval(() => void run(currentReply).catch(() => {}), interval).unref();
    },
  };
}
