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
    /** One page of a conversation, oldest first. No `before` = the newest page. */
    'history.load': { input: { teamId: string; channel: string; before?: string }; output: HistoryPage }
    /** A thread: its parent first, then the replies. */
    'thread.load': { input: { teamId: string; channel: string; ts: string }; output: HistoryPage }
    /** `text` is already Slack-encoded (mentions as <@U…>, & < > escaped). */
    'message.send': {
      input: { teamId: string; channel: string; text: string; threadTs?: string; broadcast?: boolean }
      output: { message: SlackMessage }
    }
    'message.edit': { input: { teamId: string; channel: string; ts: string; text: string }; output: { message: SlackMessage } }
    'message.delete': { input: { teamId: string; channel: string; ts: string }; output: { ok: true } }
  }
  interface PluginPanelEvents {
    /** A workspace was added or removed (by any panel). */
    'ws.changed': { workspaces: Workspace[] }
    /** A message was sent, edited or deleted from any panel: others refresh that conversation. */
    'conv.touched': { teamId: string; channel: string; threadTs: string | null }
  }
}

export type Workspace = {
  teamId: string
  name: string
  /** e.g. https://acme.slack.com/ */
  url: string
  userId: string
  userName: string
  storedIn: 'keychain' | 'storage'
}

export type ConvKind = 'channel' | 'private' | 'dm' | 'group'

export type Conv = {
  id: string
  kind: ConvKind
  /** Channel name without #; for a group DM the Slack name (mpdm-a--b-1); empty for a DM. */
  name: string
  /** DMs only: the other person. */
  userId: string | null
}

export type SlackUser = {
  id: string
  /** The @handle. */
  handle: string
  /** What Slack shows: display name, else real name, else handle. */
  label: string
  realName: string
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

export type SlackFile = { name: string; url: string | null }

export type SlackReaction = { name: string; count: number; mine: boolean }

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
  files: SlackFile[]
  reactions: SlackReaction[]
}

export type HistoryPage = {
  messages: SlackMessage[]
  /** Older messages exist before the first one. */
  hasMore: boolean
  /** People in these messages missing from team.load (other orgs, new joiners). */
  users: SlackUser[]
}
