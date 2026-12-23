// The panel <-> worker contract, declared once: panel/app.js and src/worker.ts both follow it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** The connected workspaces, in the order they were added. */
    'ws.list': { output: { workspaces: Workspace[] } }
    /** Checks a user token (xoxp-) with auth.test, then keeps it for its workspace. */
    'ws.connect': { input: { token: string }; output: { workspace: Workspace; workspaces: Workspace[] } }
    /** Forgets one workspace and its token. */
    'ws.disconnect': { input: { teamId: string }; output: { workspaces: Workspace[] } }
    /** The conversations the person is in, and the workspace's people. `fresh` skips the cache. */
    'team.load': { input: { teamId: string; fresh?: boolean }; output: TeamData }
    /** One page of a conversation, oldest first. No `before` = the newest page. `cached`: the copy
     *  kept from last time, without asking Slack (null when there is none). */
    'history.load': { input: { teamId: string; channel: string; before?: string; cached?: boolean; readMark?: boolean }; output: HistoryPage | null }
    /** Workspace logos as data: URLs; a workspace without one (or without team:read) is left out. */
    'ws.icons': { output: { icons: Record<string, string> } }
    /** Who is in a conversation (up to 1,000; `more` when there are more). */
    'conv.members': { input: { teamId: string; channel: string }; output: { ids: string[]; more: boolean; users: SlackUser[] } }
    /** Profile pictures as data: URLs, up to 40 per call; people without one, or past the answer's
     *  size cap, are left out (ask again for those). */
    'avatars.get': { input: { teamId: string; ids: string[] }; output: { avatars: Record<string, string> } }
    /** A thread: its parent first, then the replies. `cached`: the copy the worker kept in memory,
     *  without asking Slack (null when there is none). `poll`: only new replies are asked, unless
     *  the thread was last read whole a minute ago or more (or something was written in its chat). */
    'thread.load': { input: { teamId: string; channel: string; ts: string; cached?: boolean; poll?: boolean }; output: HistoryPage | null }
    /** `text` is already Slack-encoded (mentions as <@U…>, & < > escaped). */
    'message.send': {
      input: { teamId: string; channel: string; text: string; threadTs?: string; broadcast?: boolean }
      output: { message: SlackMessage }
    }
    'message.edit': { input: { teamId: string; channel: string; ts: string; text: string }; output: { message: SlackMessage } }
    'message.delete': { input: { teamId: string; channel: string; ts: string }; output: { ok: true } }
    /** Downloads a Slack file (audio) into the worker; read it with file.piece. */
    'file.fetch': { input: { teamId: string; url: string }; output: { id: string; size: number; type: string; pieces: number } }
    /** One base64 piece (600 KiB of file) of a downloaded file. */
    'file.piece': { input: { id: string; index: number }; output: { data: string } }
    /** A Slack subtitles (vtt) file as plain text: the full transcript of a clip. */
    'file.vtt': { input: { teamId: string; url: string }; output: { text: string } }
    /** A link preview's public image as a data: URL. */
    'preview.image': { input: { url: string }; output: { dataUrl: string } }
    /**
     * Forwards to `to` (or a DM with `toUser`), with `comment` (Slack text). `native`: a real
     * forward (chat.shareMessage, with the workspace's browser session); else the permalink was
     * posted. `notice`: real forwarding was tried and failed, so a link went (said once).
     */
    'message.forward': {
      input: { teamId: string; channel: string; ts: string; to?: string; toUser?: string; comment?: string }
      output: { channel: string; ts: string; native: boolean; notice?: string }
    }
    /** Opens a browser to log in to the workspace, for real forwarding; the end comes as session.state. */
    'session.login': { input: { teamId: string }; output: { browser: string } }
    /** Stops a login under way (its browser closes). */
    'session.cancel': { input: { teamId: string }; output: { ok: true } }
    /** Deletes the workspace's browser session: Forward sends a link again. */
    'session.logout': { input: { teamId: string }; output: { workspaces: Workspace[] } }
    /** Other ways: an xoxc- token and the d cookie copied from a browser, checked, then kept. */
    'session.paste': { input: { teamId: string; token: string; cookie: string }; output: { workspaces: Workspace[] } }
    /** The last new-activity answer of a workspace (null before the first search), and every badge. */
    'activity.get': { input: { teamId: string }; output: { activity: Activity | null; totals: Record<string, Totals> } }
    /** Read up to `ts`: in the plugin, and in Slack (conversations.mark). */
    'conv.read': { input: { teamId: string; channel: string; ts: string }; output: { ok: true } }
    /** "To read": the newest message unread again, in the plugin and in Slack (conversations.mark). */
    'conv.unread': { input: { teamId: string; channel: string }; output: { ok: true; unread?: boolean } }
    /** The chat open in a visible panel (null: none): no desktop notification for it. */
    'conv.focus': { input: { teamId: string; channel: string | null }; output: { ok: true } }
    /** Mutes or unmutes a channel in the plugin (Slack's own mute is not in its public API). */
    'conv.mute': { input: { teamId: string; channel: string; muted: boolean }; output: { muted: string[] } }
    /** Searches every message the person can see in the workspace (search.messages), newest first. */
    'search.run': { input: { teamId: string; query: string; page?: number }; output: SearchPage }
    'ws.mute': { input: { teamId: string; muted: boolean }; output: { workspaces: Workspace[] } }
    /** Threads you are in (you wrote in them, or are named), newest reply first, read or not.
     *  `stale`: the list kept from before, answered at once; a new one loads, then threads.changed.
     *  `kept`: the list just loaded, without asking Slack (after threads.changed). */
    'threads.mine': { input: { teamId: string; fresh?: boolean; kept?: boolean }; output: { threads: ThreadItem[]; users: SlackUser[]; partial?: boolean; stale?: boolean } }
    /** Every item under New ('convs') or Thread ('threads') becomes read. */
    'activity.readAll': { input: { teamId: string; part: 'convs' | 'threads' }; output: { ok: true } }
    'thread.read': { input: { teamId: string; channel: string; threadTs: string; ts: string }; output: { ok: true } }
    /** The DM with a person, opened if it does not exist yet. */
    'conv.open': { input: { teamId: string; userId: string }; output: { conv: Conv } }
    'link.orca': { input: { url: string }; output: { ok: true } }
    'emoji.reactions': { input: { teamId: string }; output: { scope: boolean; counts: Record<string, number>; items: number; truncated: boolean } }
    /**
     * Copies a message (or with `whole` the thread it starts) with its files: the text as a .txt and
     * the files, as Finder copies them (macOS). `skipped`: files over the limits or too slow, by
     * name only; `reason`: why files were left out, when Slack refused them.
     */
    'message.copy': {
      input: { teamId: string; channel: string; ts: string; threadTs?: string | null; whole?: boolean }
      output: { files: number; skipped: number; textOnly: boolean; reason: string | null }
    }
    'reaction.set': { input: { teamId: string; channel: string; ts: string; name: string; on: boolean }; output: { ok: true } }
    /** A Slack-hosted thumbnail as a data: URL (the panel cannot fetch, and Slack wants the token). */
    'file.thumb': { input: { teamId: string; url: string }; output: { dataUrl: string } }
    /** One base64 piece of a file to upload (a request is capped, so files go in pieces). */
    'upload.chunk': { input: { uploadId: string; index: number; data: string }; output: { ok: true } }
    /** Sends the uploaded files to a conversation or thread, with `text` (Slack-encoded) as comment. */
    'upload.send': {
      input: { teamId: string; channel: string; threadTs?: string; text?: string; files: { uploadId: string; name: string; size: number }[]; broadcast?: boolean }
      /** `warning`: the files are sent, sending to the channel too failed (send the text again). */
      output: { ok: true; warning?: string }
    }
    /** The chat a notification left for a panel that comes back (Orca's own notification: no click), once. */
    'notify.pending': { output: { target: NotifyTarget | null } }
  }
  interface PluginPanelEvents {
    /** A workspace was added or removed (by any panel). */
    'ws.changed': { workspaces: Workspace[] }
    /** A message was sent, edited or deleted from any panel: others refresh that conversation. */
    'conv.touched': { teamId: string; channel: string; threadTs: string | null }
    /** A workspace's new activity changed (a search, or a read mark). `recent` only when it changed. */
    'activity.changed': { activity: Omit<Activity, 'recent'> & Partial<Pick<Activity, 'recent'>>; totals: Record<string, Totals> }
    /** A fresher team list than the one answered from the cache is ready: ask team.load again. */
    'team.changed': { teamId: string }
    /** The Threads list loaded after a `stale` answer: ask threads.mine with `kept`. `error`: it failed. */
    'threads.changed': { teamId: string; error?: string }
    /** A native notification was clicked: go to its chat (or thread). */
    'notify.open': { target: NotifyTarget }
    /** A forwarding login ended: `done` (the workspace list follows as ws.changed), `failed` with why, or `cancelled`. */
    'session.state': { teamId: string; state: 'done' | 'failed' | 'cancelled'; error?: string }
  }
}

