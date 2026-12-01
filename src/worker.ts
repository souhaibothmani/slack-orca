// The plugin's own worker: the only part that talks to Slack (panel frames have no network).
// Orca starts it on the panel's first plugin.request and transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import type { Conv, HistoryPage, SlackMessage, SlackUser, TeamData, Workspace } from './protocol'

const API = 'https://slack.com/api/'
const LIST_KEY = 'workspaces'
const tokenKey = (teamId: string) => `token.${teamId}`
/** Channels and people change slowly: a panel opening inside this window reuses the last load. */
const CACHE_MS = 5 * 60_000
/** What the panel needs; auth.test returns the token's scopes, checked on connect. */
export const SCOPES = [
  'channels:read',
  'groups:read',
  'im:read',
  'mpim:read',
  'channels:history',
  'groups:history',
  'im:history',
  'mpim:history',
  'users:read',
  'chat:write'
]

type Fail = Error & { code?: string; slack?: string }

function fail(code: string, message: string, slack?: string): Fail {
  const error: Fail = new Error(message)
  error.code = code
  if (slack) error.slack = slack
  return error
}

const AUTH_ERRORS = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'])

type Raw = Record<string, any>

/** One Web API call: POST form body, Bearer token. Answers the JSON and the granted scopes. */
async function slack(token: string, method: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<Raw> {
  const body = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v))
  let response: Response
  try {
    response = await fetch(API + method, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw fail('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
  }
  if (response.status === 429) {
    const wait = response.headers.get('Retry-After') ?? '30'
    throw fail('rate_limited', `Slack asks to slow down (${method}). Try again in ${wait} s.`, 'ratelimited')
  }
  let json: Raw
  try {
    json = (await response.json()) as Raw
  } catch {
    throw fail('action_failed', `Slack answered ${response.status} to ${method} with no JSON.`)
  }
  if (json.ok) {
    json.__scopes = response.headers.get('x-oauth-scopes') ?? ''
    return json
  }
  const error = String(json.error ?? `http_${response.status}`)
  if (AUTH_ERRORS.has(error)) throw fail('not_permitted', `Slack refused the token (${error}). Connect this workspace again.`, error)
  if (error === 'missing_scope')
    throw fail('not_permitted', `The Slack app lacks the scope ${json.needed ?? '?'}. Add it under User Token Scopes, reinstall, and connect again.`, error)
  if (error === 'ratelimited') throw fail('rate_limited', `Slack asks to slow down (${method}).`, error)
  throw fail('action_failed', `Slack answered ${method}: ${error}`, error)
}

/**
 * Follows next_cursor up to `pages` pages and joins the `field` arrays. `partial`: a rate limit
 * after the first page keeps what came in (a very big workspace's people list) instead of failing.
 */
async function paged(token: string, method: string, field: string, params: Record<string, string | number | boolean>, pages: number, partial = false): Promise<Raw[]> {
  const out: Raw[] = []
  let cursor = ''
  for (let i = 0; i < pages; i++) {
    let page: Raw
    try {
      page = await slack(token, method, { ...params, cursor: cursor || undefined })
    } catch (error) {
      if (partial && out.length && (error as Fail).code === 'rate_limited') break
      throw error
    }
    out.push(...((page[field] as Raw[]) ?? []))
    cursor = page.response_metadata?.next_cursor ?? ''
    if (!cursor) break
  }
  return out
}

export function toUser(raw: Raw): SlackUser {
  const profile = raw.profile ?? {}
  const handle = String(raw.name ?? raw.id)
  const realName = String(profile.real_name || raw.real_name || '')
  return {
    id: String(raw.id),
    handle,
    label: String(profile.display_name || realName || handle),
    realName,
    bot: Boolean(raw.is_bot) || raw.id === 'USLACKBOT',
    deleted: Boolean(raw.deleted)
  }
}

export function toConv(raw: Raw): Conv {
  const kind = raw.is_im ? 'dm' : raw.is_mpim ? 'group' : raw.is_private || raw.is_group ? 'private' : 'channel'
  return { id: String(raw.id), kind, name: kind === 'dm' ? '' : String(raw.name ?? ''), userId: kind === 'dm' ? String(raw.user ?? '') : null }
}

export function toMessage(raw: Raw, selfId: string): SlackMessage {
  // Bots and integrations often put their content in attachments; show it after the text.
  const extra = ((raw.attachments as Raw[]) ?? [])
    .map((a) => [a.pretext, a.title, a.text || a.fallback].filter(Boolean).join('\n'))
    .filter((t) => t && t !== raw.text)
  const text = [raw.text ?? '', ...extra].filter(Boolean).join('\n')
  const user = raw.user ? String(raw.user) : null
  return {
    ts: String(raw.ts),
    user,
    botName: !user || raw.subtype === 'bot_message' ? String(raw.bot_profile?.name || raw.username || 'bot') : null,
    text,
    threadTs: raw.thread_ts ? String(raw.thread_ts) : null,
    replyCount: Number(raw.reply_count ?? 0),
    subtype: raw.subtype ? String(raw.subtype) : null,
    edited: Boolean(raw.edited),
    files: ((raw.files as Raw[]) ?? []).map((f) => ({
      name: f.mode === 'tombstone' ? 'Deleted file' : String(f.name || f.title || 'file'),
      url: f.permalink ? String(f.permalink) : null
    })),
    reactions: ((raw.reactions as Raw[]) ?? []).map((r) => ({
      name: String(r.name),
      count: Number(r.count ?? 0),
      mine: Array.isArray(r.users) && r.users.includes(selfId)
    }))
  }
}

/** Slack accepts up to 40,000 characters; longer text is cut, so refuse it instead. */
function cleanText(text: unknown): string {
  const value = typeof text === 'string' ? text : ''
  if (!value.trim()) throw fail('invalid_params', 'Write a message first.')
  if (value.length > 40_000) throw fail('invalid_params', 'The message is longer than 40,000 characters.')
  return value
}

const isTs = (value: unknown): value is string => typeof value === 'string' && /^\d+\.\d+$/.test(value)
const isId = (value: unknown): value is string => typeof value === 'string' && /^[A-Z0-9]+$/.test(value)

export default function activate(orca: OrcaWorkerApi): void {
  const teams = new Map<string, TeamData>()
  const loading = new Map<string, Promise<TeamData>>()
  /** Rises on every connect and disconnect of a workspace: a load that started before is dropped. */
  const generation = new Map<string, number>()
  const bump = (teamId: string) => {
    generation.set(teamId, (generation.get(teamId) ?? 0) + 1)
    // The next team.load starts afresh instead of joining a load that will now fail.
    loading.delete(teamId)
  }
  /** People users.info found, per workspace, kept even when the team list is not cached. */
  const seen = new Map<string, Map<string, SlackUser>>()
  /** Ids Slack says do not exist: asked once per worker life, not on every poll. */
  const unknown = new Set<string>()

  async function useKeychain(): Promise<boolean> {
    try {
      const { status } = await orca.host.call('secrets.protection')
      return status === 'os-keyring'
    } catch {
      return false
    }
  }

  async function list(): Promise<Workspace[]> {
    const stored = await orca.storage.get(LIST_KEY)
    return Array.isArray(stored) ? (stored as unknown as Workspace[]) : []
  }

  async function token(teamId: string): Promise<string> {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    const ws = (await list()).find((w) => w.teamId === teamId)
    if (!ws) throw fail('not_permitted', 'This workspace is not connected.')
    const value = ws.storedIn === 'keychain' ? await orca.secrets.get(tokenKey(teamId)) : await orca.storage.get(tokenKey(teamId))
    if (typeof value !== 'string' || !value) throw fail('not_permitted', `No token kept for ${ws.name}. Connect it again.`)
    return value
  }

  function selfOf(teamId: string, workspaces: Workspace[]): string {
    return workspaces.find((w) => w.teamId === teamId)?.userId ?? ''
  }

  function loadTeam(teamId: string): Promise<TeamData> {
    const running = loading.get(teamId)
    if (running) return running
    // Declared first: the finally below compares against it.
    let work!: Promise<TeamData>
    work = (async () => {
      try {
        const started = generation.get(teamId) ?? 0
        const key = await token(teamId)
        const [convs, users] = await Promise.all([
          paged(key, 'users.conversations', 'channels', { types: 'public_channel,private_channel,mpim,im', exclude_archived: true, limit: 200 }, 25),
          paged(key, 'users.list', 'members', { limit: 200 }, 50, true)
        ])
        if ((generation.get(teamId) ?? 0) !== started) throw fail('conflict', 'The workspace was connected again while loading. Refresh.')
        const data: TeamData = {
          teamId,
          selfId: selfOf(teamId, await list()),
          convs: convs.filter((c) => !c.is_user_deleted).map(toConv),
          users: users.map(toUser),
          loadedAt: Date.now()
        }
        teams.set(teamId, data)
        return data
      } finally {
        // A load dropped by bump() must not remove the newer one that replaced it.
        if (loading.get(teamId) === work) loading.delete(teamId)
      }
    })()
    loading.set(teamId, work)
    return work
  }

  /** People a page mentions or shows who are not in the cached team list: users.info each. */
  async function missingUsers(teamId: string, key: string, messages: SlackMessage[]): Promise<SlackUser[]> {
    const found = seen.get(teamId) ?? new Map<string, SlackUser>()
    seen.set(teamId, found)
    const team = teams.get(teamId)
    // Without the team list (the worker restarted) the panel may still lack these people: send the
    // ones found before again, and look up the rest once.
    const known = new Set(team?.users.map((u) => u.id) ?? [])
    const ids = new Set<string>()
    for (const m of messages) {
      if (m.user) ids.add(m.user)
      for (const match of m.text.matchAll(/<@([UW][A-Z0-9]+)/g)) ids.add(match[1])
    }
    const missing = [...ids].filter((id) => !known.has(id))
    const wanted = missing.filter((id) => !found.has(id) && !unknown.has(id)).slice(0, 20)
    await Promise.all(
      wanted.map(async (id) => {
        try {
          found.set(id, toUser((await slack(key, 'users.info', { user: id })).user))
        } catch (error) {
          // Only a definite "no such person" is remembered; a rate limit or a network error retries.
          const slackError = (error as Fail).slack
          if (slackError === 'user_not_found' || slackError === 'user_not_visible') unknown.add(id)
        }
      })
    )
    return missing.map((id) => found.get(id)).filter((u): u is SlackUser => u !== undefined)
  }

  orca.panels.handle('ws.list', async () => ({ workspaces: await list() }))

  orca.panels.handle('ws.connect', async ({ token: value }) => {
    const clean = String(value ?? '').trim().replace(/^Bearer\s+/i, '')
    if (!clean) throw fail('invalid_params', 'Paste a token first.')
    if (clean.startsWith('xoxb-')) throw fail('invalid_params', 'This is a bot token (xoxb-). Paste the User OAuth Token (xoxp-).')
    if (!clean.startsWith('xoxp-')) throw fail('invalid_params', 'A user token starts with xoxp-.')
    const auth = await slack(clean, 'auth.test')
    const granted = new Set(String(auth.__scopes).split(',').map((s) => s.trim()))
    const missing = SCOPES.filter((s) => !granted.has(s))
    if (granted.size > 1 && missing.length)
      throw fail('invalid_params', `The token lacks these User Token Scopes: ${missing.join(', ')}. Add them, reinstall the app, and paste the new token.`)
    const keychain = await useKeychain()
    const workspace: Workspace = {
      teamId: String(auth.team_id),
      name: String(auth.team ?? auth.team_id),
      url: String(auth.url ?? ''),
      userId: String(auth.user_id),
      userName: String(auth.user ?? ''),
      storedIn: keychain ? 'keychain' : 'storage'
    }
    if (keychain) {
      await orca.secrets.set(tokenKey(workspace.teamId), clean)
      await orca.storage.delete(tokenKey(workspace.teamId))
    } else {
      await orca.storage.set(tokenKey(workspace.teamId), clean)
    }
    bump(workspace.teamId)
    const others = (await list()).filter((w) => w.teamId !== workspace.teamId)
    const workspaces = [...others, workspace]
    await orca.storage.set(LIST_KEY, workspaces as unknown as never)
    teams.delete(workspace.teamId)
    orca.panels.post('ws.changed', { workspaces })
    orca.log(`connected ${workspace.name}, token kept in ${workspace.storedIn}`)
    return { workspace, workspaces }
  })

  orca.panels.handle('ws.disconnect', async ({ teamId }) => {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    bump(teamId)
    await orca.secrets.delete(tokenKey(teamId)).catch(() => undefined)
    await orca.storage.delete(tokenKey(teamId))
    const workspaces = (await list()).filter((w) => w.teamId !== teamId)
    await orca.storage.set(LIST_KEY, workspaces as unknown as never)
    teams.delete(teamId)
    orca.panels.post('ws.changed', { workspaces })
    return { workspaces }
  })

  orca.panels.handle('team.load', async ({ teamId, fresh }) => {
    const cached = teams.get(teamId)
    if (!fresh && cached && Date.now() - cached.loadedAt < CACHE_MS) return cached
    return loadTeam(teamId)
  })

  orca.panels.handle('history.load', async ({ teamId, channel, before }): Promise<HistoryPage> => {
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    if (before !== undefined && !isTs(before)) throw fail('invalid_params', 'Bad message time.')
    const key = await token(teamId)
    const raw = await slack(key, 'conversations.history', { channel, limit: 50, latest: before })
    const selfId = selfOf(teamId, await list())
    const messages = ((raw.messages as Raw[]) ?? []).map((m) => toMessage(m, selfId)).reverse()
    return { messages, hasMore: Boolean(raw.has_more), users: await missingUsers(teamId, key, messages) }
  })

  orca.panels.handle('thread.load', async ({ teamId, channel, ts }): Promise<HistoryPage> => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown thread.')
    const key = await token(teamId)
    const raw = await paged(key, 'conversations.replies', 'messages', { channel, ts, limit: 200 }, 5)
    const selfId = selfOf(teamId, await list())
    const messages = raw.map((m) => toMessage(m, selfId))
    return { messages, hasMore: false, users: await missingUsers(teamId, key, messages) }
  })

  orca.panels.handle('message.send', async ({ teamId, channel, text, threadTs, broadcast }) => {
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    if (threadTs !== undefined && !isTs(threadTs)) throw fail('invalid_params', 'Bad thread.')
    const body = cleanText(text)
    const key = await token(teamId)
    const raw = await slack(key, 'chat.postMessage', {
      channel,
      text: body,
      thread_ts: threadTs,
      reply_broadcast: threadTs && broadcast ? true : undefined
    })
    const message = toMessage(raw.message ?? { ts: raw.ts, text: body, user: selfOf(teamId, await list()) }, '')
    orca.panels.post('conv.touched', { teamId, channel, threadTs: threadTs ?? null })
    return { message }
  })

  orca.panels.handle('message.edit', async ({ teamId, channel, ts, text }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown message.')
    const body = cleanText(text)
    const key = await token(teamId)
    const raw = await slack(key, 'chat.update', { channel, ts, text: body })
    const self = selfOf(teamId, await list())
    const message = toMessage({ ts, user: self, ...(raw.message ?? {}), text: raw.text ?? body, edited: { ts: raw.ts } }, self)
    orca.panels.post('conv.touched', { teamId, channel, threadTs: message.threadTs })
    return { message }
  })

  orca.panels.handle('message.delete', async ({ teamId, channel, ts }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown message.')
    await slack(await token(teamId), 'chat.delete', { channel, ts })
    orca.panels.post('conv.touched', { teamId, channel, threadTs: null })
    return { ok: true as const }
  })
}
