import assert from "node:assert/strict";
import test from "node:test";
import { config, secret, waitForPairing } from "./service.mjs";

for (const platform of ["linux", "darwin"]) {
  const mac = platform === "darwin";
  const cfg = config(platform, "/home/A & B", "/opt/Node 24/bin/node", "/custom");
  test(platform + " uses installed paths without embedding the secret", () => {
    assert.ok(
      cfg.file.startsWith(mac ? "/home/A & B/Library/LaunchAgents/" : "/custom/systemd/user/"),
    );
    assert.match(cfg.definition, mac ? /A &amp; B/ : /"\/opt\/Node 24\/bin\/node"/);
    assert.match(cfg.definition, /\.local\/share\/t3-slack\/service.mjs/);
    assert.doesNotMatch(cfg.definition, /SLACK_USER_TOKEN|xoxp-/);
  });

  test(platform + " stores via stdin and reads the same entry", () => {
    const token = "xoxp-test-only";
    const calls = [];
    function run(cmd, args, options) {
      assert.ok(!args.join(" ").includes(token));
      if (cmd === "/bin/bash") return { status: 0, stdout: Buffer.from(token) };
      calls.push([cmd, args, options.input?.toString()]);
      return { status: 0, stdout: token + "\n" };
    }
    secret(cfg, "store", run);
    assert.equal(secret(cfg, "read", run), token);
    secret(cfg, "forget", run);
    assert.equal(calls[0][2], token);
    assert.deepEqual(
      calls.map(([, args]) => args[0]),
      mac ? ["store", "read", "forget"] : ["store", "lookup", "clear"],
    );
    assert.equal(calls[0][0], mac ? cfg.dir + "/keychain" : "secret-tool");
    assert.throws(() => secret(cfg, "read", () => ({ status: 1, stdout: token })), /secret store/);
  });
}

test("pair waits for a missing or stale socket and stops retrying after ten seconds", async () => {
  const errors = ["ENOENT", "ECONNREFUSED"];
  let elapsed = 0;
  const pause = async (ms) => {
    elapsed += ms;
  };
  const connect = async () => {
    if (errors.length) throw Object.assign(new Error(), { code: errors.shift() });
    return "connected";
  };
  assert.equal(await waitForPairing("test", connect, pause), "connected");
  assert.equal(elapsed, 500);
  elapsed = 0;
  errors.push(...Array(41).fill("ENOENT"));
  await assert.rejects(waitForPairing("test", connect, pause), /service.mjs status/);
  assert.equal(elapsed, 10000);
  errors.push("EACCES");
  await assert.rejects(waitForPairing("test", connect, pause), /service.mjs status/);
  assert.equal(elapsed, 10000);
});

import { workspaceRoute, isActivity } from "./browser-sync.mjs";
test("Activity accepts nested routes only within the paired Slack workspace", async () => {
  const url = "https://app.slack.com/client/T1";
  for (const path of ["/activity", "/activity/", "/activity/all?filter=unread#item"])
    assert.equal(await isActivity({ url: () => url + path }, "T1"), true);
  for (const other of [
    "https://app.slack.com.example.org/client/T1/activity",
    url + "2/activity",
    url + "/../T2/activity",
    "about:blank",
  ])
    assert.equal(workspaceRoute(other, "T1"), null);
});
