import { vault, openSocket } from "./sync.mjs";
import * as fs from "node:fs";
import * as path from "node:path";
import * as net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  browserStore,
  launchProfile,
  activityURL,
  isActivity,
  workspaceRoute,
} from "./browser-sync.mjs";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { start, slackClient } from "./server.mjs";

const label = "com.benglewis.t3-slack";
const unit = "t3-slack.service";
const xml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const quote = (s) =>
  '"' +
  s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$") +
  '"';

export function config(platform, home, node, configHome) {
  if (!["darwin", "linux"].includes(platform)) throw Error("Requires macOS or Linux.");
  const mac = platform === "darwin";
  const dir = path.join(home, ".local/share/t3-slack");
  const socket = path.join(dir, "pair.sock");
  if (Buffer.byteLength(socket) > 103) throw Error("Home path too long for the pairing socket.");
  const file = mac
    ? path.join(home, "Library/LaunchAgents", label + ".plist")
    : path.join(configHome || path.join(home, ".config"), "systemd/user", unit);
  const args = [node, path.join(dir, "service.mjs"), "run"];
  if (args.some((s) => /[\r\n]/.test(s))) throw Error("Unsupported path.");
  const definition = mac
    ? `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map((s) => "<string>" + xml(s) + "</string>").join("")}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
</dict></plist>
`
    : `[Unit]
Description=Slack companion for Side Inbox
After=graphical-session.target

[Service]
ExecStart=${args.map(quote).join(" ")}
Restart=on-failure
RestartSec=30
UMask=0077

[Install]
WantedBy=default.target
`;
  return { mac, dir, file, socket, definition };
}

export function secretCommand({ mac, dir }, action) {
  if (mac) return [path.join(dir, "keychain"), action];
  const verb = { store: "store", read: "lookup", forget: "clear" }[action];
  return [
    "secret-tool",
    verb,
    ...(action === "store" ? ["--label=Side Inbox Slack user token"] : []),
    "service",
    label,
    "account",
    "slack-user",
  ];
}

export function secret(cfg, action, run = spawnSync) {
  let input;
  if (action === "store") {
    const prompt = run(
      "/bin/bash",
      ["-c", 'IFS= read -rs -p "Slack user token: " value && printf "%s" "$value"'],
      {
        stdio: ["inherit", "pipe", "inherit"],
      },
    );
    console.error("");
    input = prompt.stdout;
    if (prompt.status !== 0 || !/^xoxp-\S+$/.test(input?.toString() || ""))
      throw Error("Expected a Slack user token starting with xoxp-.");
  }
  const [cmd, ...args] = secretCommand(cfg, action);
  const result = run(cmd, args, { input, encoding: "utf8" });
  if (result.status !== 0)
    throw Error(
      "Cannot " + action + " Slack token. Check the secret store is installed and unlocked.",
    );
  if (action === "read") return result.stdout.trim();
}

function command(cmd, ...args) {
  const result = spawnSync(cmd, args, { stdio: "inherit" });
  if (result.status !== 0) throw Error(cmd + " failed. Check your user session and dependencies.");
}

function connectPairingSocket(path) {
  return new Promise((resolve, reject) => {
    const client = net.connect(path);
    client.once("error", reject);
    client.once("connect", () => {
      client.off("error", reject);
      resolve(client);
    });
  });
}

export async function waitForPairing(path, connect = connectPairingSocket, pause = delay) {
  // launchd and systemd can return before the companion binds its socket.
  for (let attempt = 0; ; attempt++) {
    try {
      return await connect(path);
    } catch (error) {
      if (attempt >= 40 || !["ENOENT", "ECONNREFUSED"].includes(error.code)) {
        throw Error(
          "Pairing unavailable. Run node service.mjs status and check that the secret store is unlocked.",
        );
      }
      await pause(250);
    }
  }
}

