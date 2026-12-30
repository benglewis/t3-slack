# Connect a Slack workspace

1. Open [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**, select your workspace and paste [manifest.json](manifest.json). Review the requested **user** scopes. They allow reading conversations and people, writing messages and reactions as you, and moving conversation read cursors. Slack requires broad conversation write permissions for [conversations.mark](https://docs.slack.dev/reference/methods/conversations.mark/).
2. Install the app to your workspace, getting administrator approval if required. Under **OAuth & Permissions**, copy the **User OAuth Token** beginning with `xoxp-`. Keep it private. Anyone with the token can use the granted permissions.
3. **Start the companion from the `t3-slack` directory**, which contains `server.mjs`. If your terminal is in the T3 Code workspace that contains the `t3-slack` folder, run `cd t3-slack` first. If you're already in `t3-slack`, run the command below directly.

   Use macOS zsh with Node 24. Paste your token at the hidden prompt. The subshell discards it when the companion exits.

   ```zsh
   if [[ -f server.mjs ]]; then
     (read -rs 'SLACK_USER_TOKEN?Slack user token: ' && echo && export SLACK_USER_TOKEN && node server.mjs)
   else
     echo "Can't find server.mjs. Open the t3-slack directory and try again."
   fi
   ```

4. Paste the **pairing code** printed by the companion into the trusted custom frontend. This code grants access to your messages and actions. Keep the terminal running. Ctrl-C stops access. Restarting generates a new code.

The companion listens on `127.0.0.1:47477` on the desktop machine. It keeps Slack data in memory and contacts Slack over HTTPS. The first sync pages through joined channels, DMs, group DMs and available history, including replies. Large workspaces may need substantial time and RAM. Slack rate limits can delay updates. Conversation membership, users and custom emoji refresh every five minutes while polling. A new history scan begins at least 30 seconds after the last one finishes. Unchanged reply counts and latest timestamps reuse cached replies, so external edits and reactions to older replies can require a companion restart. Failed or incomplete histories block read advancement. Manual unread marks stay in the frontend.
