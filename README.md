# Slack for Orca

Slack in Orca's right sidebar, as yourself. Two screens:

1. **Home**: the workspace name at the top opens the switcher (switch, add; each workspace's bell
   **mutes its notifications**: no desktop notifications and no count in Orca's status bar, its badges stay;
   disconnect; a badge per
   workspace, and a dot when another workspace has news). The pencil starts a new message. Below:
   - **New**: conversations with unread messages, newest first, with who wrote what. Red badge =
     a DM, a group DM, or a mention of you (`@you`, `@here`, `@channel`).
   - **Thread**: threads you wrote in, or that mention you, with new replies.
   - **To read**: the bookmark in an open chat (or on a row, on hover) puts it here, above
     Favourites, and makes its newest message unread again, also in Slack when the plugin knows
     where you had read up to (it never hides older unread messages: if Slack had you read up to an
     earlier message, they stay unread from there). It leaves by itself the
     next time you open it; the bookmark on its row takes it out too.
   - **Favourites**: the star on a channel or DM (on hover) moves it here, on top, as Slack's
     starred section. Kept in the plugin's storage, per workspace.
   - **Channels** and **Direct messages**, folding like Slack's sections; unread ones in bold.
   - **Muted channels**: the bell (on hover) mutes a channel. It moves to this folded section at
     the bottom, gets no badge and leaves **New**; a message with @you still shows (@here and
     @channel do not), and so do threads you are in. Kept in the plugin, per workspace: Slack's own mute list is not in its public API,
     so a channel muted in Slack is not muted here (and the other way round).
   - **Mark as read** on New and Thread clears them (New also in Slack). A click on New or Thread folds
     it away, as Channels does; folded, it shows its count.
   - **Search channels and people** finds conversations, and people you have no DM with yet (**People**).
   - **Threads** (the speech bubble at the top, with a red dot when threads you are in have new
     replies): every thread you are in, newest reply first, read
     or not, as Slack's own Threads view: where it is, who started it, the repliers and the count;
     threads with new replies are marked. A click opens the thread. Slack's public API has no list
     of your threads, so the plugin finds your **recent** ones: from your newest 50 messages and 30
     mentions of you (two searches), the 20 most recent are asked for their last reply; the list is
     kept a minute. An old thread with nothing of yours lately is not in it (Slack's own view has it).
   - **Search**: Cmd+F (Ctrl+F), or the magnifier at the top, searches **every connected
     workspace** at once. As you type, **Chats** shows the channels, DMs, group DMs and people whose
     name matches, in all workspaces (a click goes there, switching workspace); under it,
     **Messages** shows Slack's search of every channel and DM you can see, all workspaces in one
     list, newest first, each with its workspace's name (`from:@name`, `in:#channel`, `before:`,
     `after:` work). A result opens its chat at that message, marked for a
     few seconds; a reply opens its thread. Esc goes back. The panel takes the keyboard when the
     pointer rests on it for a moment, so Cmd+F works without a click first (keys typed elsewhere
     while the pointer sits on the panel go to the panel).