async function main(action) {
  process.umask(0o077);
  const cfg = config(
    process.platform,
    os.homedir(),
    fs.realpathSync(process.execPath),
    process.env.XDG_CONFIG_HOME,
  );
  const { mac, dir, file, socket, definition } = cfg;
  const domain = "gui/" + process.getuid();
  const target = domain + "/" + label;
  const ctl = (...args) => command("systemctl", "--user", ...args);
  const loaded = () => spawnSync("launchctl", ["print", target], { stdio: "ignore" }).status === 0;
  const stop = () => {
    if (!mac) ctl("stop", unit);
    else if (loaded()) command("launchctl", "bootout", target);
  };
  const launch = () => {
    if (mac) {
      if (!loaded()) command("launchctl", "bootstrap", domain, file);
      else command("launchctl", "kickstart", "-k", target);
    } else ctl("restart", unit);
  };

  if (action === "install" || action === "update") {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid())
      throw Error("Expected an owned installation directory.");
    fs.chmodSync(dir, 0o700);
    if (mac && !fs.existsSync(path.join(dir, "keychain"))) {
      command(
        "/usr/bin/swiftc",
        "-j",
        "1",
        path.join(import.meta.dirname, "Keychain.swift"),
        "-o",
        path.join(dir, "keychain"),
      );
    }
    if (action === "install") secret(cfg, "store");
    else if (!fs.existsSync(file)) throw Error("Run install first.");
    for (const name of [
      "service.mjs",
      "server.mjs",
      "sessions.mjs",
      "sync.mjs",
      "browser-sync.mjs",
    ]) {
      fs.copyFileSync(path.join(import.meta.dirname, name), path.join(dir, name));
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, definition, { mode: 0o600 });
    if (!mac) {
      ctl("daemon-reload");
      ctl("enable", unit);
    }
    launch();
    console.log("Service configured. Run node service.mjs pair to get a pairing code.");
    return;
  }
  switch (action) {
    case "browser-status":
    case "browser-off":
    case "browser-login": {
      if (!fs.existsSync(file)) throw Error("Install the companion first.");
      const token = secret(cfg, "read");
      const store = browserStore(dir, token);
      if (action === "browser-status") {
        console.log({
          enabled: !!store.read("config"),
          pending: store.read("queue")?.length ?? 0,
          lastPass: store.read("status"),
        });
        break;
      }
      if (action === "browser-off") {
        for (const k of ["config", "queue", "status"]) store.remove(k);
        console.log("Browser sync disabled. The dedicated profile remains signed in.");
        break;
      }
      if (!process.stdin.isTTY) throw Error("Run browser-login in an interactive terminal.");
      const auth = await slackClient(token)("auth.test");
      const host = new URL(auth.url).hostname;
      if (!/^[a-z0-9-]+\.slack\.com$/i.test(host)) throw Error("Unsupported Slack workspace URL.");
      const url = activityURL(auth.team_id);
      store.remove("config");
      command(
        "npm",
        "install",
        "--prefix",
        dir,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-save",
        "playwright-core@1.64.1",
      );
      const context = await launchProfile(dir, false);
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          while (true) {
            const answer = await rl.question(
              "Sign in as " +
                auth.user +
                " at " +
                host +
                ", select Activity in that workspace, then type enable to start periodic sync: ",
            );
            if (answer.trim() !== "enable") return;
            const pages = context
              .pages()
              .filter((p) => workspaceRoute(p.url(), auth.team_id) !== null);
            if (
              (
                await Promise.all(pages.map((p) => isActivity(p, auth.team_id).catch(() => false)))
              ).some(Boolean)
            )
              break;
            console.error(
              pages.length
                ? "Workspace verified. Click Activity in Slack’s left sidebar, wait until it loads and retry."
                : "No matching workspace in this Chrome window. Open the requested workspace in the browser and retry.",
            );
          }
        } finally {
          rl.close();
        }
      } finally {
        await context.close();
      }
      store.remove("status");
      store.write("config", { id: randomUUID(), team: auth.team_id, viewer: auth.user_id, host });
      console.log("Browser sync enabled for newly settled discussions.");
      break;
    }
    case "run":
      start(secret(cfg, "read"), (code) => {
        fs.rmSync(socket, { force: true });
        net
          .createServer((client) => {
            client.on("error", () => {});
            client.end(code + "\n");
          })
          .listen(socket);
      });
      break;
    case "pair":
      (await waitForPairing(socket))
        .on("error", () => {
          console.error("Pairing interrupted. Run node service.mjs pair again.");
          process.exitCode = 1;
        })
        .pipe(process.stdout);
      break;
    case "restart":
      launch();
      break;
    case "stop":
      stop();
      break;
    case "status":
      if (mac) command("launchctl", "list", label);
      else ctl("status", "--no-pager", unit);
      break;
    case "socket":
    case "socket-off": {
      if (!fs.existsSync(file)) throw Error("Run install first.");
      const store = vault(path.join(dir, "socket"), secret(cfg, "read"));
      if (action === "socket") {
        const prompt = spawnSync(
          "/bin/bash",
          ["-c", 'IFS= read -rs -p "Slack app-level token: " value && printf "%s" "$value"'],
          { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" },
        );
        console.error("");
        if (prompt.status !== 0 || !/^xapp-\S+$/.test(prompt.stdout))
          throw Error("Expected an xapp- app-level token.");
        await openSocket(prompt.stdout);
        store.write("app", prompt.stdout);
      } else store.remove("app");
      launch();
      break;
    }
    case "token":
      if (!fs.existsSync(file)) throw Error("Run install first.");
      secret(cfg, "store");
      launch();
      break;
    case "uninstall":
      if (fs.existsSync(file)) {
        if (mac) stop();
        else ctl("disable", "--now", unit);
        fs.unlinkSync(file);
        if (!mac) ctl("daemon-reload");
      }
      for (const name of ["cache", "socket", "browser-state"])
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      if (process.argv[3] === "--forget") {
        secret(cfg, "forget");
        fs.rmSync(path.join(dir, "slack-chrome"), { recursive: true, force: true });
        fs.rmSync(path.join(dir, "drafts"), { recursive: true, force: true });
      }
      for (const name of [
        "keychain",
        "service.mjs",
        "server.mjs",
        "sessions.mjs",
        "sync.mjs",
        "browser-sync.mjs",
        "devices.json",
        "pair.sock",
      ]) {
        fs.rmSync(path.join(dir, name), { force: true });
      }
      break;
    default:
      throw Error(
        "Usage: node service.mjs install|update|browser-login|browser-status|browser-off|pair|status|stop|restart|token|socket|socket-off|uninstall [--forget]",
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
