import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const random = () => randomBytes(32).toString("base64url");
const day = 86400000;
export function sessions(file, token, now = Date.now) {
  const epoch = random();
  const scope = createHash("sha256").update(token).digest("hex");
  const records = new Map(),
    seen = new Map();
  if (file) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved.scope === scope)
        for (const entry of saved.devices) if (entry.expires > now()) records.set(entry.id, entry);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + "." + random();
    writeFileSync(
      temp,
      JSON.stringify({
        scope,
        devices: [...records.values()].filter((r) => r.key && r.expires > now()),
      }),
      { mode: 0o600, flag: "wx" },
    );
    renameSync(temp, file);
  }
  function publicKey(key) {
    const result = createPublicKey({
      key: Buffer.from(key, "base64"),
      format: "der",
      type: "spki",
    });
    if (result.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw Error("invalid_device_key");
    return result;
  }
  return {
    epoch,
    pair(origin, key) {
      if (key) publicKey(key);
      for (const [id, r] of records) if (r.expires <= now()) records.delete(id);
      if (records.size >= 128) throw Error("session_limit");
      const id = random();
      records.set(id, { id, origin, key, expires: now() + (key ? 30 : 1) * day });
      if (key) save();
      return { ok: true, id, epoch };
    },
    authorize(origin, authorization, body) {
      const [id, time, nonce, signature] = authorization.slice(8).split(".");
      const record = records.get(id);
      if (!record || record.origin !== origin || record.expires <= now()) return;
      if (!record.key) return authorization === "Session " + id ? id : undefined;
      if (!/^\d{13}$/.test(time) || Math.abs(now() - Number(time)) > 60000 || !nonce || !signature)
        return;
      for (const [key, expires] of seen) if (expires < now()) seen.delete(key);
      const unique = id + "." + nonce;
      if (seen.has(unique)) return;
      const message = [epoch, id, time, nonce, body].join("\n");
      if (
        !verify(
          "sha256",
          Buffer.from(message),
          { key: publicKey(record.key), dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64"),
        )
      )
        return;
      seen.set(unique, Number(time) + 60000);
      return id;
    },
    revoke(id) {
      const record = records.get(id);
      records.delete(id);
      if (record?.key) save();
    },
  };
}
