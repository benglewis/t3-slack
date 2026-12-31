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

Paste the pairing code into the trusted frontend and choose **Connect**. You can close the terminal. The code grants access to messages and actions. Keep it private. Retrieve it with `node service.mjs pair` when prompted. The service shares it through a user-only local socket. Each restart generates a new code.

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

The companion listens on `127.0.0.1:47477` and saves encrypted recent history, read cursors, people and emoji in `~/.local/share/t3-slack/cache`. The encryption key is derived from your Slack user token. Each conversation stores up to 1,000 messages or about 2 MB. Startup verifies your account and membership before restoring recent entries. Entries older than seven days are ignored. To clear cached history, stop the service, remove only that cache directory and restart. **Checking conversations** shows progress through joined channels, DMs and group DMs. Known unread activity gets priority, followed by direct conversations. The first pass requests up to 15 recent posts per conversation. **Loading unread history** fills gaps back to Slack’s read cursor. Large unread backlogs can still take time. The sidebar displays Slack’s retry time when rate limited.

For older messages, expand **Settled**, choose a conversation under **Older history…** and click the history icon. Each click requests up to 50 older posts. Reset the picker to **Older history…** to show all conversations again. DMs also have a history button in the thread header. Opening a read channel post fetches its replies as needed.

The visible Slack conversation gets priority. The companion checks it about every six seconds while polling, or every 30 seconds with a live socket. An open discussion fetches replies directly, even when its parent has scrolled out of recent history. Background checks target busy conversations about once a minute and quiet conversations every 3–15 minutes. DMs and conversations with known threads recheck recent posts. With a live socket, background checks slow to 3–30 minutes. It refreshes membership every 15 minutes and the people and emoji directory hourly. Large workspaces and Slack rate limits can delay these checks. Incomplete ranges block automatic read advancement. Background polling can miss edits and replies to older posts outside the recent window.

## Enable Socket Mode