/** Where a notification leads: a chat, at a message, in its thread when `threadTs` is set.
 *  `channel` null: the workspace's home (the "N more messages" notification). */
export type NotifyTarget = { teamId: string; channel: string | null; ts: string | null; threadTs: string | null }

export type Workspace = {
  teamId: string
  name: string
  /** e.g. https://acme.slack.com/ */
  url: string
  userId: string
  userName: string
  storedIn: 'keychain' | 'storage'
  /** No desktop notifications and no status bar count for this workspace. */
  muted?: boolean
  /** Real forwarding: 'on' a browser session is kept (in the secrets), 'expired' Slack refused it. */
  session?: 'on' | 'expired'
}

export type ConvKind = 'channel' | 'private' | 'dm' | 'group'

export type Conv = {
  id: string
  kind: ConvKind
  /** Channel name without #; for a group DM the Slack name (mpdm-a--b-1); empty for a DM. */
  name: string
  /** DMs only: the other person. */
  userId: string | null
  /** When Slack last changed it (seconds), for an order when no recent message is known. */
  updated?: number
}

export type SlackUser = {
  id: string
  /** The @handle. */
  handle: string
  /** What Slack shows: display name, else real name, else handle. */
  label: string
  realName: string
  /** The job title on the profile; empty when not set. */
  title: string
  /** The profile picture on Slack's CDN; the worker turns it into a data: URL (avatars.get). The
   *  panel gets a short hash of it instead, to see when the picture changes. */
  avatar: string | null
  bot: boolean
  deleted: boolean
}

