# Connect a Slack workspace

1. Open [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**, select your workspace and paste [manifest.json](manifest.json). Review the requested **user** scopes. They allow reading conversations and people, writing messages and reactions as you, and moving conversation read cursors. Slack requires broad conversation write permissions for [conversations.mark](https://docs.slack.dev/reference/methods/conversations.mark/).
2. Install the app to your workspace, getting administrator approval if required. Under **OAuth & Permissions**, copy the **User OAuth Token** beginning with `xoxp-`. Keep it private. Anyone with the token can use the granted permissions.
3. **Start the companion from the `t3-slack` directory**, which contains `server.mjs`. If your terminal is in the T3 Code workspace that contains the `t3-slack` folder, run `cd t3-slack` first. If you're already in `t3-slack`, run the command below directly.

## Run at login

Use Node 24 as your desktop user. Stop any foreground companion with Ctrl-C first. The installer copies the scripts into `~/.local/share/t3-slack` and starts one service for your account.

- **macOS** requires Xcode Command Line Tools to compile the Keychain helper. The installer creates a LaunchAgent in `~/Library/LaunchAgents`. Approve Keychain access for the helper if prompted.
- **Linux** requires a systemd user session, Bash, `secret-tool` (Debian/Ubuntu package `libsecret-tools`) and an unlocked Secret Service provider such as GNOME Keyring. The installer enables a user unit in `$XDG_CONFIG_HOME/systemd/user` (default `~/.config/systemd/user`).

Run the following commands from `t3-slack`. Paste the user token at the hidden installation prompt. The installer stores it in macOS Keychain or Linux Secret Service.

```sh
node service.mjs install
node service.mjs pair
```

Paste the pairing code into the trusted frontend and choose **Connect**. You can close the terminal. The code grants access to messages and actions. Keep it private. Retrieve it via `node service.mjs pair` after reloading T3. The service shares it through a user-only local socket. Each restart generates a new code.

| Command | Purpose |
| --- | --- |
| `node service.mjs status` | Check the login service |
| `node service.mjs stop` | Stop until the next login or restart |
| `node service.mjs restart` | Start again, including after unlocking the secret store |
| `node service.mjs token` | Replace the saved token and restart |
| `node service.mjs update` | Refresh installed scripts and the Node executable path after upgrading, then restart |
| `node service.mjs uninstall` | Stop and remove the service and installed scripts, keeping the saved token |
| `node service.mjs uninstall --forget` | Remove the service and saved token together |

## Run in a terminal instead

In Bash or zsh with Node 24, paste your token at the hidden prompt.

```sh
if [[ -f server.mjs ]]; then
  (printf "Slack user token: " && read -rs SLACK_USER_TOKEN && echo && export SLACK_USER_TOKEN && node server.mjs)
else
  echo "Can't find server.mjs. Open the t3-slack directory and try again."
fi
```

Paste the printed pairing code into the trusted frontend. Keep the terminal running. Ctrl-C stops access.

## Sync behavior

The companion listens on `127.0.0.1:47477` on the desktop machine. It keeps Slack data in memory and contacts Slack over HTTPS. The first sync pages through joined channels, DMs, group DMs and available history, including replies. Large workspaces may need substantial time and RAM. Slack rate limits can delay updates. Conversation membership, users and custom emoji refresh every five minutes while polling. A new history scan begins at least 30 seconds after the last one finishes. Unchanged reply counts and latest timestamps reuse cached replies, so external edits and reactions to older replies can require a companion restart. Failed or incomplete histories block read advancement. Manual unread marks stay in the frontend.
