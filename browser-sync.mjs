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
export function workspaceRoute(href, team) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const base = new URL(activityURL(team));
  const prefix = "/client/" + team;
  if (
    url.origin !== base.origin ||
    (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/"))
  )
    return null;
  return url.pathname.slice(prefix.length);
}
const selectedActivity =
  '[aria-selected="true"],[aria-current="page"],[aria-current="true"],[aria-pressed="true"]';
const activityName = /^Activity(?:$|[ ,(:])/i;
function activityControl(page) {
  const nav = page.locator(
    'nav,[role="navigation"],[role="tablist"],[data-qa="tab_rail"],[data-qa="workspace_switcher"],[data-qa="app_navigation"]',
  );
  return page
    .getByRole("tab", { name: activityName })
    .or(nav.getByRole("button", { name: activityName }))
    .or(nav.getByRole("link", { name: activityName }))
    .filter({ visible: true });
}
export async function isActivity(page, team) {
  const route = workspaceRoute(page.url(), team);
  if (route === null) return false;
  if (/^\/activity(?:\/|$)/.test(route)) return true;
  return (
    (await activityControl(page).and(page.locator(selectedActivity)).count()) === 1 ||
    (await page
      .locator('main,header,[role="main"],[data-qa="activity_view"]')
      .getByRole("heading", { name: "Activity", exact: true })
      .filter({ visible: true })
      .count()) === 1
  );
}
async function openActivity(page, team) {
  if (await isActivity(page, team)) return true;
  if (workspaceRoute(page.url(), team) === null) return false;
  const control = activityControl(page);
  if ((await control.count()) !== 1) return false;
  await control.click({ timeout: 2500 });
  for (let i = 0; i < 12; i++) {
    if (await isActivity(page, team)) return true;
    await page.waitForTimeout(250);
  }
  return false;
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
  const safe = async () => enabled() && (await isActivity(page, config.team));
  if (!(await safe())) return false;
  const snapshot = await links();
  if (snapshot.length > 200) return false;
  const idx = exactMatch(snapshot, config, item);
  if (idx < 0) return false;
  const row = rows.nth(idx);
  await row.hover({ timeout: 1500 });
  const button = row.getByRole("button", { name: /^mark as read(?:\s*\(R\))?$/i });
  if ((await button.count()) !== 1 || !(await button.isVisible())) return false;
  const activity = page.url();
  const handle = await button.elementHandle({ timeout: 1000 });
  if (exactMatch(await links(), config, item) !== idx || !(await safe())) return false;
  const href = snapshot[idx].find((h) => permalink(h, config.host)?.ts === item.ts);
  const clicked = await handle.evaluate(
    (el, { href, rowSelector, timestampSelector, activity }) => {
      const row = el.closest(rowSelector);
      const links = row?.querySelectorAll('a[href*="/archives/"]');
      if (
        location.href !== activity ||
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
    { href, rowSelector, timestampSelector, activity },
  );
  if (clicked) await button.waitFor({ state: "hidden", timeout: 2500 }).catch(() => {});
  return clicked;
}

export async function approvePreview(page, cfg, item, enabled) {
  const { channel, ts, source } = item;
  const route = "/client/" + cfg.team + "/" + channel;
  const expected = "/archives/" + channel + "/p" + ts.replace(".", "");
  const selector =
    '[data-qa="message_container"],.c-message_kit__message,[data-qa="virtual-list-item"],[role="listitem"]';
  const prompt = /^(show preview|show a preview|share preview|show message preview)$/i;
  const buttons = page.getByRole("button", { name: prompt });
  await buttons
    .first()
    .waitFor({ state: "visible", timeout: 6500 })
    .catch(() => {});
  if (!enabled()) return false;
  const clicked = await buttons.evaluateAll(
    (nodes, { route, expected, source, selector, timestampSelector, host }) => {
      if (location.origin !== "https://app.slack.com" || location.pathname !== route) return false;
      const matches = nodes.filter((button) => {
        if (
          !button.getClientRects().length ||
          button.disabled ||
          button.getAttribute("aria-disabled") === "true"
        )
          return false;
        const row = button.closest(selector);
        if (
          !row ||
          button.closest('[data-qa="block_actions"],.c-message_attachment,.p-block_kit_renderer')
        )
          return false;
        const anchors = Array.from(row.querySelectorAll('a[href*="/archives/"]'));
        if (
          anchors.length !== 2 ||
          !anchors.every((a) => a.getClientRects().length && a.origin === "https://" + host)
        )
          return false;
        return (
          anchors.some((a) => a.matches(timestampSelector) && a.pathname === expected) &&
          anchors.some((a) => !a.matches(timestampSelector) && a.pathname === source)
        );
      });
      if (matches.length !== 1) return false;
      matches[0].click();
      return true;
    },
    { route, expected, source, selector, timestampSelector, host: cfg.host },
  );
  if (clicked) await page.waitForTimeout(1200);
  return clicked;
}

export function browserWorker(dir, store, launch = launchProfile, now = Date.now) {
  let busy = false;
  async function agent(identity, item) {
    const cfg = store.read("config");
    if (!cfg || cfg.team !== identity.team || cfg.viewer !== identity.viewer)
      throw Error("browser_login_required");
    if (busy) throw Error("browser_busy");
    if (
      !/^[CDG][A-Z0-9]+$/.test(item.channel) ||
      [item.root, item.ts].some((v) => v !== undefined && !/^\d{10}\.\d{6}$/.test(v))
    )
      throw Error("invalid_target");
    busy = true;
    let context, timer;
    try {
      context = await launch(dir, true);
      timer = setTimeout(() => void context.close().catch(() => {}), 22000);
      const page = context.pages()[0] ?? (await context.newPage());
      return await agentAction(
        page,
        cfg,
        { ...item, users: identity.users },
        () => store.read("config")?.id === cfg.id,
      );
    } catch {
      throw Error("agent_check_slack");
    } finally {
      clearTimeout(timer);
      await context?.close().catch(() => {});
      busy = false;
    }
  }
  async function share(identity, item) {
    const cfg = store.read("config");
    if (!cfg || cfg.team !== identity.team || cfg.viewer !== identity.viewer)
      throw Error("browser_login_required");
    if (busy) throw Error("browser_busy");
    if (
      item.host !== cfg.host ||
      !/^[CDG][A-Z0-9]+$/.test(item.channel) ||
      !/^\d{10}\.\d{6}$/.test(item.ts) ||
      !/^\/archives\/[CDG][A-Z0-9]+\/p\d{16}$/.test(item.source)
    )
      throw Error("invalid_forward");
    busy = true;
    let context, timer;
    try {
      context = await launch(dir, true);
      timer = setTimeout(() => void context.close().catch(() => {}), 18000);
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto("https://app.slack.com/client/" + cfg.team + "/" + item.channel, {
        waitUntil: "domcontentloaded",
        timeout: 10000,
      });
      return await approvePreview(page, cfg, item, () => store.read("config")?.id === cfg.id);
    } finally {
      clearTimeout(timer);
      await context?.close().catch(() => {});
      busy = false;
    }
  }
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
        (await page.locator('input[type="email"]').first().isVisible()) ||
        !(await openActivity(page, cfg.team))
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
    agent,
    share,
    run,
    start(currentReply) {
      setInterval(() => void run(currentReply).catch(() => {}), interval).unref();
    },
  };
}

export function agentDestination(identity, row, text, root) {
  const agent = (id) =>
    identity.profiles?.[id]?.bot &&
    /^(linear|claude)(?: ai| for slack)?$/i.test(identity.users[id]);
  if (agent(row.user)) return true;
  const ids = Array.from(text.matchAll(/<@([UW][A-Z0-9]+)>/g), (m) => m[1]);
  if (ids.some(agent)) return true;
  if (!root || ids.length) return false;
  return row.messages.some((m) => (m.thread_ts || m.ts) === root && agent(m.user));
}

async function agentAction(page, cfg, item, enabled) {
  const { channel, root, ts, text, users } = item;
  const route = "/" + channel + (root ? "/thread/" + channel + "-" + root : "");
  const valid = () => enabled() && workspaceRoute(page.url(), cfg.team) === route;
  page.setDefaultTimeout(4500);
  await page.goto("https://app.slack.com/client/" + cfg.team + route, {
    waitUntil: "domcontentloaded",
    timeout: 10000,
  });
  const pane = page
    .locator(
      root
        ? '.p-threads_view:visible, [data-qa="thread_view"]:visible'
        : ".p-workspace__primary_view:visible",
    )
    .first();
  const row = (stamp) =>
    pane.locator('[data-qa="message_container"]').filter({
      has: page
        .locator('a[href*="/archives/' + channel + "/p" + stamp.replace(".", "") + '"]')
        .and(page.locator(timestampSelector)),
    });
  if (root) await row(root).waitFor({ state: "visible" });
  if (ts) {
    const cancel = row(ts).getByRole("button", {
      name: /^(cancel|stop generating|stop response|cancel task)$/i,
    });
    await cancel.waitFor({ state: "visible" });
    if (!valid() || (await cancel.count()) !== 1) throw Error("agent_target_mismatch");
    await cancel.click({ timeout: 1500 });
    await cancel.waitFor({ state: "hidden" });
    return true;
  }
  const editor = pane.locator('.ql-editor[contenteditable="true"]:visible');
  await editor.waitFor({ state: "visible" });
  if (
    !valid() ||
    (await editor.count()) !== 1 ||
    (await editor.innerText()).trim() ||
    (await editor.locator("img,[data-member-id],.c-member_slug").count())
  )
    throw Error("agent_draft_or_target");
  await editor.click();
  const chunks = text.split(/(<@[UW][A-Z0-9]+>)/g);
  for (const [index, chunk] of chunks.entries()) {
    if (!chunk) continue;
    if (!valid() || !(await editor.evaluate((el) => el.contains(document.activeElement))))
      throw Error("agent_target_mismatch");
    if (index % 2 === 0) await page.keyboard.insertText(chunk);
    else {
      const id = chunk.slice(2, -1);
      if (!users[id]) throw Error("agent_unknown_mention");
      await page.keyboard.type("@");
      await page.keyboard.insertText(users[id]);
      const option = page
        .locator('[role="option"]:visible, [data-qa="autocomplete_item"]:visible')
        .filter({ has: page.locator('[data-member-id="' + id + '"],[data-user-id="' + id + '"]') });
      await option.click();
      await editor
        .locator('[data-member-id="' + id + '"],[data-user-id="' + id + '"],[data-id="' + id + '"]')
        .first()
        .waitFor({ state: "attached" });
    }
  }
  const send = pane.locator('[data-qa="texty_send_button"]:visible');
  await send.waitFor({ state: "visible" });
  const normalize = (s) => s.replace(/\s+/g, " ").trim();
  if (
    !valid() ||
    (await send.count()) !== 1 ||
    (await pane
      .locator('[data-qa="file_upload_preview"]:visible,.c-files_container__file:visible')
      .count()) ||
    (await pane.locator("input[type=checkbox][name*=broadcast]:checked").count()) ||
    normalize(await editor.innerText()) !==
      normalize(text.replace(/<@([UW][A-Z0-9]+)>/g, (_, id) => "@" + users[id]))
  )
    throw Error("agent_target_mismatch");
  const before = await pane
    .locator(timestampSelector)
    .evaluateAll((nodes) => nodes.map((n) => n.pathname));
  if (!valid()) throw Error("agent_target_mismatch");
  await send.click({ timeout: 1500 });
  const scope = await pane.elementHandle();
  const sent = await page.waitForFunction(
    ({ before, channel, viewer, selector, scope }) => {
      const matches = Array.from(scope.querySelectorAll(selector)).filter(
        (a) =>
          a.pathname?.startsWith("/archives/" + channel + "/p") &&
          !before.includes(a.pathname) &&
          a
            .closest('[data-qa="message_container"]')
            ?.querySelector(
              '[data-message-sender="' +
                viewer +
                '"], [data-qa="message_sender"][data-member-id="' +
                viewer +
                '"]',
            ),
      );
      const digits = matches.length === 1 && matches[0].pathname.split("/p").at(-1);
      return digits && /^\d{16}$/.test(digits)
        ? digits.slice(0, 10) + "." + digits.slice(10)
        : null;
    },
    { before, channel, viewer: cfg.viewer, selector: timestampSelector, scope },
    { timeout: 5000 },
  );
  return sent.jsonValue();
}