export type TeamData = {
  teamId: string
  selfId: string
  convs: Conv[]
  users: SlackUser[]
  loadedAt: number
}

export type SlackFile = {
  name: string
  /** The file's page in Slack. */
  url: string | null
  /** Images only: a files.slack.com thumbnail the worker can fetch. */
  thumb: string | null
  /** Images only: the biggest Slack-hosted version, for the full-screen view. */
  full: string | null
  width: number
  height: number
  /** Audio files and voice clips get a player. */
  audio?: boolean
  /** A files.slack.com address the worker downloads (with the token) for the player. */
  download?: string | null
  mimetype?: string
  durationMs?: number
  /** Slack's transcription preview, when it made one. */
  transcript?: string | null
  /** The preview is cut: the full text is in `vtt` (a subtitles file). */
  transcriptMore?: boolean
  vtt?: string | null
}

/** A link preview Slack made (an "unfurl"), shown as a card. */
/** A bot's or app's attachment (Linear, GitHub…), drawn as Slack does: a coloured bar, title, fields. */
export type SlackCard = {
  /** The bar's colour, '#rrggbb', or null for the default grey. */
  color: string | null
  pretext: string
  title: string
  titleLink: string | null
  /** Slack text (mrkdwn): mentions, links, styles. */
  text: string
  fields: { title: string; value: string; short: boolean }[]
  footer: string
}

/** A Slack message shared or forwarded into this one, drawn as Slack does: a card that opens it. */
export type SlackShare = {
  /** Who wrote it: a person's id, else null (a bot or an app). */
  user: string | null
  author: string
  /** Where it is: its chat's id and name ('' when Slack gives none). */
  channel: string
  channelName: string
  /** Its time; its thread's first message for a reply, else null. */
  ts: string
  threadTs: string | null
  /** A thread reply, even when Slack leaves out its thread (then it opens in Slack). */
  reply: boolean
  /** Slack text (mrkdwn). */
  text: string
  /** Its address in Slack, for a chat this workspace cannot open. */
  url: string | null
}