2. **Chat**: the messages, newest at the bottom, grouped by author like Slack. Mentions, links,
   code, quotes, files, image thumbnails, reactions and "N replies". Opening a chat marks it read
   here and in Slack. Click a name or an avatar for the profile card and **Message**. Hover a
   message to react, reply in a thread, open it in Slack, or edit and delete your own. A thread
   opens inside this screen; **Also send to #channel** broadcasts your reply (with files too: Slack's upload cannot do it, so
   the files go to the thread and the text with the files' links goes to the channel as well). A reply sent
   to the channel shows **replied to a thread:** and the start of the thread, as in Slack; a click opens the thread on it. A shared or
   forwarded message shows as a card (author, **From a thread in #channel**, the text with **Show more**);
   a click opens it in its chat, or in its thread for a reply. The 👥 button in
   the header lists the members (search, click to write). A click on an image opens it over the
   whole panel (Esc closes it). People show their Slack profile picture. A voice clip plays in
   the message (speed 1×, 1.2×, 1.5×, 2×, kept between starts) with Slack's transcript in italic
   under it; **Show full transcript** loads the rest. A YouTube or article link shows a card with
   its picture; a click opens it in the browser (Orca's frame cannot embed a video player).

## Real forwarding (login)

Slack's public API has no forward. Without a login, **Forward** posts the message's link with your
comment, and Slack shows a preview: a voice message or a file in it cannot be played there. Slack's
own apps forward with `chat.shareMessage`, an **unofficial, internal Slack method** that only takes a
browser session (an `xoxc-` token with the `d` cookie), never the app's `xoxp-` token.

**Log in to enable real forwarding** (workspace menu, or once in the Forward window) does this:

1. The worker looks for Google Chrome, Brave, Microsoft Edge, Chromium or Arc in `/Applications`
   (then `~/Applications`), in that order.
2. It starts that browser on a **new, empty, temporary profile** (folder only you can read, `0700`),
   with its DevTools port on `127.0.0.1` only, at `https://<your workspace>.slack.com/`. Your normal
   browser profile is not touched; links to the Slack desktop app are blocked in that window, so the
   login stays in the browser.
3. You log in as usual (email code, Google, SSO). The worker watches only the Slack tabs: once the web
   client has loaded, it reads this workspace's `xoxc-` token (`localStorage.localConfig_v2`) and the
   `d` cookie, and checks them with `auth.test`: the workspace **and the person** must be the ones
   connected here, or the session is refused.
4. The browser is closed and the temporary profile deleted, also on Cancel, after 5 minutes without a
   login, and when Orca stops the plugin.

What is kept: the `xoxc-` token, the `d` cookie and the browser's user agent, **in Orca's secrets only**
(the system keychain, where the `xoxp-` token is), never in the plugin's storage and never in the log.
Without a system keychain the login is refused. The session is sent only to your workspace's own
address (`https://<workspace>.slack.com/api/`), and used only for `chat.shareMessage` and `auth.test`
(to check it): everything else still goes through the `xoxp-` token.

With a session, Forward says **Real forward** and works as Slack's Forward (to a channel, a DM, a group
DM, or a person without a DM yet: the DM is opened first with the `xoxp-` token). Without one it says
**Sends a link**. When Slack refuses the session (it expired, you logged out of Slack in that browser
session, or Slack changed the method), that one forward goes as a link, the panel says **Real
forwarding needs a new login** once, and the session is deleted; log in again from the workspace menu.

**Log out of forwarding** (workspace menu) deletes the session; **Disconnect** deletes it too, and so
does connecting the workspace as another person. **Other ways to log in** (under the login item) takes
a token and a `d` cookie copied from a browser's developer tools, checked the same way.

Because `chat.shareMessage` is not a public API, Slack can change or remove it at any time; Forward
then falls back to the link. Sources for the request: [c3-oss/slack-mcp-server](https://github.com/c3-oss/slack-mcp-server)
(`pkg/provider/edge/chat.go`), the cookies and the login idea: [rusq/slackdump](https://github.com/rusq/slackdump)
and [rusq/slackauth](https://github.com/rusq/slackauth).

## Accents by holding a vowel

In every text box of the panel, hold a, e, i, o or u for a moment: the letter becomes à, è, ì, ò
or ù (Italian accents), and no "eeee" comes out. Hold e longer and è becomes é (perché). Capitals
work the same (È). A short press types the plain letter; Cmd+Z (Ctrl+Z on Linux) undoes one accent at a time.

On a Mac, holding a key opens macOS's own accent menu by default instead of repeating it. For the
plugin's direct accents, turn that off once and restart Orca:

```sh
defaults write -g ApplePressAndHoldEnabled -bool false
```

(`-bool true` brings the menu back.)

## What is kept between starts

So nothing starts from zero: the channel and people list, the newest page of the 12 most recent
chats, and up to 400 profile pictures are kept in the plugin's storage, per workspace. The panel
shows them at once and refreshes from Slack in the background. Disconnecting a workspace deletes
them. Profile pictures come from Slack's public CDN, fetched without the token.

The composer: Enter sends, Shift+Enter adds a line. The smile in the format bar opens an emoji
picker (search, Enter or click puts the emoji where the caret was). Both emoji pickers (this one and
the reaction one) start with **Frequently used**: always 🔥 👍 ✅ 💯 🙏, in this order. The plugin
also counts the emoji you use; a counted emoji joins the row only when the row has room, and with
the five pinned ones it has none today. The first time, it reads your own last messages in each
workspace (a search for `from:me`, three pages, slowly) and, with `reactions:read`, every reaction
you gave on your newest 1,000 reacted items; then every reaction you add and every message you send
counts. Kept in the plugin's storage. Type `@` for people (and `@here`, `@channel`,
`@everyone`) or `#` for channels; arrows and Enter or Tab pick. Mentions go out as real Slack
mentions, so people get notified. The paperclip attaches files (up to 10, 20 MB each); a pasted
screenshot becomes an attachment. Messages from apps (Linear, GitHub…) show as Slack draws them:
a coloured bar, the title as a link, fields side by side and the footer (buttons stay in Slack).
GIFs from Slack's picker play in the message (Giphy's smaller copy). In the box, pictures and videos show as small squares (a click
opens them big) and other files as cards with their type and size; hover one for its ✕.

**Copy message** (the copy button on a message): the message's author, place, date, text (mentions
and channels as names) and, on a Mac, its files. On a thread's first message (with replies) it copies
the whole thread: every message in order, each with its files, each file once (up to 20 files and
100 MB; the rest by name). A reply copies only itself. With files, the text goes as a .txt beside
them and the clipboard holds files as Finder does: pasted in Orca (terminal or chat), Finder or a chat
they come as files; a plain text field gets the file names. Files need the app's `files:read` scope;
without it the text alone is copied, and the panel says so. **Copy link** stays as it is.

**Links** ask where to open: **Open in Orca** (Orca's own browser, through Orca's `orca` command line: on a Mac Orca installs it in /usr/local/bin from its Settings; on Linux the desktop app's own copy is used) or **Open in your browser**; tick **Always** to stop asking, Alt (Option) + click to choose again. Without the `orca` command, links open in your browser with a short note.

## How new messages are found

Every 20 s the worker asks Slack's search (`search.messages`) for the newest messages of every
connected workspace, and compares them with two read marks: the plugin's own (set when you open a
chat, and on the first look after install, so old messages do not flood in; that first look
keeps what Slack itself calls unread, and thread replies of the last day in your threads) and Slack's
(`last_read`, which Slack gives for DMs). A new DM or mention also shows a desktop notification,
except for the chat open in a visible panel (see **Notifications**).

Limits of this way:
- Up to about 20–30 s late, and only messages of the last two days.
- **Thread** knows you are in a thread only from your own replies of those two days (or a mention).
- Reading a thread here marks it read in the plugin. Slack's public API has no read mark for
  threads: the plugin tries the one Slack's own apps use (`subscriptions.thread.mark`); if Slack
  refuses it for this token, Slack's own apps keep the thread unread (the plugin logs it once).
- "Open in a visible panel" means the panel is shown in Orca, even when Orca is behind another
  app. That chat gets no desktop notification (for up to 10 minutes) and its new messages count as
  read, also in Slack.
- Slack gives no read mark for channels: a channel read in Slack's own app stays under **New**
  until you open it here or write in it (your own message counts as read, as in Slack).
- Search returns one message when several are close together, so a count can be lower than Slack's.
- Your search settings in Slack (excluded channels) also apply here.
- It runs while Orca's plugin worker runs: always while the plugin is enabled (see **Notifications**).

An open chat also asks for its newest messages every 6 s while the panel is visible.

## Notifications

A new DM, group DM or mention of you shows a desktop notification (not for the chat open in a
visible panel). It shows three lines: the app (Slack), who wrote and where (`#channel · Workspace`,
`Direct message · Workspace`, `Group DM · Workspace`, with ` · thread` for a thread reply), and the
text, with names for mentions.

On a Mac, install `alerter` once (version 26 or later; `brew upgrade alerter` if older) for native
notifications with the plugin's icon:

```sh
brew install vjeantet/tap/alerter
```

The first one makes macOS ask to allow notifications from alerter: allow them. A click on a
notification brings Orca to the front, on the right workspace and chat, scrolled to the message;
a reply opens its thread. New messages of one chat replace the chat's earlier notification.
Pick the sound (or none) in Orca's **Settings**, under the plugin: **Notification sound**. Without alerter the sound is the one macOS gives Orca.

Without alerter (or off a Mac), Orca's own notification is shown: "Slack" as its title (after the
plugin id Orca puts in front), who and where on the first line of the text, then the message; Orca
tells the plugin nothing about a click. The panel then opens that chat if you come back to it
within a minute.

