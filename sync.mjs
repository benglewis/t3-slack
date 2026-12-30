import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export function vault(dir, token) {
  const key = hkdfSync("sha256", token, "", "t3-slack-local-v1", 32);
  const file = (name) => join(dir, createHmac("sha256", key).update(name).digest("hex"));
  return {
    read(name) {
      try {
        const bytes = readFileSync(file(name));
        const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        cipher.setAAD(Buffer.from(name));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(
          Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString(),
        );
      } catch {
        return undefined;
      }
    },
    write(name, value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(name));
      const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      const target = file(name);
      const temp = target + "." + randomBytes(8).toString("hex");
      writeFileSync(temp, Buffer.concat([iv, cipher.getAuthTag(), data]), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temp, target);
    },
    prune(names) {
      const keep = new Set(names.map(file));
      let files;
      try {
        files = readdirSync(dir);
      } catch {
        return;
      }
      for (const id of files)
        if (/^[a-f0-9]{64}$/.test(id) && !keep.has(join(dir, id)))
          rmSync(join(dir, id), { force: true });
    },
    remove(name) {
      rmSync(file(name), { force: true });
    },
  };
}
export function pollDelay(row, live, now) {
  const age = now - Number(row.messages.at(-1)?.ts ?? 0) * 1000;
  const hot = age < 600000 || (row.unreadHint && !row.caughtUp);
  if (live) return hot ? 180000 : 1800000;
  return hot ? 60000 : row.direct ? 180000 : age < 86400000 ? 300000 : 900000;
}

export function receive(socket, data, notify) {
  const packet = JSON.parse(data);
  if (packet.envelope_id) socket.send(JSON.stringify({ envelope_id: packet.envelope_id }));
  if (packet.type === "disconnect") socket.close();
  if (packet.type === "events_api") notify(packet.payload);
  return packet.type;
}

export async function openSocket(token) {
  const res = await fetch("https://slack.com/api/apps.connections.open", {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("socket_http_error");
  const result = await res.json();
  if (!result.ok || !result.url?.startsWith("wss://")) throw Error("socket_unavailable");
  return result.url;
}

export function listen(token, notify, setLive) {
  let wait = 2000;
  async function connect() {
    let socket,
      timer,
      ended = false;
    function retry() {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      setLive(false);
      socket?.close();
      setTimeout(connect, wait).unref();
      wait = Math.min(120000, wait * 2);
    }
    try {
      socket = new WebSocket(await openSocket(token));
      timer = setTimeout(retry, 20000);
      socket.onclose = socket.onerror = retry;
      socket.onmessage = ({ data }) => {
        if (ended) return;
        try {
          if (receive(socket, data, notify) === "hello") {
            clearTimeout(timer);
            wait = 2000;
            setLive(true);
          }
        } catch {
          retry();
        }
      };
    } catch {
      retry();
    }
  }
  void connect();
}

export function cacheWindow(row) {
  const { messages, last_read, caughtUp } = row;
  let bytes = 0,
    start = messages.length;
  while (start > 0 && messages.length - start < 1000) {
    bytes += Buffer.byteLength(JSON.stringify(messages[start - 1])) + 1;
    if (bytes > 2000000) break;
    start--;
  }
  if (!start) return { messages, last_read, caughtUp, before: row.before };
  const tail = messages.slice(start);
  const first = tail.find((m) => !m.thread_ts || m.thread_ts === m.ts)?.ts;
  if (!first) return;
  return {
    messages: tail.filter((m) => Number(m.thread_ts || m.ts) >= Number(first)),
    before: first,
    last_read,
    caughtUp,
  };
}
