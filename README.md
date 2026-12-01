# Slack for Orca

Slack in Orca's right sidebar, as yourself. Four screens, one at a time, with a `←` back button:

1. **Conversations**: the workspace name at the top opens the switcher (switch, add, disconnect).
   Below: a filter, then **Recent** (what you opened here), **Channels** (public and private) and
   **Direct messages** (DMs and group DMs).
2. **Conversation**: the messages, newest at the bottom, grouped by author like Slack. Mentions,
   links, code, quotes, files, reactions and "N replies". **Load older messages** at the top.
   Hover a message to reply in a thread, open it in Slack, or edit and delete your own.
3. **Thread**: the parent, then the replies. **Also send to #channel** broadcasts your reply.
4. **Connect**: paste a User OAuth Token (`xoxp-`). One per workspace.

The composer: Enter sends, Shift+Enter adds a line. Type `@` for people (and `@here`, `@channel`,
`@everyone`) or `#` for channels; arrows and Enter or Tab pick. What you pick is sent as a real
Slack mention (`<@U…>`, `<#C…>`, `<!here>`), so people get notified.

An open conversation or thread asks Slack for its newest messages every 6 s while the panel is
visible. That also brings in edits, deletes and reply counts.

## Set up: one Slack app per workspace

Slack limits apps that are installed in more than one workspace without Marketplace approval:
reading history drops to 1 call a minute, 15 messages each. An app that lives in one workspace
is an internal app and keeps the normal limit (50+ calls a minute). So make one app per workspace.

For each workspace:

1. Open https://api.slack.com/apps?new_app=1, choose **From a manifest**, pick the workspace.
2. Paste `slack-app-manifest.json`, then **Create**.
3. **Install to Workspace** and allow. Some workspaces need an admin to approve the app first.
4. Copy **OAuth & Permissions → User OAuth Token** (`xoxp-…`) and paste it in the panel.

The plugin checks the token with `auth.test`, refuses a bot token (`xoxb-`) or one without the
scopes below, then keeps it in the OS keychain (plugin storage when the machine has no keychain).

User Token Scopes: `channels:read groups:read im:read mpim:read channels:history groups:history
im:history mpim:history users:read chat:write`.

## How it works

- `panel/index.html`, `panel/app.js`, `panel/style.css`: the screens, plain DOM in Orca's sandboxed
  frame, coloured from the `--orca-*` theme variables. The frame has no network; it asks the worker.
- `panel/logic.js`: Slack text in and out (mrkdwn, mentions, escaping), the picker, lists, times.
- `src/worker.ts`: the only part that calls `https://slack.com/api`. It runs on the machine where
  the Orca app runs (your desktop), not on an SSH host.
- `src/protocol.ts`: the request and event types both sides share.

What one load costs: the conversation list is `users.conversations` + `users.list` (one call per
200), kept 5 minutes. Opening a conversation is one `conversations.history`; a poll is one more.
People missing from the list (other organisations) are looked up once with `users.info`.

## Not in this version

- Unread counts and bold unread channels: Slack has no public call that gives them for every
  conversation at once, and one call per conversation would hit the rate limit.
- Marking as read in Slack, adding reactions, uploading files, images inline.
- Notifications for new DMs or mentions while the panel is closed.

## Develop

```sh
node --experimental-strip-types --test test/*.test.mjs   # logic + worker over a fake Slack
tsc -p .                                                  # types, against .orca/types
python3 -m http.server 8766 --bind 127.0.0.1 --directory .
CHROME=/path/to/chrome-headless-shell node dev/check.mjs out/   # the real panel, headless
```

With a newer Orca CLI: `orca plugin validate .`, `orca plugin dev load .`, `orca plugin dev watch .`.