The status bar shows `# N`: the unread DMs, group DMs and mentions of every connected workspace
(the red badges of the panel), hidden when there are none. Because the plugin has a status bar
item, Orca keeps its worker running while the plugin is enabled, so new messages are found and
notified also with the panel closed (without it, Orca stops an idle worker after a few minutes).
A click on the item does nothing: Orca gives a plugin no way to open its panel from there.

## Update (keeps your workspaces)

Orca has no Update button for a plugin installed from a Git URL. Do **not** use Remove: it deletes
the plugin's data folder (workspaces, tokens, favourites, cache). In a terminal on the machine
that runs Orca:

```sh
orca plugin update souhaibothmani.slack-orca
```

If it asks for approval, run it again with `--approve ap1-…` and the code it prints. If it says the
plugin is pinned to a commit, install it once from the branch, then `update` works from then on:

```sh
orca plugin install souhaibothmani/slack-orca --ref main
```

Then close and open the panel. The plugin page shows the new version.

## Set up: one Slack app per workspace

Slack limits apps that are installed in more than one workspace without Marketplace approval:
reading history drops to 1 call a minute, 15 messages each. An app that lives in one workspace
is an internal app and keeps the normal limit (50+ calls a minute). So make one app per workspace.

For each workspace:

1. Open https://api.slack.com/apps?new_app=1, choose **From a manifest**, pick the workspace.
2. Paste `slack-app-manifest.json`, then **Create**.
3. **Install to Workspace** and allow. Some workspaces need an admin to approve the app first.
4. Copy **OAuth & Permissions → User OAuth Token** (`xoxp-…`) and paste it in the panel.

