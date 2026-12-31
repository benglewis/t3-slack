# Side Inbox

An unofficial desktop frontend for T3 Code v0.1.18. Independent of T3 Tools and Slack. This repository contains an overlay for the [upstream custom frontend](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/custom-frontends.md) and a local Slack companion.

## Build and connect

Use Node 24, npm and Git. Check the installed desktop version before building. The installer verifies the upstream commit and adds the sidebar components to the local checkout.

```sh
git clone https://github.com/benglewis/t3-slack.git
cd t3-slack
npm ci
git clone --depth 1 --branch v0.1.18 https://github.com/pingdotgg/t3code.git .t3code
(cd .t3code && npx -y pnpm@12.26.0 install --frozen-lockfile)
npm run build
(cd .t3code/apps/web && ../../node_modules/.bin/vp build)
echo "$PWD/.t3code/apps/web/dist"
```

Save drafts. In T3 Code choose **View → Use Custom Frontend…**, select the printed folder and choose **Trust and Use** after reviewing the code. The frontend runs with the desktop app’s permissions. To revert, choose **Use bundled frontend**. [Connect your Slack workspace](setup.md) and paste the companion pairing code in the sidebar. Refreshes reconnect automatically. Choose **Remember this device** before pairing to stay connected across restarts for 30 days.

## Using the inbox

In DMs, group DMs and channels, standalone messages share one row per conversation. The parent post also appears in the conversation timeline with a link to the discussion. Each discussion has its own row showing only the parent and its replies. Sending there replies to that discussion. Use Reply on a standalone post to start a discussion. On first use, existing read conversations start in Settled and unread conversations start active. Active conversations appear alongside agent threads in order of latest activity. Read conversations turn gray and stay active until you settle them. Expand **Settled** to reopen a conversation. Pinned, Working and Snoozed stay separate. Groups and project folders move as units. In each section the Slack button toggles visibility and the adjacent menu independently selects all Slack, DMs and mentions, VIPs, DMs, or channels. Hover over an author’s avatar or name to see their title, local time and status when available. Choose the star beside their name to toggle VIP. You can also focus or tap the author to reveal the star. A green dot means Slack reported the author active, a hollow dot means away and no dot means unknown. Presence checks are limited to 30 per minute across visible authors. Filters consider the whole conversation, including replies.

Use Cmd/Ctrl+K or sidebar search to find Slack conversations by name, author or message. Use @ for DMs and group DM participants or # for channels. Conversation names appear before message matches, even when history is still loading. Choose **Search Slack** to send the query to Slack and include older results from joined conversations. Back and Forward revisit Slack threads and search matches.

Open a Slack row in the main thread pane. Use the T3 editor and the mention and emoji pickers. Enter sends, Shift+Enter adds a line, and Cmd/Ctrl+Enter sends from a list. Hover over an action for its label. Use T3’s Back and Forward controls to navigate. Type in Forward to search synced conversations. Prefix with `#` for channels or `@` for DMs. Select a result with Enter or a click, then choose Send. Forwarding shares the original permalink and respects the recipient's existing access. GitHub and Linear links use available previews or readable labels. Unsupported formatting falls back to text. The shared picker shows your last 16 emoji choices on this device first, then one scrollable list of workspace and standard emoji. Standard emoji come from emoji-datasource 16 and workspace emoji come from Slack.

Membership changes appear inline in channels and group DMs without creating unread activity. A missing or zero Slack read cursor leaves read status unknown unless you mark a message yourself. Opening and scrolling leave messages unread. Use the checkmark on the sidebar row or thread header, or press Cmd/Ctrl+Shift+S in the active Slack thread, to settle all loaded messages in that row. Only unread activity brings it back automatically. The companion advances Slack's conversation cursor only across contiguous read history. Individual reply progress, manual unread overrides, VIPs and filters stay in local storage per account. Your own posts and replies always count as read. Use **Mark unread** on a message from someone else to move the unread marker back. Only the first unread message offers **Mark read**. Marking it read advances to the next unread message in that row. See the setup guide for sync and caching limitations.

## Verification

Run `npm run check` and `npm test`. Tests use synthetic data. Verify against a test workspace before relying on message delivery or cursor synchronization.

### Mention someone

Type `@` in a message or reply to browse the workspace directory. Start typing their Slack display name or user ID to narrow the list. Choose with ↑ or ↓ and Enter or Tab, or click a result. Escape closes suggestions. The composer displays the person’s avatar and name while preserving their Slack identity when sent.

### Snooze a Slack thread

Use the clock on a sidebar row or a message to choose a T3 preset or custom time. One snooze covers the whole DM, group DM or channel thread. Choosing another message in that thread replaces the reminder. Open **Snoozed** to view it or cancel with ×.

At the deadline, the thread returns to the main list with **Woke**, subject to your Slack filters. Open it to jump to the chosen message. Use the alarm to dismiss or snooze again. Dismissal restores the previous placement.

Wake times and message identifiers stay in this frontend’s local storage per Slack workspace and account. Reconnect in the same browser profile to see overdue reminders. Clearing site data removes them. Snoozes require no Slack permissions, send no notifications while the frontend is closed and leave Slack read cursors unchanged.

### Mute in T3

Use the bell in the conversation header to mute a DM, group DM or entire channel, including its discussions. Only unread direct mentions bring a muted conversation into the main list. Other activity stays in Settled and search. Scheduled snoozes still wake. Use the crossed-out bell to unmute. This preference is local to the current Slack account and device. It leaves Slack notifications and read state unchanged.

### Search from the command palette

Press ⌘K and type a conversation name, sender or message text. Choose a result under **Slack** to jump to the matching message. Choose **Search Slack** to send the query to Slack for older results. Typing alone searches synced messages locally.