1. In [Slack Apps](https://api.slack.com/apps), open your app and review **App Manifest**. Merge the `settings` section from [manifest.json](manifest.json) into your existing manifest. Preserve your other settings. This enables Socket Mode and user event subscriptions. Use a dedicated app because Socket Mode changes how Slack delivers events. Reinstall if Slack asks.
2. In **Basic Information → App-Level Tokens**, generate a token with `connections:write`. Keep the `xapp-` token private. Your existing `xoxp-` user token remains required.
3. From the updated checkout, run `node service.mjs update` once if the companion has not been updated yet. Run `node service.mjs socket` and enter the app token at the hidden prompt. It checks the Slack connection URL, saves the token encrypted under `~/.local/share/t3-slack/socket` and restarts the service. If you replace the user token, repeat this step. For foreground use, set `SLACK_APP_TOKEN` in addition to `SLACK_USER_TOKEN`.
4. Hover over **Slack** in the sidebar to see the connection status. Changes to a conversation queue it for refresh through your user token. The companion reconnects automatically and polls during outages. Use `node service.mjs socket-off` to remove the saved app token and restart in polling mode. You can revoke the app token in Slack.

See [Slack’s Socket Mode guide](https://docs.slack.dev/apis/events-api/using-socket-mode/). This needs no public inbound endpoint.

## Image previews, reactions and workspace search

For an existing install, open your app at [Slack Apps](https://api.slack.com/apps). Under **OAuth & Permissions → User Token Scopes**, add `files:write`, `files:read`, `reactions:read` and `search:read` and reinstall the app. These allow uploads, previews of files you can access, refreshing reactions, and searching your Slack history. If Slack issues a replacement user token, run `node service.mjs token` and paste it at the hidden prompt. Run `node service.mjs update` and then `node service.mjs pair` to connect the updated companion.

Slack image uploads load as their rows enter view. The companion requests a thumbnail when available. Unavailable previews and files over the 8 MiB preview limit fall back to a link.

### Stay connected

Update both the companion and frontend before pairing. Enter the code once. The default session survives refreshes in this window for up to 24 hours and ends when the companion restarts. The frontend stores a temporary session credential in session storage.

Check **Remember this device** before connecting to stay signed in across T3 and companion restarts for 30 days. The frontend stores a non-exportable signing key in IndexedDB. The companion stores public keys and expiry dates in `~/.local/share/t3-slack/devices.json`, bound to the Slack token. Replacing the token requires pairing again. Neither option saves your pairing code.

Use **Disconnect Slack** while the companion is online to revoke the session and remove its local credential. Disconnect before switching to another custom frontend. Code running under the same T3 origin can use the stored credential, so only remember trusted profiles. To revoke every remembered device, stop the companion, remove `~/.local/share/t3-slack/devices.json` and start it again.

### Drafts

T3 saves unsent text and mentions separately for each conversation and reply thread after a brief pause. Reopen the conversation or choose Reply on the same message to resume. Sending, scheduling or erasing the text clears that draft. Edits and scheduling times are temporary.

Drafts stay on the companion machine in `~/.local/share/t3-slack/drafts`, encrypted with a key derived from your Slack user token. Slack’s own clients cannot see them. Replacing the token makes previous drafts inaccessible. Clearing history preserves drafts. Running `node service.mjs uninstall --forget` deletes them.

### Open a message in Slack

Click a message timestamp to open it in the Slack app on the companion machine. Use **Settings → General → Slack timestamp links** to toggle this for your account on this device. Links start enabled. If the companion cannot launch Slack, T3 requests the message’s web permalink.

### Attach files

Use the paperclip, paste a screenshot, or drop files into the composer. Review the attachments and press Send with or without a caption. Each immediate message or reply accepts up to 10 nonempty files of up to 25 MiB each. Attachments stay in memory until sent. Switching conversations or reloading can discard unsent selections. Drafts save text only. Scheduling and editing support text only.

Uploads require the Slack **user** scope `files:write`. Add it under **OAuth & Permissions** and reinstall the Slack app to the workspace. If the user token changes, follow the token instructions above.

Slack message links and forwarded message links open in T3 by default. Turn on **Settings → General → Open Slack thread links in Slack** to send them to Slack instead. This preference is independent of timestamp links. If a message is unavailable in T3, use **Open in Slack** to follow its original link.

## Optional Slack Activity sync with Playwright

Install or update the companion and frontend together. Run these commands from the checkout in an interactive terminal on the desktop that runs the companion.

1. Run `node service.mjs browser-login`. This installs pinned Playwright Core in the service directory and opens installed Chrome (Canary if stable Chrome is absent on macOS) with a separate profile under `~/.local/share/t3-slack/slack-chrome`.
2. Sign in to the workspace as the account shown in the terminal. Select **Activity**, verify the account and type `enable` in the terminal. Chrome closes. Repeat this step if login expires.
3. Run `node service.mjs browser-status` for pending work and the last pass. A click reports an attempted notification read. Slack may keep the thread unread. Check Slack after the first pass.
4. Use `node service.mjs browser-off` to disable sync and clear pending work. The profile stays signed in. The uninstall command with `--forget` also deletes this profile, drafts and stored credentials.

Only explicitly settling a discussion with a complete set of loaded replies queues its latest reply. Reopening or manually marking it unread cancels pending work. Every five minutes with work pending, one headless Chrome instance checks up to ten queued targets in the visible Activity feed, then closes. The encrypted queue holds up to 100 targets, each attempted at most three times within 24 hours. A sign-in redirect or browser failure pauses sync.

The worker needs one visible matching reply timestamp link and one English **Mark as read** button in its notification. Hidden items, ambiguous matches, newer replies and unsupported layouts can be skipped. Regular conversation read sync continues independently. This is experimental. Slack may change its UI, and opening Slack can affect read state depending on your preferences. Confirm your organization allows UI automation before enabling it.

The profile is separate from T3's browser and uses Playwright's private connection. It is accessible to processes with the same OS account permissions. Treat the profile as sensitive.

### Share a forwarded message preview

After forwarding, choose **Show preview** within ten minutes only if everyone in the destination may see the original message. This uses the dedicated Chrome profile configured with `node service.mjs browser-login`. Opening the destination can mark messages read. T3 clicks only a matching English preview control on the exact forwarded message. If Slack already expanded the link or the prompt is missing or ambiguous, check the message in Slack.

### Forward to Slack

Choose **Forward to Slack** beside a T3 message, review the quoted text, and select a channel or DM. Add an optional note with the formatting toolbar, mentions or emoji, then choose **Send**. The quote preserves literal text, including Markdown and code. Everyone in the destination can read it. Files and surrounding conversation history stay in T3.

When forwarding a Slack message, the same composer adds a note above the original permalink.

### Open GitHub and Linear links in T3

For Slack and T3 messages, use the existing pull request link setting in Integrations and **Settings → General → Open Linear tickets in Issues**. Linear links default to opening in T3. Connect the relevant repository or Linear workspace first. Slack uses the primary environment. Unresolved links open externally.

After opening a link in T3, choose **Open on GitHub** or **Open in Linear** in the brief notification to open the original URL externally once. The setting stays unchanged.

### Switch to a direct message

In a channel or group DM, click another person’s name, avatar or @mention, then choose **Open DM**. T3 reuses an existing one-on-one conversation when available. Opening a new DM needs the manifest’s `im:write` user scope. If your installation predates that scope, add it and reinstall the Slack app. Opening the DM sends no message and shares no history.

### Forward a Slack message to a T3 Code session

Select any text you want to include in the Slack message, then choose **Forward → T3 Code session**. Search the ⌘K picker by thread title or message text. Pick an **In messages** result to jump to the match with the forwarded content in the composer, or choose **New thread in…** and a project. **No project** opens a scratch thread where available.

The composer gets the selected text and the original Slack permalink. Without a selection, it gets just the link. Existing draft text stays above the forwarded content. Review the draft and send it when ready. Press Escape in the picker to cancel.

### Find messages in a Slack conversation

Press **⌘F** on Mac or **Ctrl+F** on Linux, or click the magnifying glass in the header. The search covers loaded messages in the current channel or DM, including all its discussions, even when you start inside a reply thread. Search by message text, sender or filename. Press **Enter** for the next result, **Shift+Enter** for the previous one and **Escape** to close.

The floating find bar highlights matching text as you type. To look beyond loaded history, use **Search Slack** in the conversation header. **Load more results** checks the next page. DM results are filtered to the current conversation after Slack returns each page, so a page can have no matching messages even when later pages do.

### Linear and Claude in Slack

Run `node service.mjs browser-login` and confirm your workspace and account before sending agent messages. Immediate text sends to Linear and Claude bot DMs, explicit mentions and follow-ups in threads with those bots use the dedicated Slack browser. A reply addressed to another person uses the API. Scheduled messages and uploads use the API. Browser sends enter plain text and resolve user mentions through Slack. Opening the destination can affect Slack read state.

If a browser send is unconfirmed, check Slack for a sent message or a partial draft before retrying. T3 never resends automatically. Cancel on a supported agent message targets that specific Slack message. Progress appears when Slack includes task cards or plans in history. Slack-only transient activity may appear only in Slack.