For notifications that open the chat on a click, on a Mac, install `alerter` once (version 26 or
later: `brew upgrade alerter` if you have an old one), then allow it when macOS asks. Without it,
Orca shows its own notification, with its logo (see **Notifications**):

```sh
brew install vjeantet/tap/alerter
```

The plugin checks the token with `auth.test`, refuses a bot token (`xoxb-`) or one without the
scopes below, then keeps it in the OS keychain (plugin storage when the machine has no keychain).

User Token Scopes: `channels:read groups:read im:read mpim:read channels:history groups:history
im:history mpim:history users:read chat:write search:read im:write channels:write groups:write
mpim:write reactions:write files:read files:write`, and optionally `team:read` and `reactions:read`.

`channels:write`, `groups:write`, `im:write` and `mpim:write` are what Slack asks for marking as
read and opening DMs. They also allow creating and archiving channels; the plugin never does.

`team:read` is optional: with it the switcher shows the workspace's logo, without it the letters
(the plugin asks again every hour, so a logo shows soon after the permission is added).
To add it to an app made before: OAuth & Permissions → User Token Scopes → add `team:read` →
Reinstall, then paste the token again with **Add workspace** (the workspace keeps its data).

`reactions:read` is optional too: with it, the emoji count behind **Frequently used** (see above:
today the row is the five pinned emoji, so the count does not show) takes in every
reaction you gave (your newest 1,000 reacted messages and files), read once per workspace. Without it,
only the emoji in your recent messages and the ones you pick here count. Add it the same
way as `team:read`; the reactions are read after you paste the new token with **Add workspace**, or
at the next start of Orca. Custom emoji of the workspace are not in the pickers, so they do not count.

## How it works

- `panel/index.html`, `panel/app.js`, `panel/style.css`: the screens, plain DOM in Orca's sandboxed
  frame, coloured from the `--orca-*` theme variables. The frame has no network; it asks the worker.
- `panel/logic.js`: Slack text in and out (mrkdwn, mentions, escaping), the picker, lists, times.
- `src/worker.ts`: the only part that calls Slack. It runs on the machine where the Orca app runs
  (your desktop), not on an SSH host. The token goes only to `slack.com/api` and `files.slack.com`.
- `src/session.ts`: real forwarding: the `chat.shareMessage` request, the browser login over the
  DevTools protocol (Node's own WebSocket, no dependency), and the session checks. The session goes
  only to `https://<workspace>.slack.com/api/`.
- `src/protocol.ts`: the request and event types both sides share.
- `src/notify.ts`: native notifications that open the chat on a click (shared by the Orca plugins;
  copied as it is). `assets/notify.png` is their icon.

Images: the worker fetches the thumbnail with the token and hands the panel a `data:` URL. Voice
clips: the worker downloads the file with the token (up to 30 MB) and hands it over in pieces; the
panel plays it from a `blob:` URL. Link card pictures are public, fetched without the token. Uploads:
the panel sends the file to the worker in pieces, then the worker uses `files.getUploadURLExternal`
and `files.completeUploadExternal`.

## Not in this version

- Exact unread counts for channels as Slack shows them: Slack has no public call for all of them.
- Notifications while the plugin is disabled or Orca is closed.

## Develop

```sh
node --experimental-strip-types --test test/*.test.mjs   # logic + worker over a fake Slack
tsc -p .                                                  # types, against .orca/types
python3 -m http.server 8766 --bind 127.0.0.1 --directory .
CHROME=/path/to/chrome-headless-shell node dev/check.mjs out/   # the real panel, headless
```

With a newer Orca CLI: `orca plugin validate .`, `orca plugin dev load .`, `orca plugin dev watch .`.

The panel icon is the Slack glyph from [Lucide](https://lucide.dev) 0.469 (ISC licence), drawn as one path.
