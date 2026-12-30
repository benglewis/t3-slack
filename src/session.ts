const tab = "t3-slack.tab";
export type Session = { id: string; key?: CryptoKey };
function device(value?: Session | null): Promise<Session | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("t3-slack-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("keys", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("keys");
      const op =
        value === undefined
          ? store.get("device")
          : value
            ? store.put(value, "device")
            : store.delete("device");
      tx.oncomplete = () => resolve(value === undefined ? (op.result ?? null) : value);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
export async function restore() {
  const id = sessionStorage.getItem(tab);
  return id ? { id } : device();
}
export async function forget(session: Session) {
  if (session.key) {
    if ((await device())?.id === session.id) await device(null);
  } else if (sessionStorage.getItem(tab) === session.id) sessionStorage.removeItem(tab);
}
function post(authorization: string, body: string, keepalive = false, timeout = 30000) {
  return fetch("http://127.0.0.1:47477/api", {
    keepalive,
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authorization },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
}
function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
export async function pair(code: string, remember: boolean): Promise<Session> {
  const keys = remember
    ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
        "sign",
        "verify",
      ])
    : null;
  const key = keys ? encode(await crypto.subtle.exportKey("spki", keys.publicKey)) : undefined;
  const result = await (
    await post("Bearer " + code, JSON.stringify({ method: "pair", params: { key } }))
  ).json();
  if (!result.ok || !result.id)
    throw Error(
      result.error === "invalid_request"
        ? "Update the Slack companion to pair."
        : result.error || "Pairing failed",
    );
  const session = { id: result.id, key: keys?.privateKey };
  if (keys) await device(session);
  else sessionStorage.setItem(tab, session.id);
  return session;
}
export async function request(session: Session, method: string, params: object) {
  const body = JSON.stringify({ method, params });
  let auth = "Session " + session.id;
  if (session.key) {
    const { epoch } = await (await post("Session bootstrap", "{}")).json();
    if (!epoch) throw Error("Session unavailable");
    const time = String(Date.now()),
      nonce = crypto.randomUUID();
    const message = [epoch, session.id, time, nonce, body].join("\n");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      session.key,
      new TextEncoder().encode(message),
    );
    auth += "." + time + "." + nonce + "." + encode(signature);
  }
  return post(
    auth,
    body,
    method === "saveDraft" && new Blob([body]).size < 60000,
    method === "uploadChunk" ? 150000 : 30000,
  );
}