/** A picture put straight in a message (a GIF from the picker, a bot's image): public, no token. */
export type SlackImage = { url: string; alt: string; width: number; height: number }

export type SlackPreview = {
  url: string
  title: string
  text: string
  service: string
  /** A public https image; the worker fetches it without the token. */
  thumb: string | null
  /** YouTube, Vimeo, Loom…: the card shows a play sign and opens the video. */
  video: boolean
}

/** Unread messages of one conversation, or (threadTs set) of one thread. */
export type ActivityItem = {
  channel: string
  threadTs: string | null
  count: number
  /** A DM, a group DM, or a message that mentions you (@you, @here, @channel). */
  mention: boolean
  latestTs: string
  preview: { user: string | null; botName: string | null; text: string }
}

export type Activity = {
  teamId: string
  checkedAt: number | null
  /** Why the last search failed, if it did. */
  error: string | null
  /** Newest first. */
  convs: ActivityItem[]
  threads: ActivityItem[]
  /** How many messages the last search looked at (0 = the search finds nothing). */
  scanned: number
  /** The newest message seen per conversation, kept across starts: the sidebar's order. */
  recent: Record<string, string>
  /** Muted channels: no badge and not under New, except a mention of you. */
  muted: string[]
}

export type Totals = { unread: number; mentions: number }

export type SlackReaction = {
  name: string
  count: number
  mine: boolean
  /** Who reacted, as far as Slack lists them (up to 50); `count` can be higher. */
  users: string[]
}

export type SlackMessage = {
  ts: string
  /** Null for bot posts without a user. */
  user: string | null
  /** Bot posts and integrations: the name Slack shows instead of a person. */
  botName: string | null
  /** Slack-encoded text (mrkdwn, <@U…>, &amp;). */
  text: string
  /** Set on thread parents and replies. */
  threadTs: string | null
  replyCount: number
  /** e.g. channel_join, bot_message; null for a plain message. */
  subtype: string | null
  edited: boolean
  /** The text was cut so the page fits in one answer to the panel; Slack has all of it. */
  truncated?: boolean
  files: SlackFile[]
  reactions: SlackReaction[]
  /** Link previews (YouTube, articles), at most 4. */
  previews?: SlackPreview[]
  /** A thread reply also sent to the channel ("replied to a thread"): the thread's first message, cut. */
  root?: { user: string | null; text: string } | null
  /** Bot and app attachments as cards (at most 6). */
  cards?: SlackCard[]
  /** Slack messages shared or forwarded here (at most 4). */
  shares?: SlackShare[]
  /** GIFs and images put in the message (at most 4). */
  images?: SlackImage[]
  /** With cards, shares or images: the text drawn above them (`text` also holds the cards' words). */
  ownText?: string
}

/** One message found by search. */
export type SearchHit = {
  channel: string
  /** The channel's name as search gives it (a DM's is the other person's id): for chats not in the team list. */
  channelName: string
  kind: 'channel' | 'private' | 'dm' | 'group'
  ts: string
  /** A reply's thread; null for a message in the channel. */
  threadTs: string | null
  user: string | null
  botName: string | null
  text: string
}

/** A thread you are in, as Slack's own Threads view lists it. */
export type ThreadItem = {
  channel: string
  /** As search gives it (a DM's is the other person's id): for chats not in the team list. */
  channelName: string
  kind: 'channel' | 'private' | 'dm' | 'group'
  threadTs: string
  root: SlackMessage
  /** The newest reply, shown in the row; null when Slack did not give it, missing in a list kept
   *  from before 0.27.0. Without it the row shows the root. */
  last?: SlackMessage | null
  replyCount: number
  latestReply: string
  /** Who replied (up to 5), for the row's faces. */
  replyUsers: string[]
}

export type SearchPage = {
  hits: SearchHit[]
  total: number
  page: number
  pages: number
  users: SlackUser[]
}

export type HistoryPage = {
  messages: SlackMessage[]
  /** Older messages exist before the first one. */
  hasMore: boolean
  /** People in these messages missing from team.load (other orgs, new joiners). */
  users: SlackUser[]
  /** With `readMark`: read up to here before this open (the "New messages" line), null if unknown. */
  lastRead?: string | null
}
