// The plugin's own worker: the only part that talks to Slack (panel frames have no network).
// Orca starts it on the panel's first plugin.request and transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import type { Activity, ActivityItem, Conv, HistoryPage, NotifyTarget, SearchHit, SlackCard, SlackFile, SlackImage, SlackMessage, SlackPreview, SlackShare, SlackUser, TeamData, ThreadItem, Totals, Workspace } from './protocol'
import { createNotifier, focusedWorktree, openInOrca } from './notify.ts'
import { clearCopies, copyToClipboard } from './clip.ts'
import type { ClipFile } from './clip.ts'
import { COPY_MAX_BYTES, COPY_MAX_MESSAGES, copyText, pickFiles, textFileName } from './copymsg.ts'
import type { CopyPart, WantedFile } from './copymsg.ts'
import type { Note, NotifierOptions } from './notify.ts'
import { SESSION_GONE, browserLogin, clearOldProfiles, findBrowser, pastedSession, sameAccount, sessionApi, sessionCall, shareParams } from './session.ts'
import type { Browser, LoginOptions, Session } from './session.ts'

const API = 'https://slack.com/api/'
const LIST_KEY = 'workspaces'
const tokenKey = (teamId: string) => `token.${teamId}`
/** The browser session for real forwarding (src/session.ts): only ever in Orca's secrets. */
const sessionKey = (teamId: string) => `session.${teamId}`
/** The forwarding login waits this long for the person to log in in the browser. */
export const LOGIN_MS = 5 * 60_000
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
  'chat:write',
  // v0.2: new activity, opening DMs, mark as read, reactions, images, uploads.
  'search:read',
  'im:write',
  'channels:write',
  'groups:write',
  'mpim:write',
  'reactions:write',
  'files:read',
  'files:write'
]
/** The search loop refreshes its channel list this often; a new DM is known from the search itself. */
const TEAM_REFRESH_MS = 20 * 60_000
/**
 * In the manifest, used when the token has it, never required: team:read gives the workspace logo,
 * reactions:read the reactions you gave (your most used emoji).
 */
export const OPTIONAL_SCOPES = ['team:read', 'reactions:read']
/** Your reactions read for your most used emoji: the newest this many items (100 a page). */
const REACTION_PAGES = 10
/** The worker looks for new messages in every connected workspace this often. */
export const ACTIVITY_MS = 20_000
/** Only Slack's own file host ever sees the token (file object docs: "Only send this header to a Slack file host"). */
const FILE_HOST = /^https:\/\/files\.slack\.com\//
/** The answer to the panel is capped at 1 MiB: base64 makes 700 KiB about 950 KB. */
const THUMB_MAX = 700 * 1024
/** Profile pictures are public files on Slack's CDN (or Gravatar): fetched without the token. */
const AVATAR_HOST = /^https:\/\/(avatars\.slack-edge\.com|a\.slack-edge\.com|ca\.slack-edge\.com|secure\.gravatar\.com)\//
const AVATAR_MAX = 60 * 1024
/** One avatars.get answer stays under the 1 MiB cap: people left out are asked again by the panel. */
const AVATARS_ANSWER_MAX = 750 * 1024
const AVATARS_KEPT = 400
/** The newest page of this many recent chats is kept, so a chat opens at once. */
const HISTORY_KEPT = 12
const UPLOAD_MAX = 20 * 1024 * 1024
/** A piece is 45 KiB of file, 61,440 in base64 (Orca caps a request at 66,560 bytes); 20 MiB is about 456 pieces. */
const CHUNK_MAX = 64_000
const CHUNKS_MAX = 512
/** Orca caps an answer at 1 MiB: a page of messages is shortened to stay under this. */
const PAGE_MAX_BYTES = 900_000
const SHORT_TEXT = 4_000
/** Storage writes wait this long and go once per key: a chat polled every 6 s writes at most this often. */
const WRITE_MS = 4_000
/** Threads kept in memory (not on disk), so one opened again shows at once. */
const THREADS_KEPT = 20
/** A thread poll asks only for new replies; this often it reads the whole thread again (edits, deletes). */
const THREAD_FULL_MS = 60_000
/** Read marks older than this are dropped: the activity search looks two days back only. */
const MARK_MAX_MS = 14 * 24 * 60 * 60_000
/** People found by users.info, and ids Slack does not know, kept per worker life at most. */
const PEOPLE_KEPT = 2000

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
async function slack(
  token: string,
  method: string,
  params: Record<string, string | number | boolean | undefined> = {},
  signal?: AbortSignal
): Promise<Raw> {
  const body = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v))
  let response: Response
  try {
    response = await fetch(API + method, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(20_000)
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
async function paged(token: string, method: string, field: string, params: Record<string, string | number | boolean>, pages: number, partial = false): Promise<Raw[] & { cut?: boolean }> {
  const out: Raw[] & { cut?: boolean } = []
  let cursor = ''
  for (let i = 0; i < pages; i++) {
    let page: Raw
    try {
      page = await slack(token, method, { ...params, cursor: cursor || undefined })
    } catch (error) {
      if (partial && out.length && (error as Fail).code === 'rate_limited') {
        out.cut = true
        break
      }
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
    title: String(profile.title ?? ''),
    avatar: typeof profile.image_72 === 'string' && AVATAR_HOST.test(profile.image_72) ? profile.image_72 : typeof profile.image_48 === 'string' && AVATAR_HOST.test(profile.image_48) ? profile.image_48 : null,
    bot: Boolean(raw.is_bot) || raw.id === 'USLACKBOT',
    deleted: Boolean(raw.deleted)
  }
}

export function toConv(raw: Raw): Conv {
  const kind = raw.is_im ? 'dm' : raw.is_mpim ? 'group' : raw.is_private || raw.is_group ? 'private' : 'channel'
  // Slack's own "changed" time (ms), else the creation (s): an order for chats with no recent message.
  const updated = Number(raw.updated) > 0 ? Math.floor(Number(raw.updated) / 1000) : Number(raw.created) > 0 ? Number(raw.created) : 0
  return { id: String(raw.id), kind, name: kind === 'dm' ? '' : String(raw.name ?? ''), userId: kind === 'dm' ? String(raw.user ?? '') : null, updated }
}

/** A link preview Slack made (an "unfurl": YouTube, an article): shown as a card, not as text. */
function toPreview(a: Raw): SlackPreview | null {
  const url = String(a.original_url || a.from_url || a.title_link || '')
  if (!/^https?:\/\//i.test(url)) return null
  const thumb = String(a.thumb_url || a.image_url || '')
  return {
    url,
    title: String(a.title ?? '').slice(0, 300),
    text: String(a.text ?? '').slice(0, 400),
    service: String(a.service_name ?? '').slice(0, 80),
    thumb: /^https:\/\//i.test(thumb) ? thumb : null,
    video: Boolean(a.video_html || a.video_url) || /youtube\.com|youtu\.be|vimeo\.com|loom\.com/i.test(url)
  }
}

const BAR_COLORS: Record<string, string> = { good: '#2eb67d', warning: '#ecb22e', danger: '#e01e5a' }
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
/** A list from Slack's JSON, or none: a malformed field never breaks the whole page. */
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])

/** A picture's public https address (no token goes with it), or null. */
function imageOf(url: unknown, alt: unknown, w: unknown, hgt: unknown): SlackImage | null {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return null
  return { url, alt: str(alt, 200), width: Number(w) || 0, height: Number(hgt) || 0 }
}

/** Text of a block element: mrkdwn or plain_text objects. */
const blockText = (t: Raw | undefined): string => (t && typeof t.text === 'string' ? t.text : '')

const escapeMrkdwn = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const SAFE_ID = /^[A-Z0-9]{2,30}$/

/** One element of a rich_text section as Slack text: styles, links, mentions, emoji. */
function richElement(e: Raw): string {
  if (e.type === 'text') {
    const v = escapeMrkdwn(String(e.text ?? ''))
    const s = (e.style ?? {}) as Raw
    if (s.code) return v.split('\n').map((l) => (l.trim() ? l.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1`$2`$3') : l)).join('\n')
    // Spaces stay outside the marks and each line gets its own, or the panel does not see them as styles.
    const wrap = (t: string, mark: string) => t.split('\n').map((l) => (l.trim() ? l.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${mark}$2${mark}$3`) : l)).join('\n')
    return [s.strike && '~', s.italic && '_', s.bold && '*'].reduce((t: string, mark) => (mark ? wrap(t, mark) : t), v)
  }
  if (e.type === 'link' && typeof e.url === 'string') {
    const label = typeof e.text === 'string' && e.text ? `|${escapeMrkdwn(e.text).replace(/\|/g, '')}` : ''
    return `<${escapeMrkdwn(e.url).replace(/\|/g, '%7C')}${label}>`
  }
  if (e.type === 'user' && SAFE_ID.test(String(e.user_id))) return `<@${e.user_id}>`
  if (e.type === 'channel' && SAFE_ID.test(String(e.channel_id))) return `<#${e.channel_id}>`
  if (e.type === 'usergroup' && SAFE_ID.test(String(e.usergroup_id))) return `<!subteam^${e.usergroup_id}>`
  if (e.type === 'broadcast' && ['here', 'channel', 'everyone'].includes(String(e.range))) return `<!${e.range}>`
  if (e.type === 'emoji' && /^[a-z0-9_+'-]+$/.test(String(e.name))) return `:${e.name}${e.skin_tone ? `::skin-tone-${Number(e.skin_tone)}` : ''}:`
  if (e.type === 'date') return escapeMrkdwn(String(e.fallback ?? ''))
  if (e.type === 'color') return escapeMrkdwn(String(e.value ?? ''))
  return ''
}

const richSection = (s: Raw): string => arr(s.elements).map(richElement).join('')
/** An element inside a code block: its words and links, no marks (a code block shows them as typed). */
const prePlain = (e: Raw): string => (e.type === 'text' ? escapeMrkdwn(String(e.text ?? '')) : e.type === 'link' ? escapeMrkdwn(String(e.text || e.url || '')) : richElement(e))

/**
 * A message's rich_text blocks as Slack text, with each list item on its own line: "• " or "1. ",
 * 4 spaces per level. Null when the blocks have no list: Slack's own text is then the same.
 */
export function richListText(blocks: unknown): string | null {
  const rich = arr(blocks).filter((b) => b.type === 'rich_text')
  if (!rich.some((b) => arr(b.elements).some((e) => e.type === 'rich_text_list'))) return null
  const parts: string[] = []
  for (const b of rich) {
    for (const e of arr(b.elements).slice(0, 200)) {
      if (e.type === 'rich_text_section') parts.push(richSection(e).replace(/\n$/, ''))
      else if (e.type === 'rich_text_preformatted') parts.push('```\n' + arr(e.elements).map(prePlain).join('').replace(/```/g, '`\u200b``').replace(/\n$/, '') + '\n```')
      else if (e.type === 'rich_text_quote') parts.push(richSection(e).replace(/\n$/, '').split('\n').map((l) => `&gt; ${l}`).join('\n'))
      else if (e.type === 'rich_text_list') {
        const indent = '    '.repeat(Math.min(Math.max(Number(e.indent) || 0, 0), 8))
        const start = Math.max(Number(e.offset) || 0, 0)
        arr(e.elements).forEach((item, i) => {
          const marker = e.style === 'ordered' ? `${start + i + 1}. ` : '• '
          // A line break inside an item stays in the item.
          parts.push(indent + marker + richSection(item).replace(/\n$/, '').replace(/\n/g, `\n${indent}   `))
        })
      }
    }
  }
  return parts.join('\n')
}

/**
 * An app's attachment as Slack draws it: bar, pretext, title, text, fields, footer. Blocks inside
 * it (Linear, Jira…) add their sections, fields and context lines; buttons and menus are left out.
 */
export function toCard(a: Raw, images: SlackImage[]): SlackCard | null {
  const raw = String(a.color ?? '').trim()
  const hex = raw.replace('#', '')
  const color = BAR_COLORS[raw] ?? (/^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : /^[0-9a-f]{3}$/i.test(hex) ? `#${[...hex].map((c) => c + c).join('')}` : null)
  const texts: string[] = a.text ? [str(a.text, 3000)] : []
  const fields: SlackCard['fields'] = arr(a.fields).slice(0, 12).map((f) => ({ title: str(f.title, 200), value: str(f.value, 1000), short: Boolean(f.short) }))
  const footers: string[] = a.footer ? [str(a.footer, 300)] : []
  let title = str(a.title, 500)
  for (const b of arr(a.blocks).slice(0, 30)) {
    if (b.type === 'header' && !title) title = blockText(b.text).slice(0, 500)
    else if (b.type === 'section') {
      const t = blockText(b.text)
      if (t) texts.push(t.slice(0, 3000))
      for (const f of arr(b.fields).slice(0, 10)) {
        // "*Priority*\nMedium": a label and its value, as Slack shows them side by side.
        const v = blockText(f)
        const m = /^\*([^*\n]{1,80})\*\s*\n([\s\S]*)$/.exec(v)
        fields.push(m ? { title: m[1], value: m[2].slice(0, 1000), short: true } : { title: '', value: v.slice(0, 1000), short: true })
      }
    } else if (b.type === 'context') {
      const line = arr(b.elements).map((e) => blockText(e)).filter(Boolean).join(' ')
      if (line) footers.push(line.slice(0, 300))
    } else if (b.type === 'image') {
      const img = imageOf(b.image_url, b.alt_text, 0, 0)
      if (img) images.push(img)
    }
  }
  const img = imageOf(a.image_url, a.title || a.fallback, a.image_width, a.image_height)
  if (img) images.push(img)
  const link = typeof a.title_link === 'string' && /^https?:\/\//i.test(a.title_link) ? a.title_link : null
  // GitHub, Jira…: who it is about, as a bold line above the title.
  const author = str(a.author_name, 200)
  const card: SlackCard = { color, pretext: [str(a.pretext, 1000), author ? `*${author}*` : ''].filter(Boolean).join('\n'), title, titleLink: link, text: texts.join('\n'), fields: fields.slice(0, 12), footer: footers.join(' · ') }
  const empty = !card.pretext && !card.title && !card.text && !card.fields.length && !card.footer
  // Only a picture (a GIF): the picture is enough. Only a fallback: that text, as before.
  if (empty && img) return null
  if (empty) card.text = str(a.fallback, 3000)
  return card.text || !empty ? card : null
}

const TS = /^\d{1,12}\.\d{1,8}$/
const ID = /^[CDG][A-Z0-9]{2,30}$/

/**
 * A shared or forwarded Slack message as a card: who, where, the words and where it leads. Its
 * address gives the chat and thread when Slack leaves the fields out; null with no chat to open.
 */
export function toShare(a: Raw): SlackShare | null {
  const url = [a.from_url, a.original_url, a.author_link].find((u) => typeof u === 'string' && /^https:\/\/[^/]+\.slack\.com\/archives\//i.test(u)) as string | undefined
  const m = url ? /\/archives\/([A-Z0-9]+)(?:\/p(\d{10})(\d{6}))?(?:\?(.*))?/.exec(url) : null
  const q = new URLSearchParams(m?.[4] ?? '')
  const channel = [a.channel_id, m?.[1], q.get('cid')].find((c) => typeof c === 'string' && ID.test(c)) as string | undefined
  const ts = [a.ts, m?.[2] ? `${m[2]}.${m[3]}` : ''].map(String).find((t) => TS.test(t))
  if (!channel || !ts) return null
  const thread = [a.thread_ts, q.get('thread_ts')].map((t) => String(t ?? '')).find((t) => TS.test(t)) ?? null
  const user = typeof a.author_id === 'string' && /^[UW][A-Z0-9]+$/.test(a.author_id) ? a.author_id : null
  return {
    user,
    author: str(a.author_name || a.author_subname, 200),
    channel,
    channelName: str(a.channel_name, 200),
    ts,
    threadTs: thread && thread !== ts ? thread : null,
    reply: Boolean(a.is_reply_unfurl) || Boolean(thread && thread !== ts),
    // Not the fallback: it repeats the date and the author ("[date] Name: words").
    text: str(a.text, 4000),
    url: url ?? null
  }
}

export function toMessage(raw: Raw, selfId: string): SlackMessage {
  const attachments = arr(raw.attachments)
  // A link's card; a shared or forwarded Slack message is a share card (see toShare).
  const isCard = (a: Raw) => Boolean(a.from_url || a.original_url) && !a.is_msg_unfurl && !a.is_share
  const isShared = (a: Raw) => Boolean(a.is_msg_unfurl || a.is_share)
  const previews = attachments.map((a) => (isCard(a) ? toPreview(a) : null)).filter((p): p is SlackPreview => p !== null)
  // Bots and integrations often put their content in attachments: `text` keeps it all (copy, quote,
  // forward, search); the panel draws them as cards and pictures, over `ownText` only.
  const extraOf = (list: Raw[]) =>
    list
      .map((a) => [a.pretext, a.title, a.text || a.fallback].filter(Boolean).join('\n'))
      .filter((t) => t && t !== raw.text)
  const extra = extraOf(attachments.filter((a) => !isCard(a)))
  // Pictures in the message's own blocks (a GIF from Slack's picker), then the apps' attachments.
  const images: SlackImage[] = []
  for (const b of arr(raw.blocks).slice(0, 30)) {
    const img = b.type === 'image' ? imageOf(b.image_url, b.alt_text || blockText(b.title), b.image_width, b.image_height) : null
    if (img) images.push(img)
  }
  const appAttachments = attachments.filter((a) => !isCard(a) && !isShared(a))
  // Shared messages with a chat to open become cards; the rest stay text, as before.
  const sharedList = attachments.filter((a) => !isCard(a) && isShared(a))
  const shares = sharedList.slice(0, 4).map(toShare)
  const sharedText = extraOf(sharedList.filter((_, i) => i >= 4 || !shares[i]))
  const cards = appAttachments
    .slice(0, 6)
    .map((a) => toCard(a, images))
    .filter((c): c is SlackCard => c !== null)
    // An attachment that only repeats the message's text adds nothing.
    .filter((c) => !(c.text === raw.text && !c.title && !c.fields.length && !c.pretext))
  const text = [raw.text ?? '', ...extra].filter(Boolean).join('\n')
  // Past 6 cards, the rest stay as text, as before.
  // Lists come from the blocks: Slack's text may not mark the items. Only when the blocks hold all
  // the words (rich text and pictures): a bot's sections and headers live only in Slack's text.
  const listText = arr(raw.blocks).every((b) => b.type === 'rich_text' || b.type === 'image') ? richListText(raw.blocks) : null
  const ownText = [listText ?? raw.text ?? '', ...sharedText, ...extraOf(appAttachments.slice(6))].filter(Boolean).join('\n')
  const user = raw.user ? String(raw.user) : null
  return {
    ts: String(raw.ts),
    user,
    botName: !user || raw.subtype === 'bot_message' ? String(raw.bot_profile?.name || raw.username || 'bot') : null,
    text,
    threadTs: raw.thread_ts ? String(raw.thread_ts) : null,
    replyCount: Number(raw.reply_count ?? 0),
    subtype: raw.subtype ? String(raw.subtype) : null,
    ...(raw.subtype === 'thread_broadcast'
      ? { root: raw.root ? { user: raw.root.user ? String(raw.root.user) : null, text: String(raw.root.text ?? '').slice(0, 500) } : null }
      : {}),
    edited: Boolean(raw.edited),
    files: ((raw.files as Raw[]) ?? []).map((f) => {
      const thumb = f.thumb_360 || f.thumb_480 || f.thumb_160 || null
      const image = String(f.mimetype ?? '').startsWith('image/') && !f.is_external && typeof thumb === 'string' && FILE_HOST.test(thumb)
      const big = [f.thumb_1024, f.thumb_960, f.thumb_720, f.thumb_480, thumb].find((u) => typeof u === 'string' && FILE_HOST.test(u))
      return {
        name: f.mode === 'tombstone' ? 'Deleted file' : String(f.name || f.title || 'file'),
        url: f.permalink ? String(f.permalink) : null,
        thumb: image ? String(thumb) : null,
        full: image && big ? String(big) : null,
        width: Number(f.thumb_360_w ?? f.thumb_480_w ?? 0),
        height: Number(f.thumb_360_h ?? f.thumb_480_h ?? 0),
        ...audioOf(f)
      }
    }),
    previews: previews.slice(0, 4),
    ...(cards.length ? { cards } : {}),
    ...(images.length ? { images: images.slice(0, 4) } : {}),
    ...(shares.some(Boolean) ? { shares: shares.filter((x): x is SlackShare => x !== null) } : {}),
    ...(cards.length || images.length || shares.some(Boolean) || listText !== null ? { ownText } : {}),
    reactions: ((raw.reactions as Raw[]) ?? []).map((r) => ({
      name: String(r.name),
      count: Number(r.count ?? 0),
      mine: Array.isArray(r.users) && r.users.includes(selfId),
      // Who reacted (Slack may list fewer than `count`): the panel shows them on hover.
      users: Array.isArray(r.users) ? r.users.filter((u: unknown): u is string => typeof u === 'string').slice(0, 50) : []
    }))
  }
}

// ---------- new activity: search results to unread conversations and threads (pure) ----------

/** Slack timestamps compare as numbers; strings keep the microseconds. */
export function cmpTs(a: string, b: string): number {
  const [as, af = ''] = a.split('.')
  const [bs, bf = ''] = b.split('.')
  if (as.length !== bs.length) return as.length - bs.length
  if (as !== bs) return as < bs ? -1 : 1
  const x = af.padEnd(6, '0')
  const y = bf.padEnd(6, '0')
  return x === y ? 0 : x < y ? -1 : 1
}
const maxTs = (a: string | undefined, b: string): string => (!a || cmpTs(b, a) > 0 ? b : a)

/** Messages Slack's apps show as a line, not counted as unread: the panel's isSystem, this list
 *  only when panel/logic.js cannot load. */
const SYSTEM_SUBTYPES = new Set(['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name', 'group_join', 'group_leave', 'group_topic', 'group_purpose', 'channel_archive', 'pinned_item'])

/** The Slack time just before `ts` (one microsecond less): a read mark there leaves `ts` unread. */
export function tsBefore(ts: string): string {
  const [sec, frac = ''] = ts.split('.')
  // Seconds of today times a million stay well under 2^53: exact as a number.
  const micro = Number(sec) * 1_000_000 + Number(frac.padEnd(6, '0').slice(0, 6)) - 1
  if (!(micro >= 0)) return '0.000000'
  return `${Math.floor(micro / 1_000_000)}.${String(micro % 1_000_000).padStart(6, '0')}`
}

export type Hit = {
  channel: string
  ts: string
  threadTs: string | null
  user: string | null
  botName: string | null
  text: string
  /** From the match itself: 'dm' or 'group' (always yours), else null (a channel, maybe not yours). */
  kind: 'dm' | 'group' | null
  /** The message carries files: 'image' when one of them is an image. */
  file?: 'image' | 'file'
}

/** One search.messages match. Matches carry no thread_ts; a reply's permalink has ?thread_ts=. */
export function toHit(match: Raw): Hit | null {
  const channel = match.channel?.id
  if (!isId(channel) || !isTs(match.ts)) return null
  const thread = /[?&]thread_ts=(\d+\.\d+)/.exec(String(match.permalink ?? ''))
  const user = match.user ? String(match.user) : null
  const kind = match.type === 'im' || match.channel?.is_im ? 'dm' : match.type === 'mpim' || match.channel?.is_mpim ? 'group' : null
  const files: Raw[] = Array.isArray(match.files) ? match.files.filter((f: Raw) => f && typeof f === 'object') : []
  const hit: Hit = {
    channel,
    ts: String(match.ts),
    threadTs: thread ? thread[1] : null,
    user,
    botName: user ? null : String(match.username || 'bot'),
    text: String(match.text ?? ''),
    kind
  }
  if (files.length) hit.file = files.some((f) => String(f.mimetype ?? '').startsWith('image/')) ? 'image' : 'file'
  return hit
}

/** A search.messages match for the search screen; null when it is not a message (no channel or ts). */
export function toSearchHit(match: Raw): SearchHit | null {
  const hit = toHit(match)
  if (!hit) return null
  const c = match.channel ?? {}
  const kind = hit.kind ?? (c.is_private || c.is_group ? 'private' : 'channel')
  const fileNames = Array.isArray(match.files) ? match.files.map((f: Raw) => String(f?.name ?? f?.title ?? '')).filter(Boolean) : []
  // A file shared with no words: its names stand for the text. Long texts are cut: 20 hits fit one answer.
  const text = (hit.text || fileNames.join(', ')).slice(0, 4000)
  return { channel: hit.channel, channelName: String(c.name ?? '').slice(0, 200), kind, ts: hit.ts, threadTs: hit.threadTs, user: hit.user, botName: hit.botName, text }
}

export type ActivityState = {
  /** Read up to here, per conversation, as this plugin saw it (opened, or the first look). */
  seen: Record<string, string>
  /** The same per thread: "channel:threadTs". */
  threadSeen: Record<string, string>
  /** "channel:ts" of the alerts already shown, newest last. */
  notified: string[]
  /** The first look sets the marks, so a new install does not flood with old messages. */
  baselined: boolean
  /** The rules of the first look; an older version looks again (see getState). */
  v?: number
}

/** v2: the first look keeps recent thread replies for you and uses Slack's channel read marks. */
export const STATE_VERSION = 2
/** On the first look, replies of the last day in your threads stay new: Slack has no thread read mark. */
const FRESH_THREAD_MS = 24 * 60 * 60_000

export const emptyState = (): ActivityState => ({ seen: {}, threadSeen: {}, notified: [], baselined: false, v: STATE_VERSION })

const isReply = (h: Hit) => h.threadTs !== null && h.threadTs !== h.ts

const namesYou = (h: Hit, selfId: string) => h.text.includes(`<@${selfId}>`) || h.text.includes(`<@${selfId}|`)

function mentions(h: Hit, selfId: string, kind: string | undefined): boolean {
  if (kind === 'dm' || kind === 'group') return true
  return h.text.includes(`<@${selfId}>`) || h.text.includes(`<@${selfId}|`) || /<!(here|channel|everyone)[|>]/.test(h.text)
}

/**
 * The marks of a first look. A conversation Slack gives a read mark for (`slackRead`) keeps it, so
 * what is unread in Slack is unread here. Without one, what was found counts as read. Slack has no
 * read mark for threads: replies of the last day in threads you are in (or that mention you) stay
 * new, older ones count as read. Nothing found here alerts. Answers a new state.
 */
export function baseline(hits: Hit[], state: ActivityState, slackRead: Record<string, string>, selfId = '', now = Date.now()): ActivityState {
  const next: ActivityState = { seen: { ...state.seen }, threadSeen: { ...state.threadSeen }, notified: [...state.notified], baselined: true, v: STATE_VERSION }
  const participated = new Set(hits.filter((h) => h.user === selfId).map((h) => `${h.channel}:${h.threadTs ?? h.ts}`))
  const since = (now - FRESH_THREAD_MS) / 1000
  // Slack's mark becomes the plugin's own, so it survives a worker restart (Slack's are only in memory).
  for (const [channel, ts] of Object.entries(slackRead)) if (ts) next.seen[channel] = maxTs(next.seen[channel], ts)
  for (const h of hits) {
    if (isReply(h)) {
      const key = `${h.channel}:${h.threadTs}`
      const mine = participated.has(key) || mentions(h, selfId, h.kind ?? undefined)
      if (!(mine && Number(h.ts.split('.')[0]) >= since)) next.threadSeen[key] = maxTs(next.threadSeen[key], h.ts)
    } else if (!slackRead[h.channel]) next.seen[h.channel] = maxTs(next.seen[h.channel], h.ts)
    next.notified.push(`${h.channel}:${h.ts}`)
  }
  next.notified = next.notified.slice(-400)
  return next
}

/**
 * Unread conversations and threads from the newest messages of a workspace. A message is unread
 * when it is newer than both read marks (the plugin's and Slack's). Thread replies count only in
 * threads you wrote in or that mention you, as in Slack's Threads view. `alerts` are the unread
 * DMs and mentions not shown before.
 */
export function compute(
  hits: Hit[],
  state: ActivityState,
  selfId: string,
  kinds: Map<string, string>,
  slackRead: Record<string, string>,
  muted: Set<string> = new Set()
): { convs: ActivityItem[]; threads: ActivityItem[]; alerts: Hit[] } {
  const participated = new Set<string>()
  /** Your own latest message is a read mark too, as in Slack: you saw what came before it. */
  const mine = new Map<string, string>()
  for (const h of hits) {
    if (h.user !== selfId) continue
    participated.add(`${h.channel}:${h.threadTs ?? h.ts}`)
    const key = isReply(h) ? `${h.channel}:${h.threadTs}` : h.channel
    mine.set(key, maxTs(mine.get(key), h.ts))
  }
  const convs = new Map<string, ActivityItem>()
  const threads = new Map<string, ActivityItem>()
  const notified = new Set(state.notified)
  const alerts: Hit[] = []
  for (const h of hits) {
    const kind = kinds.get(h.channel) ?? h.kind ?? undefined
    if (!kind || h.user === selfId) continue
    const mention = mentions(h, selfId, kind)
    let into: Map<string, ActivityItem>
    let key: string
    if (isReply(h)) {
      key = `${h.channel}:${h.threadTs}`
      if (!participated.has(key) && !mention) continue
      if (cmpTs(h.ts, maxTs(state.threadSeen[key], mine.get(key) ?? '0')) <= 0) continue
      into = threads
    } else {
      key = h.channel
      // A muted channel shows only what names you (@here and @channel do not count, as Slack's
      // muted channels); its threads you are in still count.
      if (muted.has(h.channel) && !namesYou(h, selfId)) continue
      const read = maxTs(maxTs(state.seen[h.channel], slackRead[h.channel] || '0'), mine.get(h.channel) ?? '0')
      if (cmpTs(h.ts, read) <= 0) continue
      into = convs
    }
    const item = into.get(key) ?? { channel: h.channel, threadTs: isReply(h) ? h.threadTs : null, count: 0, mention: false, latestTs: h.ts, preview: { user: h.user, botName: h.botName, text: h.text } }
    item.count += 1
    item.mention ||= mention
    if (cmpTs(h.ts, item.latestTs) >= 0) {
      item.latestTs = h.ts
      item.preview = { user: h.user, botName: h.botName, text: h.text.slice(0, 300) }
    }
    into.set(key, item)
    if (mention && state.baselined && !notified.has(`${h.channel}:${h.ts}`)) alerts.push(h)
  }
  const newest = (a: ActivityItem, b: ActivityItem) => cmpTs(b.latestTs, a.latestTs)
  return { convs: [...convs.values()].sort(newest).slice(0, 40), threads: [...threads.values()].sort(newest).slice(0, 25), alerts }
}

/** Drops read marks older than `maxMs` (by the message time): the state stays small. In place. */
export function pruneMarks(state: ActivityState, now = Date.now(), maxMs = MARK_MAX_MS): ActivityState {
  const since = (now - maxMs) / 1000
  for (const marks of [state.seen, state.threadSeen])
    for (const [k, ts] of Object.entries(marks)) if (!isTs(ts) || Number(ts.split('.')[0]) < since) delete marks[k]
  return state
}

/** Two lists of activity items alike, field by field (cheaper than JSON.stringify on every search). */
export function sameItems(a: ActivityItem[], b: ActivityItem[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.channel !== y.channel || x.threadTs !== y.threadTs || x.count !== y.count || x.mention !== y.mention || x.latestTs !== y.latestTs) return false
    if (x.preview.user !== y.preview.user || x.preview.botName !== y.preview.botName || x.preview.text !== y.preview.text) return false
  }
  return true
}

/** Two flat records of strings alike. */
export function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const k of keys) if (a[k] !== b[k]) return false
  return true
}

/** A short hash of a string (FNV-1a), to tell a changed answer from the same one. */
export function hashOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${text.length}:${(h >>> 0).toString(36)}`
}

/**
 * New replies (from conversations.replies with `oldest`) added to the thread kept: Slack may or may
 * not send the parent again, and only replies after the last one kept are added.
 */
export function mergeReplies(kept: SlackMessage[], fresh: SlackMessage[], threadTs: string): SlackMessage[] {
  const last = kept[kept.length - 1]?.ts ?? threadTs
  const added = fresh.filter((m) => m.ts !== threadTs && cmpTs(m.ts, last) > 0)
  return added.length ? [...kept, ...added] : kept
}

/** What the notification text needs from panel/logic.js: the panel's own reading of Slack text. */
export type TextLogic = {
  indexTeam(team: { users: SlackUser[]; convs: Conv[]; selfId: string }): unknown
  parse(text: string, ctx: unknown): { t: string; v?: string; lines?: unknown[][] }[]
  plain(nodes: unknown[]): string
  isSystem?(m: { subtype?: string | null }): boolean
}

let logicLoad: Promise<TextLogic | null> | null = null
/** The panel's text helpers, loaded once; null if they cannot load (then a simpler reading is used). */
export const loadTextLogic = (): Promise<TextLogic | null> =>
  (logicLoad ??= import('../panel/logic.js').then((m) => m as unknown as TextLogic).catch(() => null))

/** Slack text as readable plain text, the way the panel shows it: names for mentions and
 *  channels, no mrkdwn markers, :emoji: as emoji. Without the panel's helpers: names, no markers. */
export function readable(text: string, team: { users: SlackUser[]; convs: Conv[]; selfId: string }, logic: TextLogic | null, keepLines = false): string {
  // `keepLines` (Copy message): a link keeps its address beside its words ("the doc (https://…)").
  if (keepLines) text = text.replace(/<((?:https?|mailto):[^|>\s]+)\|([^>]+)>/g, (_, url: string, label: string) => (label === url ? `<${url}>` : `${label} (${url})`))
  if (logic) {
    try {
      const ctx = logic.indexTeam(team)
      const lines: { pre: boolean; s: string }[] = []
      for (const b of logic.parse(text, ctx)) {
        if (b.t === 'pre') lines.push({ pre: true, s: b.v ?? '' })
        else for (const l of b.lines ?? []) lines.push({ pre: false, s: logic.plain(l) })
      }
      // `keepLines`: the message's own lines stay, as Slack shows them; code keeps its indentation.
      if (keepLines)
        return lines
          .map((l) => (l.pre ? l.s.split('\n').map((x) => x.trimEnd()).join('\n') : l.s.replace(/[ \t]+/g, ' ').trimEnd()))
          .join('\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      return lines.map((l) => l.s).join(' ').replace(/\s+/g, ' ').trim()
    } catch {}
  }
  const users = new Map(team.users.map((u) => [u.id, u]))
  const convs = new Map(team.convs.map((c) => [c.id, c]))
  const plain = text
    .replace(/```/g, keepLines ? '' : ' ')
    .replace(/<#([A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id, label) => '#' + (convs.get(id)?.name || label || id))
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => '@' + (users.get(id)?.label ?? id))
    .replace(/<!(here|channel|everyone)[^>]*>/g, '@$1')
    .replace(/<([^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<([^>]+)>/g, '$1')
    .replace(/(^|[\s(])[*_~`]+(?=\S)/g, '$1')
    .replace(/(\S)[*_~`]+(?=[\s.,!?:;)]|$)/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  // With lines kept, the spaces at a line's start stay (code); runs inside a line become one.
  if (keepLines)
    return plain
      .split('\n')
      .map((l) => l.replace(/(\S)[ \t]{2,}/g, '$1 ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  return plain.replace(/\s+/g, ' ').trim()
}

/**
 * The desktop notification for one new message: who (title), where (subtitle), the text (body),
 * and the chat it opens. Notifications of one chat replace each other (group).
 */
export function noteOf(
  h: Hit,
  ws: { teamId: string; name: string },
  team: { users: SlackUser[]; convs: Conv[]; selfId: string },
  logic: TextLogic | null
): Note {
  const users = new Map(team.users.map((u) => [u.id, u]))
  const conv = team.convs.find((c) => c.id === h.channel)
  const kind = conv?.kind ?? h.kind
  const who = h.user ? users.get(h.user)?.label ?? (h.user === 'USLACKBOT' ? 'Slackbot' : 'Someone') : h.botName ?? 'bot'
  const where = kind === 'dm' ? 'Direct message' : kind === 'group' ? 'Group DM' : `#${conv?.name || h.channel}`
  const text = readable(h.text, team, logic)
  const body = text || (h.file === 'image' ? '🖼 image' : h.file ? '📎 file' : 'New message')
  const target: NotifyTarget = { teamId: ws.teamId, channel: h.channel, ts: h.ts, threadTs: isReply(h) ? h.threadTs : null }
  return { title: who, subtitle: `${where} · ${ws.name}${isReply(h) ? ' · thread' : ''}`, body, target, group: `${ws.teamId}:${h.channel}` }
}

/** search.messages takes dates; after: is read as "after that day", so two days back covers yesterday and today. */
export function sinceDay(now: Date): string {
  const d = new Date(now)
  d.setDate(d.getDate() - 2)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

const utf8 = new TextEncoder()

/**
 * A page of messages fits in one answer to the panel (1 MiB): while it is too big, the longest text
 * is cut and marked `truncated` (the panel then shows a note and offers no edit).
 */
export function fitPage(messages: SlackMessage[], keepFirst = false): SlackMessage[] {
  let size = utf8.encode(JSON.stringify(messages)).length
  if (size <= PAGE_MAX_BYTES) return messages
  const out = messages.map((m) => ({ ...m }))
  while (size > PAGE_MAX_BYTES) {
    const weight = (m: SlackMessage) => m.text.length + (m.ownText?.length ?? 0) + JSON.stringify(m.cards ?? []).length + JSON.stringify(m.shares ?? []).length
    const longest = out.reduce((a, b) => (weight(b) > weight(a) ? b : a))
    if (weight(longest) <= SHORT_TEXT) break
    const before = utf8.encode(JSON.stringify(longest)).length
    longest.text = longest.text.length > SHORT_TEXT ? longest.text.slice(0, SHORT_TEXT) + '…' : longest.text
    // What the panel draws is cut too: the cards and shared messages give way to the (cut) text.
    if (longest.ownText !== undefined) longest.ownText = longest.cards?.length || longest.shares?.length ? longest.text : longest.ownText.slice(0, SHORT_TEXT)
    delete longest.cards
    delete longest.shares
    longest.truncated = true
    const saved = before - utf8.encode(JSON.stringify(longest)).length
    size -= saved
    // Nothing left to cut in the heaviest one: the oldest messages go instead (below).
    if (saved <= 0) break
  }
  // Still too big (many medium messages): leave out the oldest ones. A chat loads them again with
  // "Load older"; a thread keeps its parent (`keepFirst`).
  const start = keepFirst ? 1 : 0
  while (size > PAGE_MAX_BYTES && out.length > start + 1) {
    const [gone] = out.splice(start, 1)
    size -= utf8.encode(JSON.stringify(gone)).length + 1
  }
  return out
}

/**
 * Audio files and voice clips: where to download them, and Slack's transcription when it has one
 * (`transcription.preview`, the full text in the `vtt` subtitles file).
 */
function audioOf(f: Raw): Pick<SlackFile, 'audio' | 'download' | 'mimetype' | 'durationMs' | 'transcript' | 'transcriptMore' | 'vtt'> {
  const mimetype = String(f.mimetype ?? '')
  const isAudio = mimetype.startsWith('audio/') || f.media_display_type === 'audio' || f.subtype === 'slack_audio'
  const download = [f.url_private_download, f.url_private, f.aac, f.mp4].find((u) => typeof u === 'string' && FILE_HOST.test(u))
  const t = f.transcription
  const done = t && (t.status === 'complete' || t.status === 'completed') && t.preview
  return {
    audio: Boolean(isAudio && download && !f.is_external && f.mode !== 'tombstone'),
    download: isAudio && download ? String(download) : null,
    mimetype: mimetype || (isAudio ? 'audio/mp4' : ''),
    durationMs: Number(f.duration_ms ?? 0),
    transcript: done ? String(t.preview.content ?? '').slice(0, 2000) || null : null,
    transcriptMore: Boolean(done && t.preview.has_more),
    vtt: typeof f.vtt === 'string' && FILE_HOST.test(f.vtt) ? f.vtt : null
  }
}

/** An https address on a public host name: no IP literal, no localhost, no .local / .internal. */
export function publicHttps(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (u.protocol !== 'https:' || u.username || u.password || !host.includes('.')) return false
  if (/^[\d.]+$/.test(host) || host.startsWith('[') || host.includes(':')) return false
  return !/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host)
}

/** The text of a WebVTT subtitles file: cues only, joined, no timings or numbers. */
export function vttText(vtt: string): string {
  return vtt
    .replace(/\r/g, '')
    .split(/\n\n+/)
    .map((block) =>
      block
        .split('\n')
        // A cue number is the line just before a timing line; a cue whose text is a number stays.
        .filter((l, i, all) => l && !/^WEBVTT/.test(l) && !/-->/.test(l) && !(/^\d+$/.test(l.trim()) && /-->/.test(all[i + 1] ?? '')) && !/^(NOTE|STYLE|REGION)\b/.test(l))
        .join(' ')
    )
    .filter(Boolean)
    .join(' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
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
const isEmoji = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_+'-]+(::skin-tone-[2-6](?:-[2-6])?)?$/.test(value)

/** Stops the search loop; Orca awaits it before it stops the worker. */
let stopLoop: (() => void) | null = null
/** Ends the native notifications still waiting for a click. */
let stopNotifier: (() => void) | null = null
/** Tests: notifier options (e.g. no alerter), so a Mac running them shows no real notification. */
let testNotify: NotifierOptions | null = null
export function useNotifyOptions(options: NotifierOptions | null): void {
  testNotify = options
}
/** Writes the storage keys still waiting (see `later` in activate). */
let pendingWrites: (() => Promise<void>) | null = null
export async function flushWrites(): Promise<void> {
  await pendingWrites?.()
}
/** Forwarding logins under way (one at most): Orca stopping the worker closes their browser. */
const logins = new Map<string, { abort: AbortController; done: Promise<void> }>()
/** Tests: a fake browser and login, so no real browser starts. */
type LoginKit = { find: () => Promise<Browser | null>; login: (o: LoginOptions) => Promise<Session> }
let loginKit: LoginKit = { find: () => findBrowser(), login: browserLogin }
export function useLogin(fake: LoginKit | null): void {
  loginKit = fake ?? { find: () => findBrowser(), login: browserLogin }
}
export async function deactivate(): Promise<void> {
  stopLoop?.()
  stopLoop = null
  stopNotifier?.()
  stopNotifier = null
  // The login's browser is closed and its temporary profile deleted before the worker goes.
  for (const l of logins.values()) l.abort.abort()
  // The login's cleanup takes at most about 7 s (src/session.ts browserLogin's finally).
  await Promise.race([Promise.all([...logins.values()].map((l) => l.done)), new Promise((r) => setTimeout(r, 12_000))])
  // What waits to be written goes now: the next start reads it.
  await flushWrites()
}

/**
 * The clipboard: clip.ts (text, and files on macOS). Tests swap it for a fake that says whether it
 * takes files, so no osascript runs.
 */
type Copier = (text: string, files: ClipFile[], dir: string, options?: { textFile?: string }) => Promise<{ files: boolean }>
let copier: Copier = copyToClipboard
let copiesFiles = () => process.platform === 'darwin'
export function useClipboard(fake: { copy: Copier; files: boolean } | null): void {
  copier = fake?.copy ?? copyToClipboard
  copiesFiles = fake ? () => fake.files : () => process.platform === 'darwin'
}
/** Where copied files are written for the clipboard (clip.ts deletes them after a day). */
async function copyDir(): Promise<string> {
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  return join(tmpdir(), 'slack-orca-copies')
}
/** Copy message reads Slack and downloads within this; files not in by then go by name only. */
const COPY_FILES_MS = 70_000

export default function activate(orca: OrcaWorkerApi): void {
  // Copied files of an earlier run are deleted once they are a day old.
  void copyDir().then((d) => clearCopies(d)).catch(() => undefined)
  // A forwarding login's temporary profile left by an earlier worker is deleted.
  void clearOldProfiles().catch(() => undefined)
  // A native notification (alerter, on a Mac) opens the chat on a click; else Orca's own is shown.
  const notifier = createNotifier(orca as unknown as Parameters<typeof createNotifier>[0], 'slack-orca', new URL('../assets/notify.png', import.meta.url), { app: 'Slack', ...testNotify })
  stopNotifier?.()
  stopNotifier = () => notifier.dispose()
  const teams = new Map<string, TeamData>()
  const loading = new Map<string, Promise<{ data: TeamData; changed: boolean }>>()
  /** Rises on every connect and disconnect of a workspace: a load that started before is dropped. */
  const generation = new Map<string, number>()
  const bump = (teamId: string) => {
    generation.set(teamId, (generation.get(teamId) ?? 0) + 1)
    // The next team.load starts afresh instead of joining a load that will now fail.
    loading.delete(teamId)
    // A new token (or none) is read again from where it is kept.
    tokens.delete(teamId)
    sessions.delete(teamId)
  }
  /** Forwarding sessions read from the secrets, per workspace (bump() forgets them). */
  const sessions = new Map<string, Session>()
  /** People users.info found, per workspace, kept even when the team list is not cached. */
  const seen = new Map<string, Map<string, SlackUser>>()
  /** Ids Slack says do not exist: asked once per worker life, not on every poll. */
  const unknown = new Set<string>()

  // ---------- storage writes: once per key, a few seconds later ----------

  /** Keys waiting to be written, with how to get their value then (undefined: write nothing). */
  const dirty = new Map<string, () => unknown | Promise<unknown>>()
  let writeTimer: ReturnType<typeof setTimeout> | null = null
  /** Writes one after the other, so a flush never runs beside a timed one. */
  let writing: Promise<void> = Promise.resolve()
  /** Marks a key to write: the answer to the panel does not wait for the disk. */
  function later(key: string, value: () => unknown | Promise<unknown>): void {
    dirty.set(key, value)
    if (writeTimer) return
    writeTimer = setTimeout(() => void flush(), WRITE_MS)
    ;(writeTimer as unknown as { unref?: () => void }).unref?.()
  }
  function flush(): Promise<void> {
    if (writeTimer) clearTimeout(writeTimer)
    writeTimer = null
    const batch = [...dirty]
    dirty.clear()
    writing = writing.then(async () => {
      for (const [key, value] of batch) {
        try {
          const v = await value()
          if (v !== undefined) await orca.storage.set(key, v as never)
        } catch (e) {
          orca.log(`${key} not saved: ${(e as Error).message}`)
        }
      }
    })
    return writing
  }
  /** A workspace removed: what waits to be written for it is dropped. */
  function dropWrites(teamId: string): void {
    for (const key of dirty.keys()) if (key.endsWith(`.${teamId}`)) dirty.delete(key)
  }
  // An earlier worker's waiting writes go first.
  void pendingWrites?.()
  pendingWrites = flush

  async function useKeychain(): Promise<boolean> {
    try {
      const { status } = await orca.host.call('secrets.protection')
      return status === 'os-keyring'
    } catch {
      return false
    }
  }

  /** Muted workspaces, as last read from the list (the status bar counts without waiting for storage). */
  const mutedTeams = new Set<string>()
  /** The workspace list, read from storage once; ws.connect, ws.mute and ws.disconnect set it. */
  let workspaceList: Promise<Workspace[]> | null = null
  function setList(all: Workspace[]): void {
    workspaceList = Promise.resolve(all)
    mutedTeams.clear()
    for (const w of all) if (w.muted) mutedTeams.add(w.teamId)
  }
  async function list(): Promise<Workspace[]> {
    if (!workspaceList) {
      const read = orca.storage.get(LIST_KEY).then((stored) => {
        const all = Array.isArray(stored) ? (stored as unknown as Workspace[]) : []
        // Set meanwhile by a connect: that one is newer.
        if (workspaceList === read) setList(all)
        return all
      })
      workspaceList = read
      // A failed read is asked again next time.
      read.catch(() => workspaceList === read && (workspaceList = null))
    }
    return workspaceList
  }
  /** Saves the list and keeps it in memory. */
  async function saveList(all: Workspace[]): Promise<void> {
    await orca.storage.set(LIST_KEY, all as unknown as never)
    setList(all)
  }

  /** Tokens read once per connect (bump() forgets them). */
  const tokens = new Map<string, string>()
  async function token(teamId: string): Promise<string> {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    const ws = (await list()).find((w) => w.teamId === teamId)
    if (!ws) throw fail('not_permitted', 'This workspace is not connected.')
    const known = tokens.get(teamId)
    if (known) return known
    const started = generation.get(teamId) ?? 0
    const value = ws.storedIn === 'keychain' ? await orca.secrets.get(tokenKey(teamId)) : await orca.storage.get(tokenKey(teamId))
    if (typeof value !== 'string' || !value) throw fail('not_permitted', `No token kept for ${ws.name}. Connect it again.`)
    // A connect or disconnect meanwhile: this token may be the old one, so it is not kept.
    if ((generation.get(teamId) ?? 0) === started) tokens.set(teamId, value)
    return value
  }

  function selfOf(teamId: string, workspaces: Workspace[]): string {
    return workspaces.find((w) => w.teamId === teamId)?.userId ?? ''
  }

  /** A hash of each workspace's channels and people, to tell a reload that changed nothing. */
  const teamHashes = new Map<string, string>()
  const teamHash = (t: TeamData) => hashOf(JSON.stringify([t.selfId, t.convs, t.users]))

  /** `changed`: the channels or people differ from the copy kept before (or there was none). */
  function loadTeamFull(teamId: string): Promise<{ data: TeamData; changed: boolean }> {
    const running = loading.get(teamId)
    if (running) return running
    // Declared first: the finally below compares against it.
    let work!: Promise<{ data: TeamData; changed: boolean }>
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
        const before = teams.get(teamId)
        const hash = teamHash(data)
        const changed = !before || (teamHashes.get(teamId) ?? teamHash(before)) !== hash
        teamHashes.set(teamId, hash)
        teams.set(teamId, data)
        // Kept for the next start: the panel shows it at once and refreshes in the background.
        // The same list again is not written (only its load time would change).
        if (changed) orca.storage.set(`team.${teamId}`, data as unknown as never).catch((e) => orca.log(`team cache not saved: ${(e as Error).message}`))
        return { data, changed }
      } finally {
        // A load dropped by bump() must not remove the newer one that replaced it.
        if (loading.get(teamId) === work) loading.delete(teamId)
      }
    })()
    loading.set(teamId, work)
    return work
  }
  const loadTeam = (teamId: string): Promise<TeamData> => loadTeamFull(teamId).then((r) => r.data)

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
      for (const match of `${m.text} ${m.root?.text ?? ''}`.matchAll(/<@([UW][A-Z0-9]+)/g)) ids.add(match[1])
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
    // Both stay small in a long worker life: the oldest go first.
    for (const id of found.keys()) {
      if (found.size <= PEOPLE_KEPT) break
      found.delete(id)
    }
    for (const id of unknown) {
      if (unknown.size <= PEOPLE_KEPT) break
      unknown.delete(id)
    }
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
    const before = (await list()).find((w) => w.teamId === workspace.teamId)
    // The forwarding session stays with the same person; another person's is deleted.
    if (before?.session && before.userId === workspace.userId) workspace.session = before.session
    else if (before && before.userId !== workspace.userId) {
      logins.get(workspace.teamId)?.abort.abort()
      await orca.secrets.delete(sessionKey(workspace.teamId)).catch(() => undefined)
    }
    if (before && before.userId !== workspace.userId) {
      // Another person on the same workspace: nothing of the first one's chats is shown.
      forget(workspace.teamId)
      histories.delete(workspace.teamId)
      avatars.delete(workspace.teamId)
      recents.delete(workspace.teamId)
      myThreads.delete(workspace.teamId)
      forgetThreads(workspace.teamId)
      dropWrites(workspace.teamId)
      for (const k of ['activity', 'team', 'history', 'avatars', 'avatars2', 'recent', 'threads']) await orca.storage.delete(`${k}.${workspace.teamId}`)
    }
    // A new token may have team:read now: look for the logo again.
    teamIcons.delete(workspace.teamId)
    await orca.storage.delete(`teamicon.${workspace.teamId}`)
    const others = (await list()).filter((w) => w.teamId !== workspace.teamId)
    // A new token for the same workspace keeps it muted.
    if (before?.muted && before.userId === workspace.userId) workspace.muted = true
    const workspaces = [...others, workspace]
    await saveList(workspaces)
    teams.delete(workspace.teamId)
    teamHashes.delete(workspace.teamId)
    orca.panels.post('ws.changed', { workspaces })
    orca.log(`connected ${workspace.name}, token kept in ${workspace.storedIn}`)
    return { workspace, workspaces }
  })

  orca.panels.handle('ws.mute', async ({ teamId, muted }) => {
    if (!isId(teamId) || typeof muted !== 'boolean') throw fail('invalid_params', 'Unknown workspace.')
    const now = await list()
    if (!now.some((w) => w.teamId === teamId)) throw fail('not_found', 'Unknown workspace.')
    const workspaces = now.map((w) => (w.teamId === teamId ? { ...w, muted } : w))
    await saveList(workspaces)
    orca.panels.post('ws.changed', { workspaces })
    void updateBadge()
    return { workspaces }
  })

  orca.panels.handle('ws.disconnect', async ({ teamId }) => {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    bump(teamId)
    myThreads.delete(teamId)
    threadsLoading.delete(teamId)
    logins.get(teamId)?.abort.abort()
    await orca.secrets.delete(sessionKey(teamId)).catch(() => undefined)
    await orca.secrets.delete(tokenKey(teamId)).catch(() => undefined)
    await orca.storage.delete(tokenKey(teamId))
    const workspaces = (await list()).filter((w) => w.teamId !== teamId)
    await saveList(workspaces)
    teams.delete(teamId)
    teamHashes.delete(teamId)
    forget(teamId)
    histories.delete(teamId)
    avatars.delete(teamId)
    teamIcons.delete(teamId)
    recents.delete(teamId)
    forgetThreads(teamId)
    dropWrites(teamId)
    for (const k of ['activity', 'team', 'history', 'avatars', 'avatars2', 'teamicon', 'recent', 'threads']) await orca.storage.delete(`${k}.${teamId}`)
    orca.panels.post('ws.changed', { workspaces })
    return { workspaces }
  })

  /** The team list from memory, else from the last start's copy in storage. */
  async function cachedTeam(teamId: string): Promise<TeamData | null> {
    const inMemory = teams.get(teamId)
    if (inMemory) return inMemory
    const stored = (await orca.storage.get(`team.${teamId}`).catch(() => null)) as unknown as TeamData | null
    if (!stored || !Array.isArray(stored.convs) || !Array.isArray(stored.users)) return null
    if (!teams.has(teamId)) teams.set(teamId, stored)
    return teams.get(teamId) ?? null
  }

  /** The panel never needs the picture URLs (pictures come from avatars.get): a short hash in their
   *  place tells it a picture changed, and the answer stays under 1 MiB for bigger workspaces. */
  const forPanel = (team: TeamData): TeamData => ({ ...team, users: team.users.map((u) => (u.avatar ? { ...u, avatar: hashOf(u.avatar) } : u)) })

  orca.panels.handle('team.load', async ({ teamId, fresh }) => {
    if (fresh) return forPanel(await loadTeam(teamId))
    await token(teamId)
    const cached = await cachedTeam(teamId)
    if (cached && Date.now() - cached.loadedAt < CACHE_MS) return forPanel(cached)
    if (cached) {
      // An old copy answers now. A small event says a fresh one is ready (an event is capped at
      // 256 KiB, a team is not): the panel asks team.load again, answered from memory.
      // The same list again: nothing to tell.
      void loadTeamFull(teamId)
        .then(({ changed }) => changed && orca.panels.post('team.changed', { teamId }))
        .catch((e) => orca.log(`team refresh ${teamId}: ${(e as Error).message}`))
      return forPanel(cached)
    }
    return forPanel(await loadTeam(teamId))
  })

  type HistoryCache = Record<string, { messages: SlackMessage[]; hasMore: boolean; at: number }>
  const histories = new Map<string, Promise<HistoryCache>>()
  function historyCache(teamId: string): Promise<HistoryCache> {
    let cache = histories.get(teamId)
    if (!cache) {
      cache = orca.storage
        .get(`history.${teamId}`)
        .then((v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as HistoryCache) : {}))
        .catch(() => ({}))
      histories.set(teamId, cache)
    }
    return cache
  }

  /** Keeps the newest page of the most recent chats, for an instant open next time. */
  async function keepHistory(teamId: string, channel: string, page: { messages: SlackMessage[]; hasMore: boolean }): Promise<void> {
    const cache = await historyCache(teamId)
    const before = cache[channel]
    // The panel asks every 6 s: write only when the page changed, not on every poll.
    const same = before && before.hasMore === page.hasMore && JSON.stringify(before.messages) === JSON.stringify(page.messages)
    if (same) {
      before.at = Date.now()
      return
    }
    cache[channel] = { messages: page.messages, hasMore: page.hasMore, at: Date.now() }
    const order = Object.entries(cache).sort((a, b) => b[1].at - a[1].at)
    for (const [old] of order.slice(HISTORY_KEPT)) delete cache[old]
    later(`history.${teamId}`, async () => ((await connected(teamId)) ? cache : undefined))
  }

  /** Still in the list: a write for a workspace removed meanwhile is dropped. */
  const connected = async (teamId: string) => (await list()).some((w) => w.teamId === teamId)

  /**
   * Where the person had read up to before opening a chat: the plugin's mark, Slack's (from the
   * last search) and, asked now, Slack's own last_read when it gives one. Null when none is known.
   */
  async function readMarkOf(teamId: string, key: string, channel: string): Promise<string | null> {
    const state = await getState(teamId)
    let mark = state.seen[channel] || ''
    const known = slackRead.get(teamId)?.get(channel)?.ts
    if (known) mark = maxTs(mark || undefined, known)
    try {
      const last = (await slack(key, 'conversations.info', { channel })).channel?.last_read
      if (isTs(last)) mark = maxTs(mark || undefined, last)
    } catch {
      // Without Slack's answer the plugin's mark is enough.
    }
    return mark || null
  }

  orca.panels.handle('history.load', async ({ teamId, channel, before, cached, readMark }): Promise<HistoryPage | null> => {
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    if (before !== undefined && !isTs(before)) throw fail('invalid_params', 'Bad message time.')
    const key = await token(teamId)
    if (cached) {
      // The copy from last time, without asking Slack; null when there is none.
      const page = (await historyCache(teamId))[channel]
      return page ? { messages: page.messages, hasMore: page.hasMore, users: [] } : null
    }
    // The read mark and the page are asked together: an open waits for one round trip, not two.
    const [lastRead, raw] = await Promise.all([
      readMark && !before ? readMarkOf(teamId, key, channel) : Promise.resolve(undefined),
      slack(key, 'conversations.history', { channel, limit: 50, latest: before })
    ])
    const selfId = selfOf(teamId, await list())
    const messages = ((raw.messages as Raw[]) ?? []).map((m) => toMessage(m, selfId)).reverse()
    if (!before && messages.length) await noteRecent(teamId, [[channel, messages[messages.length - 1].ts]])
    const fit = fitPage(messages)
    // Old messages left out to fit: "Load older" must still reach them.
    const hasMore = Boolean(raw.has_more) || fit.length < messages.length
    if (!before) await keepHistory(teamId, channel, { messages: fit, hasMore })
    return { messages: fit, hasMore, users: await missingUsers(teamId, key, messages), ...(lastRead !== undefined ? { lastRead } : {}) }
  })

  // ---------- members and profile pictures ----------

  // ---------- workspace logos (team.info, needs the optional team:read) ----------

  const teamIcons = new Map<string, { data: string | null; at: number }>()

  async function teamIcon(ws: Workspace): Promise<string | null> {
    const key = `teamicon.${ws.teamId}`
    let entry = teamIcons.get(ws.teamId) ?? ((await orca.storage.get(key).catch(() => null)) as unknown as { data: string | null; at: number } | null)
    // A logo is asked again once a day; no logo (no team:read yet) every hour, so a token that got
    // the permission since shows it soon.
    if (!entry || Date.now() - entry.at > (entry.data ? 24 : 1) * 60 * 60_000) {
      let data: string | null = null
      try {
        const info = await slack(await token(ws.teamId), 'team.info')
        const icon = info.team?.icon
        const url = icon && !icon.image_default ? icon.image_88 || icon.image_68 || icon.image_44 : null
        if (typeof url === 'string' && AVATAR_HOST.test(url)) data = await fetchAvatar(url)
      } catch (error) {
        // Without team:read (missing_scope) the letters stay for an hour. Any other error (network,
        // rate limit) is not an answer: keep what was there and ask again next time.
        if ((error as Fail).slack !== 'missing_scope') {
          orca.log(`team.info ${ws.teamId}: ${(error as Error).message}`)
          return entry?.data ?? null
        }
      }
      entry = { data, at: Date.now() }
      if ((await list()).some((w) => w.teamId === ws.teamId)) await orca.storage.set(key, entry as unknown as never).catch(() => undefined)
    }
    teamIcons.set(ws.teamId, entry)
    return entry.data
  }

  orca.panels.handle('ws.icons', async () => {
    const icons: Record<string, string> = {}
    for (const ws of await list()) {
      const data = await teamIcon(ws)
      if (data) icons[ws.teamId] = data
    }
    return { icons }
  })

  orca.panels.handle('conv.members', async ({ teamId, channel }) => {
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    const key = await token(teamId)
    const raw = await slack(key, 'conversations.members', { channel, limit: 200 })
    const ids: string[] = [...((raw.members as string[]) ?? [])]
    let cursor = raw.response_metadata?.next_cursor ?? ''
    // Up to 1,000 people: a bigger channel shows the first 1,000 and says so.
    for (let page = 1; cursor && page < 5; page++) {
      const next = await slack(key, 'conversations.members', { channel, limit: 200, cursor })
      ids.push(...((next.members as string[]) ?? []))
      cursor = next.response_metadata?.next_cursor ?? ''
    }
    const users = await missingUsers(teamId, key, ids.map((id) => ({ user: id, text: '' }) as SlackMessage))
    return { ids: ids.filter(isId), more: Boolean(cursor), users }
  })

  /** Each picture with the address it came from (`u`): a new address on the profile fetches it again. */
  type AvatarEntry = { u: string; d: string }
  const avatars = new Map<string, Promise<Record<string, AvatarEntry>>>()
  function avatarCache(teamId: string): Promise<Record<string, AvatarEntry>> {
    let cache = avatars.get(teamId)
    if (!cache) {
      // A new key: an older version of the plugin reads `avatars.` as plain strings.
      cache = Promise.all([orca.storage.get(`avatars2.${teamId}`), orca.storage.get(`avatars.${teamId}`)])
        .then(async ([now, before]) => {
          const v = now ?? before
          const out: Record<string, AvatarEntry> = {}
          if (v && typeof v === 'object' && !Array.isArray(v))
            for (const [id, e] of Object.entries(v as Record<string, unknown>)) {
              // Kept before the address was kept: shown until the fetch again brings the new one.
              if (typeof e === 'string') out[id] = { u: '', d: e }
              else if (e && typeof e === 'object' && typeof (e as AvatarEntry).d === 'string') out[id] = { u: String((e as AvatarEntry).u ?? ''), d: (e as AvatarEntry).d }
            }
          if (before) {
            // The old pictures go to the new key first: a worker that stops before any fetch keeps them.
            try {
              if (!now && Object.keys(out).length && (await list()).some((w) => w.teamId === teamId)) await orca.storage.set(`avatars2.${teamId}`, out as unknown as never)
              await orca.storage.delete(`avatars.${teamId}`)
            } catch (e) {
              orca.log(`avatars not moved: ${(e as Error).message}`)
            }
          }
          return out
        })
        .catch(() => ({}))
      avatars.set(teamId, cache)
    }
    return cache
  }

  async function fetchAvatar(url: string): Promise<string | null> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok || !type.startsWith('image/')) return null
      if (Number(response.headers.get('content-length') ?? 0) > AVATAR_MAX) return null
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.length > AVATAR_MAX) return null
      return `data:${type.split(';')[0]};base64,${toBase64(bytes)}`
    } catch {
      return null
    }
  }

  /** Profile pictures as data: URLs (the panel cannot fetch), kept for the next start. */
  orca.panels.handle('avatars.get', async ({ teamId, ids }) => {
    if (!Array.isArray(ids)) throw fail('invalid_params', 'Bad list.')
    await token(teamId)
    const cache = await avatarCache(teamId)
    const team = await cachedTeam(teamId)
    // The team list last: it is fetched again every 20 minutes, people found by users.info never.
    const byId = new Map([...(seen.get(teamId)?.values() ?? []), ...(team?.users ?? [])].map((u) => [u.id, u]))
    const wanted = ids.filter(isId).slice(0, 40)
    // New people, and people whose profile now points to another picture.
    const missing = wanted.filter((id) => byId.get(id)?.avatar && cache[id]?.u !== byId.get(id)?.avatar)
    let added = false
    for (let i = 0; i < missing.length; i += 6) {
      const got = await Promise.all(missing.slice(i, i + 6).map(async (id) => [id, byId.get(id)!.avatar!, await fetchAvatar(byId.get(id)!.avatar!)] as const))
      for (const [id, url, data] of got)
        if (data) {
          // Last in the order: the oldest go first when the cache is full.
          delete cache[id]
          cache[id] = { u: url, d: data }
          added = true
        }
    }
    if (added) {
      const keys = Object.keys(cache)
      for (const old of keys.slice(0, Math.max(0, keys.length - AVATARS_KEPT))) delete cache[old]
      if ((await list()).some((w) => w.teamId === teamId))
        await orca.storage.set(`avatars2.${teamId}`, cache as unknown as never).catch((e) => orca.log(`avatars not saved: ${(e as Error).message}`))
    }
    const out: Record<string, string> = {}
    let size = 0
    for (const id of wanted) {
      // A picture removed from the profile is not shown any more.
      if (!cache[id] || byId.get(id)?.avatar === null) continue
      size += cache[id].d.length + id.length + 8
      if (size > AVATARS_ANSWER_MAX) break
      out[id] = cache[id].d
    }
    return { avatars: out }
  })

  /**
   * The last threads read, in memory only (newest last): a thread opened again shows at once, and a
   * poll asks Slack only for the replies after the last one. `fullAt`: when it was last read whole.
   */
  const threadMem = new Map<string, { messages: SlackMessage[]; hasMore: boolean; fullAt: number }>()
  const threadMemKey = (teamId: string, channel: string, ts: string) => `${teamId}:${channel}:${ts}`
  function keepThread(k: string, entry: { messages: SlackMessage[]; hasMore: boolean; fullAt: number }): void {
    threadMem.delete(k)
    threadMem.set(k, entry)
    for (const old of threadMem.keys()) {
      if (threadMem.size <= THREADS_KEPT) break
      threadMem.delete(old)
    }
  }
  /** A disconnected workspace keeps no thread in memory. */
  function forgetThreads(teamId: string): void {
    for (const k of threadMem.keys()) if (k.startsWith(`${teamId}:`)) threadMem.delete(k)
  }

  /** Something was written in a chat: its threads are read whole at the next poll, and panels are told. */
  function touched(teamId: string, channel: string, threadTs: string | null): void {
    for (const [k, entry] of threadMem) if (k.startsWith(`${teamId}:${channel}:`)) entry.fullAt = 0
    orca.panels.post('conv.touched', { teamId, channel, threadTs })
  }

  orca.panels.handle('thread.load', async ({ teamId, channel, ts, cached, poll }): Promise<HistoryPage | null> => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown thread.')
    // A connect meanwhile (maybe another person): what this read finds is not kept.
    const gen = generation.get(teamId) ?? 0
    const key = await token(teamId)
    const k = threadMemKey(teamId, channel, ts)
    const kept = threadMem.get(k)
    if (cached) return kept ? { messages: kept.messages, hasMore: kept.hasMore, users: [] } : null
    const selfId = selfOf(teamId, await list())
    // A poll asks only for what came after the last reply; every minute (and after a write) the
    // whole thread, so edits, deletes and reactions show too.
    if (poll && kept?.messages.length && Date.now() - kept.fullAt < THREAD_FULL_MS) {
      const last = kept.messages[kept.messages.length - 1].ts
      // `oldest` alone leaves out the message at `last`; Slack may still send the parent first.
      const raw = await paged(key, 'conversations.replies', 'messages', { channel, ts, oldest: last, limit: 200 }, 5)
      const fresh = raw.map((m) => toMessage(m, selfId))
      const merged = mergeReplies(kept.messages, fresh, ts)
      if (merged === kept.messages) return { messages: kept.messages, hasMore: kept.hasMore, users: [] }
      const fit = fitPage(merged, true)
      const entry = { messages: fit, hasMore: kept.hasMore || fit.length < merged.length, fullAt: kept.fullAt }
      // Read whole meanwhile (or dropped): that copy wins, this one is not kept.
      if (threadMem.get(k) === kept && (generation.get(teamId) ?? 0) === gen) keepThread(k, entry)
      return { messages: entry.messages, hasMore: entry.hasMore, users: await missingUsers(teamId, key, merged.slice(kept.messages.length)) }
    }
    const raw = await paged(key, 'conversations.replies', 'messages', { channel, ts, limit: 200 }, 5)
    const messages = raw.map((m) => toMessage(m, selfId))
    const fit = fitPage(messages, true)
    // `hasMore` on a thread: earlier replies were left out to fit (the panel says to open Slack).
    const hasMore = fit.length < messages.length
    if ((await connected(teamId)) && (generation.get(teamId) ?? 0) === gen) keepThread(k, { messages: fit, hasMore, fullAt: Date.now() })
    return { messages: fit, hasMore, users: await missingUsers(teamId, key, messages) }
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
    touched(teamId, channel, threadTs ?? null)
    return { message }
  })

  orca.panels.handle('message.edit', async ({ teamId, channel, ts, text }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown message.')
    const body = cleanText(text)
    const key = await token(teamId)
    const raw = await slack(key, 'chat.update', { channel, ts, text: body })
    const self = selfOf(teamId, await list())
    const message = toMessage({ ts, user: self, ...(raw.message ?? {}), text: raw.text ?? body, edited: { ts: raw.ts } }, self)
    touched(teamId, channel, message.threadTs)
    return { message }
  })

  // ---------- real forwarding: a browser session (src/session.ts) ----------

  /** The session kept for a workspace, or null (none, or marked expired). */
  async function sessionOf(ws: Workspace): Promise<Session | null> {
    if (ws.session !== 'on') return null
    const known = sessions.get(ws.teamId)
    if (known) return known
    const started = generation.get(ws.teamId) ?? 0
    const raw = await orca.secrets.get(sessionKey(ws.teamId)).catch(() => null)
    let value: Session | null = null
    try {
      const v = JSON.parse(String(raw ?? 'null'))
      if (v && /^xoxc-/.test(v.token) && typeof v.cookie === 'string' && v.cookie && typeof v.ua === 'string') value = { token: v.token, cookie: v.cookie, ua: v.ua }
    } catch {
      value = null
    }
    if (value && (generation.get(ws.teamId) ?? 0) === started) sessions.set(ws.teamId, value)
    return value
  }

  /** Sets a workspace's forwarding state in the list ('on', 'expired', or none) and tells the panels. */
  async function setSession(teamId: string, state: Workspace['session'] | null): Promise<Workspace[]> {
    const workspaces = (await list()).map((w) => {
      if (w.teamId !== teamId) return w
      const { session: _, ...rest } = w
      return state ? { ...rest, session: state } : rest
    })
    await saveList(workspaces)
    orca.panels.post('ws.changed', { workspaces })
    return workspaces
  }

  /** auth.test with the session: true when it is this workspace's person, false when Slack does not take it (yet). */
  async function checkSession(ws: Workspace, session: Session, signal?: AbortSignal, patient = false): Promise<boolean> {
    const api = sessionApi(ws.url)
    if (!api) throw fail('not_permitted', `${ws.name} has no slack.com address.`)
    let auth: Raw
    try {
      auth = await sessionCall(api, session, 'auth.test', {}, signal)
    } catch (error) {
      const e = error as Fail
      if (SESSION_GONE.has(String(e.slack))) return false
      // During a login a network hiccup or a rate limit only means "look again".
      if (patient && !signal?.aborted && (e.code === 'unavailable' || e.code === 'rate_limited')) return false
      throw error
    }
    sameAccount(auth, { teamId: ws.teamId, userId: ws.userId, name: ws.name })
    return true
  }

  /** Keeps a checked session in the secrets, if the workspace is still the same person's. */
  async function keepSession(ws: Workspace, session: Session, gen: number, signal?: AbortSignal): Promise<Workspace[]> {
    const now = (await list()).find((w) => w.teamId === ws.teamId)
    if (!now || now.userId !== ws.userId || (generation.get(ws.teamId) ?? 0) !== gen) throw fail('conflict', `${ws.name} was connected again or disconnected meanwhile.`)
    await orca.secrets.set(sessionKey(ws.teamId), JSON.stringify(session))
    // Cancelled, logged out or disconnected while it was written: it is not kept.
    if (signal?.aborted || (generation.get(ws.teamId) ?? 0) !== gen) {
      await orca.secrets.delete(sessionKey(ws.teamId)).catch(() => undefined)
      throw fail('cancelled', 'The login was cancelled.')
    }
    sessions.set(ws.teamId, session)
    return setSession(ws.teamId, 'on')
  }

  /** The workspace for a session request; the session lives only in secrets, so a keychain is needed. */
  async function sessionWorkspace(teamId: unknown): Promise<Workspace> {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    const ws = (await list()).find((w) => w.teamId === teamId)
    if (!ws) throw fail('not_found', 'This workspace is not connected.')
    if (!sessionApi(ws.url)) throw fail('not_permitted', `${ws.name} has no slack.com address, so real forwarding is off.`)
    if (!(await useKeychain())) throw fail('not_permitted', 'Orca cannot keep secrets on this computer (no system keychain), so real forwarding is off. Forward sends a link.')
    return ws
  }

  orca.panels.handle('session.login', async ({ teamId }) => {
    const ws = await sessionWorkspace(teamId)
    if (logins.size) throw fail('conflict', 'A forwarding login is already open. Finish it or cancel it first.')
    // The place is taken before any wait, so a second request from another panel is refused.
    const abort = new AbortController()
    const slot = { abort, done: Promise.resolve() }
    logins.set(ws.teamId, slot)
    const free = () => logins.get(ws.teamId) === slot && logins.delete(ws.teamId)
    let browser: Browser | null
    try {
      browser = await loginKit.find()
    } catch (error) {
      free()
      throw error
    }
    if (!browser || abort.signal.aborted) {
      free()
      if (!browser) throw fail('unavailable', 'No Chrome, Brave, Edge, Chromium or Arc was found in Applications, so the login cannot open. Forward keeps sending a link.')
      // Cancelled before a browser opened: not an error; browser '' says nothing waits.
      orca.panels.post('session.state', { teamId: ws.teamId, state: 'cancelled' })
      return { browser: '' }
    }
    const found = browser
    const gen = generation.get(ws.teamId) ?? 0
    slot.done = (async () => {
      try {
        const session = await loginKit.login({ browser: found, url: ws.url, teamId: ws.teamId, timeoutMs: LOGIN_MS, signal: abort.signal, check: (s) => checkSession(ws, s, abort.signal, true) })
        if (abort.signal.aborted) throw fail('cancelled', 'The login was cancelled.')
        await keepSession(ws, session, gen, abort.signal)
        orca.panels.post('session.state', { teamId: ws.teamId, state: 'done' })
        orca.log(`forwarding login done for ${ws.name}`)
      } catch (error) {
        const e = error as Fail
        // A cancel during auth.test fails that call: it is still a cancel, not an error.
        const cancelled = e.code === 'cancelled' || abort.signal.aborted
        const text = e.code === 'timeout' ? `${e.message} (5 minutes). Try again.` : e.message
        orca.panels.post('session.state', { teamId: ws.teamId, state: cancelled ? 'cancelled' : 'failed', ...(cancelled ? {} : { error: `Login to ${ws.name}: ${text}` }) })
        orca.log(`forwarding login for ${ws.name} ended: ${e.code ?? 'error'}`)
      } finally {
        free()
      }
    })()
    return { browser: found.name }
  })

  orca.panels.handle('session.cancel', async ({ teamId }) => {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    logins.get(teamId)?.abort.abort()
    return { ok: true as const }
  })

  orca.panels.handle('session.logout', async ({ teamId }) => {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    logins.get(teamId)?.abort.abort()
    sessions.delete(teamId)
    await orca.secrets.delete(sessionKey(teamId)).catch(() => undefined)
    if (!(await list()).some((w) => w.teamId === teamId)) throw fail('not_found', 'This workspace is not connected.')
    return { workspaces: await setSession(teamId, null) }
  })

  /** Other ways: a session copied from a browser's developer tools, checked like a login. */
  orca.panels.handle('session.paste', async ({ teamId, token: pasted, cookie }) => {
    const ws = await sessionWorkspace(teamId)
    const session = pastedSession(pasted, cookie)
    const gen = generation.get(ws.teamId) ?? 0
    if (!(await checkSession(ws, session))) throw fail('not_permitted', 'Slack does not take this session. Copy both again from a browser where you are logged in.')
    return { workspaces: await keepSession(ws, session, gen) }
  })

  /**
   * Forward. With a session (see session.login): chat.shareMessage, as Slack's own Forward. Without
   * one, or when Slack refuses it: the message's permalink is posted in the other conversation, with
   * the comment above it, and Slack shows the original as a preview. A person without a DM gets one.
   */
  orca.panels.handle('message.forward', async ({ teamId, channel, ts, to, toUser, comment }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown message.')
    if (!(isId(to) || isId(toUser))) throw fail('invalid_params', 'Choose where to forward it.')
    const note = typeof comment === 'string' && comment.trim() ? cleanText(comment) : ''
    const key = await token(teamId)
    let target = isId(to) ? to : ''
    if (!target) {
      const opened = await slack(key, 'conversations.open', { users: toUser })
      target = String(opened.channel?.id ?? '')
      if (!isId(target)) throw fail('action_failed', 'Slack did not open the conversation.')
    }
    const ws = (await list()).find((w) => w.teamId === teamId)
    const session = ws ? await sessionOf(ws) : null
    const api = ws ? sessionApi(ws.url) : null
    let notice: string | null = null
    if (ws && session && api) {
      try {
        const raw = await sessionCall(api, session, 'chat.shareMessage', shareParams(channel, ts, target, note))
        const where = isId(raw.channel) ? raw.channel : target
        touched(teamId, where, null)
        return { channel: where, ts: String(raw.ts || raw.message?.ts || ''), native: true }
      } catch (error) {
        const e = error as Fail
        // Slack may have it already: a second, link forward could make two.
        if (e.code === 'unavailable') throw fail('unavailable', `${e.message}. Check the chat before you forward it again.`)
        orca.log(`chat.shareMessage refused: ${e.slack ?? e.code}`)
        // A newer login may have replaced this session meanwhile: only this one is dropped.
        let keptToken: unknown = null
        try {
          keptToken = JSON.parse(String((await orca.secrets.get(sessionKey(teamId))) ?? 'null'))?.token ?? null
        } catch {
          keptToken = null
        }
        const newer = typeof keptToken === 'string' && keptToken !== session.token
        if (SESSION_GONE.has(String(e.slack)) && !newer) {
          sessions.delete(teamId)
          await orca.secrets.delete(sessionKey(teamId)).catch(() => undefined)
          await setSession(teamId, 'expired')
          notice = 'Real forwarding needs a new login: this one went as a link. Log in again from the workspace menu.'
        } else if (SESSION_GONE.has(String(e.slack))) {
          sessions.delete(teamId)
          notice = 'Real forwarding failed: this one went as a link. Forward again to use the new login.'
        } else notice = `Real forwarding failed (${e.slack ?? e.code}): this one went as a link.`
      }
    }
    const link = String((await slack(key, 'chat.getPermalink', { channel, message_ts: ts })).permalink ?? '')
    if (!/^https:\/\//.test(link)) throw fail('action_failed', 'Slack gave no link for this message.')
    const raw = await slack(key, 'chat.postMessage', { channel: target, text: note ? `${note}\n${link}` : link, unfurl_links: true })
    touched(teamId, target, null)
    return { channel: target, ts: String(raw.ts ?? ''), native: false, ...(notice ? { notice } : {}) }
  })

  // ---------- audio and link previews ----------

  /** Downloaded files waiting to be read in pieces by the panel (an answer is capped at 1 MiB). */
  const downloads = new Map<string, { bytes: Uint8Array; type: string; at: number }>()
  const PIECE = 600 * 1024
  const FILE_MAX = 30 * 1024 * 1024

  orca.panels.handle('file.fetch', async ({ teamId, url }) => {
    if (typeof url !== 'string' || !FILE_HOST.test(url)) throw fail('invalid_params', 'Not a Slack file.')
    const key = await token(teamId)
    // Checked before downloading. At most 4 kept: old ones go first; one read in the last minute
    // stays (a play reads it now).
    for (const [id, d] of downloads) if (Date.now() - d.at > 10 * 60_000) downloads.delete(id)
    for (const [id, d] of downloads) if (downloads.size >= 4 && Date.now() - d.at > 60_000) downloads.delete(id)
    if (downloads.size >= 4) throw fail('rate_limited', 'Too many files are loading; try again in a minute.')
    let response: Response
    let bytes: Uint8Array
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw fail('action_failed', `Slack answered ${response.status} for the file.`)
      if (Number(response.headers.get('content-length') ?? 0) > FILE_MAX) throw fail('too_large', 'The file is too big to play here.')
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      if (typeof (error as Fail).code === 'string') throw error
      throw fail('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
    }
    if (bytes.length > FILE_MAX) throw fail('too_large', 'The file is too big to play here.')
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const type = (response.headers.get('content-type') ?? '').split(';')[0] || 'application/octet-stream'
    downloads.set(id, { bytes, type, at: Date.now() })
    return { id, size: bytes.length, type, pieces: Math.ceil(bytes.length / PIECE) }
  })

  orca.panels.handle('file.piece', async ({ id, index }) => {
    const d = downloads.get(String(id))
    if (!d || !Number.isInteger(index) || index < 0 || index * PIECE >= d.bytes.length) throw fail('conflict', 'The file is gone; play it again.')
    const data = toBase64(d.bytes.subarray(index * PIECE, (index + 1) * PIECE))
    if ((index + 1) * PIECE >= d.bytes.length) downloads.delete(String(id))
    return { data }
  })


  /**
   * "Copy message": the message, or with `whole` the whole thread it starts (parent and every
   * reply), as text with its files: who, where, when, what. With files (on macOS) the text goes as
   * a .txt beside them and the clipboard holds files as Finder does, so they paste in Orca too.
   */
  orca.panels.handle('message.copy', async ({ teamId, channel, ts, threadTs, whole }) => {
    if (!isId(channel) || !isTs(ts) || (threadTs != null && !isTs(threadTs))) throw fail('invalid_params', 'Unknown message.')
    const started = Date.now()
    const key = await token(teamId)
    const ws = (await list()).find((w) => w.teamId === teamId)
    const team = await cachedTeam(teamId)
    const selfId = selfOf(teamId, await list())
    const people = { users: team?.users ?? [], convs: team?.convs ?? [], selfId }
    let raws: Raw[]
    let cut = false
    if (whole) {
      const all = await paged(key, 'conversations.replies', 'messages', { channel, ts, limit: 200 }, Math.ceil(COPY_MAX_MESSAGES / 200) + 1, true)
      raws = all.slice(0, COPY_MAX_MESSAGES)
      cut = Boolean(all.cut) || all.length > COPY_MAX_MESSAGES
    } else {
      // A reply is read in its thread; a channel message in the channel's history.
      const inThread = threadTs && threadTs !== ts
      const got = inThread
        ? await slack(key, 'conversations.replies', { channel, ts: threadTs, oldest: ts, latest: ts, inclusive: true, limit: 2 })
        : await slack(key, 'conversations.history', { channel, oldest: ts, latest: ts, inclusive: true, limit: 1 })
      raws = arr(got.messages).filter((m) => m.ts === ts)
      if (!raws.length) throw fail('conflict', 'This message is no longer in Slack.')
    }
    const conv = people.convs.find((c) => c.id === channel)
    const users = new Map(people.users.map((u) => [u.id, u]))
    const label = (id: string | null) => (id ? users.get(id)?.label ?? (id === 'USLACKBOT' ? 'Slackbot' : id) : '')
    const where =
      (conv?.kind === 'dm' ? `a DM with ${label(conv.userId) || 'someone'}` : conv?.kind === 'group' ? 'a group DM' : `#${conv?.name || channel}`) + (ws ? ` · ${ws.name}` : '')
    const logic = await loadTextLogic()
    const wanted: WantedFile[] = []
    const parts: CopyPart[] = raws.map((m) => {
      const files = arr(m.files).filter((f) => f.mode !== 'tombstone' && !f.is_external)
      for (const f of files) {
        // Canvases and posts are pages in Slack, not files to download: named only.
        if (['quip', 'canvas', 'docs', 'space', 'post'].includes(String(f.filetype ?? ''))) continue
        const url = [f.url_private_download, f.url_private].find((u) => typeof u === 'string' && FILE_HOST.test(u))
        if (url) wanted.push({ url: String(url), name: String(f.name || f.title || 'file'), size: Number(f.size ?? 0), ts: String(m.ts), html: String(f.mimetype ?? '').startsWith('text/html') })
      }
      const who = m.user ? label(String(m.user)) : String(m.username || m.bot_profile?.name || 'bot')
      return { who, ts: String(m.ts), text: readable(String(m.text ?? ''), people, logic, true), files: files.map((f) => String(f.name || f.title || 'file')) }
    })
    const text = copyText(where, parts, Boolean(whole), cut)
    const dir = await copyDir()
    const plan = pickFiles(wanted)
    if (!copiesFiles() || !plan.take.length) {
      await copier(text, [], dir)
      return { files: 0, skipped: copiesFiles() ? plan.skipped.length : 0, textOnly: wanted.length > 0 && !copiesFiles(), reason: null }
    }
    // A few downloads at once, with the workspace's token; one that fails or comes too late goes by name.
    const got = new Map<WantedFile, ClipFile>()
    let bytes = 0
    let refused = false
    const queue = [...plan.take]
    const next = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const left = started + COPY_FILES_MS - Date.now()
        if (left <= 0) return
        try {
          const r = await fetch(f.url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(left) })
          // Slack answers a file it will not give with its sign-in page (HTML): refused, unless the
          // file itself is HTML.
          if (!r.ok || (!f.html && (r.headers.get('content-type') ?? '').startsWith('text/html'))) {
            refused = true
            continue
          }
          const data = new Uint8Array(await r.arrayBuffer())
          if (bytes + data.length > COPY_MAX_BYTES) continue
          bytes += data.length
          got.set(f, { name: f.name, data })
        } catch (e) {
          // A redirect (Slack's sign-in) or a refusal; a timeout is only "too slow".
          if ((e as Error).name !== 'TimeoutError' && (e as Error).name !== 'AbortError') refused = true
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, next))
    const files = plan.take.flatMap((f) => (got.has(f) ? [got.get(f) as ClipFile] : []))
    const textFile = textFileName(where.split(' · ')[0], ts, Boolean(whole))
    const done = await copier(text, files, dir, { textFile }).catch(async (e: Error) => {
      if (!files.length || (e as Fail).code === 'unavailable') throw e
      orca.log(`copy: files not copied: ${e.message}`)
      return copier(text, [], dir)
    })
    const copied = done.files ? files.length : 0
    const reason = refused ? 'Slack did not give some files (signed out, or the app lacks access to them)' : null
    return { files: copied, skipped: plan.skipped.length + plan.take.length - copied, textOnly: !copied && wanted.length > 0, reason }
  })

  orca.panels.handle('file.vtt', async ({ teamId, url }) => {
    if (typeof url !== 'string' || !FILE_HOST.test(url)) throw fail('invalid_params', 'Not a Slack file.')
    const key = await token(teamId)
    let text: string
    try {
      const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) })
      if (!response.ok) throw fail('action_failed', `Slack answered ${response.status} for the transcript.`)
      text = await response.text()
    } catch (error) {
      if (typeof (error as Fail).code === 'string') throw error
      throw fail('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
    }
    return { text: vttText(text.slice(0, 2_000_000)).slice(0, 200_000) }
  })

  /** A link preview's image: public, fetched without the token, images only, at most 700 KiB. */
  orca.panels.handle('preview.image', async ({ url }) => {
    if (typeof url !== 'string' || !publicHttps(url)) throw fail('invalid_params', 'Not an image address.')
    let response: Response
    try {
      // No redirects: a public address must not lead the request into the local network.
      response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    } catch (error) {
      throw fail('unavailable', `Cannot load the image: ${(error as Error).message}`)
    }
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !type.startsWith('image/') || type.includes('svg')) throw fail('action_failed', 'Not an image.')
    if (Number(response.headers.get('content-length') ?? 0) > THUMB_MAX) throw fail('too_large', 'The image is too big.')
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      throw fail('unavailable', `Cannot load the image: ${(error as Error).message}`)
    }
    if (bytes.length > THUMB_MAX) throw fail('too_large', 'The image is too big.')
    return { dataUrl: `data:${type.split(';')[0]};base64,${toBase64(bytes)}` }
  })

  orca.panels.handle('message.delete', async ({ teamId, channel, ts }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown message.')
    await slack(await token(teamId), 'chat.delete', { channel, ts })
    // A deleted thread start with no replies leaves the kept Threads list at once (with replies
    // Slack keeps the thread, "This message was deleted").
    const kept = myThreads.get(teamId)
    if (kept) kept.answer = { ...kept.answer, threads: kept.answer.threads.filter((t) => !(t.channel === channel && t.threadTs === ts && !t.replyCount)) }
    if (kept && !kept.answer.partial) saveThreads(teamId, kept.answer, kept.at)
    // A deleted thread start is read again from Slack, not shown from memory.
    threadMem.delete(threadMemKey(teamId, channel, ts))
    touched(teamId, channel, null)
    return { ok: true as const }
  })

  // ---------- new activity: one search of every workspace each 20 s ----------

  const stateKey = (teamId: string) => `activity.${teamId}`

  /** The newest message seen per conversation (search, opened chats, sends): the sidebar's order. */
  const recents = new Map<string, Promise<Record<string, string>>>()
  function recentOf(teamId: string): Promise<Record<string, string>> {
    let r = recents.get(teamId)
    if (!r) {
      r = orca.storage
        .get(`recent.${teamId}`)
        .then((v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as Record<string, string>) : {}))
        .catch(() => ({}))
      recents.set(teamId, r)
    }
    return r
  }

  /** At most this many conversations are remembered: the event and the storage key stay small. */
  const RECENT_KEPT = 1000

  async function noteRecent(teamId: string, pairs: [string, string][]): Promise<void> {
    const recent = await recentOf(teamId)
    const known = teams.get(teamId) ? new Set(teams.get(teamId)!.convs.map((c) => c.id)) : null
    let changed = false
    for (const [channel, ts] of pairs) {
      // Not in the loaded list yet: it would be pruned below and rewrite storage for nothing.
      if (known && !known.has(channel)) continue
      if (!isId(channel) || !isTs(ts) || (recent[channel] && cmpTs(ts, recent[channel]) <= 0)) continue
      recent[channel] = ts
      changed = true
    }
    // Conversations you left, and the oldest past the cap, are forgotten.
    const team = teams.get(teamId)
    if (team) {
      const mine = new Set(team.convs.map((c) => c.id))
      for (const channel of Object.keys(recent))
        if (!mine.has(channel)) {
          delete recent[channel]
          changed = true
        }
    }
    const entries = Object.entries(recent)
    if (entries.length > RECENT_KEPT) {
      entries.sort((a, b) => cmpTs(b[1], a[1]))
      for (const [channel] of entries.slice(RECENT_KEPT)) delete recent[channel]
      changed = true
    }
    if (changed) later(`recent.${teamId}`, async () => ((await connected(teamId)) ? recent : undefined))
  }
  /** Muted channels per workspace, kept in storage (also across a disconnect, like favourites). */
  const muteds = new Map<string, Promise<string[]>>()
  function mutedOf(teamId: string): Promise<string[]> {
    let muted = muteds.get(teamId)
    if (!muted) {
      muted = orca.storage
        .get(`muted.${teamId}`)
        .then((raw) => (Array.isArray(raw) ? (raw as unknown[]).filter((x): x is string => typeof x === 'string' && isId(x)).slice(0, 2000) : []))
        .catch(() => [])
      muteds.set(teamId, muted)
    }
    return muted
  }
  /** Mute changes go one after the other, so two quick clicks never write over each other. */
  let muteWrites: Promise<unknown> = Promise.resolve()

  /** A disconnected workspace leaves no badge or mark behind. */
  function forget(teamId: string): void {
    states.delete(teamId)
    lastTeamReload.delete(teamId)
    lastHits.delete(teamId)
    searched.delete(teamId)
    activities.delete(teamId)
    slackRead.delete(teamId)
    queryForm.delete(teamId)
    pausedUntil.delete(teamId)
    void updateBadge()
  }
  /** The last search answer per workspace, so a read mark recomputes without asking Slack again. */
  const lastHits = new Map<string, Hit[]>()
  const activities = new Map<string, Activity>()
  /** Slack's own read mark per conversation (DMs give it in conversations.info), with when it was read. */
  const slackRead = new Map<string, Map<string, { ts: string; at: number }>>()
  /** Which query form search.messages accepts here; see pollTeam. */
  const queryForm = new Map<string, number>()
  const pausedUntil = new Map<string, number>()
  let polling = false

  /**
   * One state object per workspace, loaded once and changed in place: a read mark set while a
   * search is running is not overwritten by the search's older copy.
   */
  const states = new Map<string, Promise<ActivityState>>()
  function getState(teamId: string): Promise<ActivityState> {
    let state = states.get(teamId)
    if (!state) {
      state = (async () => {
        const raw = (await orca.storage.get(stateKey(teamId))) as unknown as ActivityState | null
        if (!raw || typeof raw !== 'object' || !raw.seen) return emptyState()
        // Saved under older first-look rules: look again with the new ones, keeping what was
        // already notified so nothing alerts twice.
        if (raw.v !== STATE_VERSION) return { ...emptyState(), notified: Array.isArray(raw.notified) ? raw.notified : [] }
        return { ...emptyState(), ...raw }
      })()
      states.set(teamId, state)
      state.catch(() => states.delete(teamId))
    }
    return state
  }

  /** Marks the state to write (a few seconds later); old read marks are dropped then. */
  function saveState(teamId: string): void {
    const state = states.get(teamId)
    if (!state) return
    later(stateKey(teamId), async () => {
      // Forgotten meanwhile (a disconnect): this state is not written back.
      if (states.get(teamId) !== state || !(await connected(teamId))) return undefined
      return pruneMarks(await state)
    })
  }

  /** The open chat of a visible panel: no desktop notification for what you are looking at. */
  let focus: { teamId: string; channel: string; at: number } | null = null
  const lastTeamReload = new Map<string, number>()

  function totals(): Record<string, Totals> {
    const out: Record<string, Totals> = {}
    for (const [teamId, a] of activities)
      out[teamId] = {
        unread: a.convs.length + a.threads.length,
        mentions: [...a.convs, ...a.threads].filter((x) => x.mention).length
      }
    return out
  }

  function readMarks(teamId: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [channel, mark] of slackRead.get(teamId) ?? []) if (mark.ts) out[channel] = mark.ts
    return out
  }

  /** Recomputes from the last search and tells the panels; answers the alerts not shown before. */
  async function publish(teamId: string, error: string | null = null): Promise<Hit[]> {
    // A workspace removed meanwhile gets no badge back.
    if (!(await list()).some((w) => w.teamId === teamId)) return []
    const state = await getState(teamId)
    const team = teams.get(teamId)
    const kinds = new Map((team?.convs ?? []).map((c) => [c.id, c.kind as string]))
    const selfId = selfOf(teamId, await list())
    const muted = await mutedOf(teamId)
    const { convs, threads, alerts } = compute(lastHits.get(teamId) ?? [], state, selfId, kinds, readMarks(teamId), new Set(muted))
    const before = activities.get(teamId)
    const activity: Activity = { teamId, checkedAt: Date.now(), error, convs, threads, scanned: (lastHits.get(teamId) ?? []).length, recent: { ...(await recentOf(teamId)) }, muted: [...muted] }
    activities.set(teamId, activity)
    const recentChanged = !before || !sameRecord(before.recent, activity.recent)
    const changed =
      !before ||
      recentChanged ||
      before.error !== error ||
      !sameItems(before.convs, convs) ||
      !sameItems(before.threads, threads) ||
      before.muted.length !== activity.muted.length ||
      before.muted.some((c, i) => c !== activity.muted[i])
    if (changed) {
      // `recent` (up to 1,000 chats) goes only when it changed: the panel keeps the one it has.
      const { recent: _, ...rest } = activity
      orca.panels.post('activity.changed', { activity: recentChanged ? activity : rest, totals: totals() })
    }
    await updateBadge()
    return alerts
  }

  /** null: not known (a new worker; the bar keeps what an earlier one set until Orca restarts). */
  let shownBadge: string | null = null
  /**
   * The status bar item: unread DMs, group DMs and mentions of every workspace (the panel's red
   * badges), hidden at none. Declaring it also keeps this worker running while the plugin is
   * enabled, so the search loop finds new messages with no panel open. Asked only on a change.
   */
  async function updateBadge(): Promise<void> {
    // Which workspaces are muted, read now (also on the very first count).
    await list().catch(() => [])
    // A muted workspace counts nothing here (its badges in the panel stay).
    const n = Object.entries(totals()).reduce((sum, [teamId, t]) => sum + (mutedTeams.has(teamId) ? 0 : t.mentions), 0)
    const text = n > 0 ? `# ${n > 999 ? '999+' : n}` : ''
    if (text === shownBadge) return
    shownBadge = text
    try {
      await orca.host.call('statusBar.update', text ? { id: 'unread', text, visible: true, tooltip: `${n} unread DMs and mentions` } : { id: 'unread', visible: false })
    } catch (e) {
      orca.log(`status bar: ${(e as Error).message}`)
      // Asked again on the next change.
      if (shownBadge === text) shownBadge = null
    }
  }

  /** Slack's read marks for the conversations with messages newer than the plugin's mark. */
  /**
   * Slack's read marks, from conversations.info. Slack documents last_read for DMs only, so only
   * DMs and group DMs are asked, and an answer without it is kept too (as '') so it is not asked
   * again on every search.
   */
  async function refreshReadMarks(teamId: string, key: string, hits: Hit[], state: ActivityState): Promise<void> {
    const marks = slackRead.get(teamId) ?? new Map<string, { ts: string; at: number }>()
    slackRead.set(teamId, marks)
    const kinds = new Map((teams.get(teamId)?.convs ?? []).map((c) => [c.id, c.kind as string]))
    const wanted = new Set<string>()
    // The first look also asks channels once: if Slack gives their read mark, unread stays unread.
    const firstLook = !state.baselined
    for (const h of hits) {
      const kind = kinds.get(h.channel) ?? h.kind
      if (isReply(h) || !kind || (!firstLook && kind !== 'dm' && kind !== 'group')) continue
      if (cmpTs(h.ts, state.seen[h.channel] ?? '0') <= 0) continue
      const mark = marks.get(h.channel)
      if (mark && Date.now() - mark.at < 60_000) continue
      wanted.add(h.channel)
    }
    for (const channel of [...wanted].slice(0, firstLook ? 40 : 15)) {
      try {
        const info = await slack(key, 'conversations.info', { channel })
        const last = info.channel?.last_read
        marks.set(channel, { ts: isTs(last) ? last : '', at: Date.now() })
      } catch (error) {
        if ((error as Fail).code === 'rate_limited') break
      }
    }
  }

  /** `cut`: more messages than two pages hold; the oldest of the two days are not in. */
  async function search(key: string, teamId: string): Promise<Hit[] & { cut?: boolean }> {
    // A query made only of a date modifier is not documented: try it, and fall back to "* after:".
    const day = sinceDay(new Date())
    const forms = [`after:${day}`, `* after:${day}`]
    const run = async (form: number) => {
      const out: Hit[] & { cut?: boolean } = []
      for (let page = 1; page <= 2; page++) {
        const raw = await slack(key, 'search.messages', { query: forms[form], sort: 'timestamp', sort_dir: 'desc', count: 100, page })
        for (const m of (raw.messages?.matches as Raw[]) ?? []) {
          const hit = toHit(m)
          if (hit) out.push(hit)
        }
        const pages = Number(raw.messages?.paging?.pages ?? 1)
        if (pages <= page) break
        if (page === 2) out.cut = true
      }
      return out
    }
    const known = queryForm.get(teamId)
    if (known !== undefined) return run(known)
    let first: Hit[] & { cut?: boolean } = []
    try {
      first = await run(0)
      if (first.length) {
        queryForm.set(teamId, 0)
        return first
      }
    } catch (error) {
      if ((error as Fail).code === 'rate_limited' || (error as Fail).code === 'not_permitted') throw error
    }
    const second = await run(1)
    // Both empty (a quiet morning) proves nothing: try both again next time.
    if (second.length) queryForm.set(teamId, 1)
    return second.length ? second : first
  }

  async function pollTeam(ws: Workspace): Promise<void> {
    const teamId = ws.teamId
    if (Date.now() < (pausedUntil.get(teamId) ?? 0)) return
    // A disconnect or a new connect while this search runs: drop what it found, write nothing.
    const started = generation.get(teamId) ?? 0
    const alive = async () => (generation.get(teamId) ?? 0) === started && (await list()).some((w) => w.teamId === teamId)
    try {
      const state = await getState(teamId)
      const key = await token(teamId)
      const team = await cachedTeam(teamId)
      // Without a list nothing can be sorted; an old list still works, so refreshing it may fail.
      const softReload = () => reloadTeam(teamId).catch((e) => orca.log(`team refresh ${teamId}: ${(e as Error).message}`))
      if (!team) await reloadTeam(teamId)
      // A refresh that failed waits 2 minutes, like the unknown-DM one, instead of every search.
      else if (Date.now() - team.loadedAt > TEAM_REFRESH_MS && Date.now() - (lastTeamReload.get(teamId) ?? 0) > 120_000) await softReload()
      const startedAt = Date.now()
      const hits = await search(key, teamId)
      // A conversation the list does not know (a new DM, a channel you were just added to).
      const known = new Set((teams.get(teamId)?.convs ?? []).map((c) => c.id))
      if (hits.some((h) => !known.has(h.channel) && h.kind) && Date.now() - (lastTeamReload.get(teamId) ?? 0) > 120_000) await softReload()
      await refreshReadMarks(teamId, key, hits, state)
      if (!(await alive())) return dropIfGone(teamId)
      lastHits.set(teamId, hits)
      // The Threads list may skip asking threads this search shows no new reply for.
      searched.set(teamId, { at: startedAt, cut: Boolean(hits.cut) })
      // Only conversations you are in: search also finds public channels you never joined.
      const mine = new Set((teams.get(teamId)?.convs ?? []).map((c) => c.id))
      await noteRecent(teamId, hits.filter((h) => mine.has(h.channel) || h.kind).map((h) => [h.channel, h.ts]))
      if (!state.baselined) {
        Object.assign(state, baseline(hits, state, readMarks(teamId), selfOf(teamId, await list())))
        saveState(teamId)
      }
      const open = focus && focus.teamId === teamId && Date.now() - focus.at < 10 * 60_000 ? focus.channel : null
      const alerts = await publish(teamId)
      if (alerts.length) {
        state.notified = [...state.notified, ...alerts.map((h) => `${h.channel}:${h.ts}`)].slice(-400)
        saveState(teamId)
        const shown = alerts.filter((h) => h.channel !== open)
        if (shown.length) await notify(ws, shown)
      }
    } catch (error) {
      if (!(await alive().catch(() => false))) return dropIfGone(teamId)
      const code = (error as Fail).code
      pausedUntil.set(teamId, Date.now() + (code === 'rate_limited' ? 60_000 : code === 'not_permitted' ? 10 * 60_000 : 0))
      await publish(teamId, (error as Error).message)
    }
  }

  /** A search that outlived its workspace may have left maps behind: clear them. */
  async function dropIfGone(teamId: string): Promise<void> {
    if (!(await list()).some((w) => w.teamId === teamId)) forget(teamId)
  }

  async function reloadTeam(teamId: string): Promise<void> {
    lastTeamReload.set(teamId, Date.now())
    // A new channel or a new profile picture: the open panel asks for the fresh list.
    const { changed } = await loadTeamFull(teamId)
    if (changed) orca.panels.post('team.changed', { teamId })
  }

  async function notify(ws: Workspace, alerts: Hit[]): Promise<void> {
    // A muted workspace shows no desktop notification (read again: muted since the search began).
    if (ws.muted || (await list()).find((w) => w.teamId === ws.teamId)?.muted) return
    const team = teams.get(ws.teamId)
    // People users.info found (other orgs, new joiners) have a name too.
    const users = [...(team?.users ?? []), ...(seen.get(ws.teamId)?.values() ?? [])]
    const data = { users, convs: team?.convs ?? [], selfId: team?.selfId ?? '' }
    const logic = await loadTextLogic()
    // A burst (a long absence) becomes a few notifications, not twenty: the three newest. Search
    // answers newest first, so sort before cutting.
    const shown = [...alerts].sort((x, y) => cmpTs(x.ts, y.ts)).slice(-3)
    // The count of the rest goes first: the newest message is then the last one shown, so it stays
    // in its chat's group and is the chat a returning panel opens (without alerter).
    if (alerts.length > shown.length) {
      const home: NotifyTarget = { teamId: ws.teamId, channel: null, ts: null, threadTs: null }
      await notifier.show({ title: 'Slack', subtitle: ws.name, body: `${alerts.length - shown.length} more messages for you`, target: home, group: `${ws.teamId}:more` })
    }
    for (const h of shown) await notifier.show(noteOf(h, ws, data, logic))
  }

  async function pollAll(): Promise<void> {
    if (polling) return
    polling = true
    try {
      for (const ws of await list()) await pollTeam(ws)
    } catch (error) {
      orca.log(`activity search failed: ${(error as Error).message}`)
    } finally {
      polling = false
    }
  }

  // Right from the start, also with no workspace (an earlier worker's count may still show).
  void updateBadge()
  stopLoop?.()
  const first = setTimeout(() => void pollAll(), 1500)
  const loop = setInterval(() => void pollAll(), ACTIVITY_MS)
  // The worker's own clock, with or without a panel. Orca keeps the worker alive (status bar
  // item); the clock alone must not hold a process (tests) open.
  ;(loop as unknown as { unref?: () => void }).unref?.()
  ;(first as unknown as { unref?: () => void }).unref?.()
  stopLoop = () => {
    clearTimeout(first)
    clearInterval(loop)
  }

  orca.panels.handle('notify.pending', async () => ({ target: notifier.takePending() as NotifyTarget | null }))

  orca.panels.handle('conv.focus', async ({ teamId, channel }) => {
    focus = isId(teamId) && isId(channel) ? { teamId, channel, at: Date.now() } : null
    return { ok: true as const }
  })

  orca.panels.handle('activity.get', async ({ teamId }) => {
    if (!isId(teamId)) throw fail('invalid_params', 'Unknown workspace.')
    return { activity: activities.get(teamId) ?? null, totals: totals() }
  })

  /** Read and unread marks of one conversation, one after the other: the last one asked wins in Slack too. */
  const markQueues = new Map<string, Promise<unknown>>()
  function inMarkQueue<T>(teamId: string, channel: string, work: () => Promise<T>): Promise<T> {
    const id = `${teamId}:${channel}`
    const run = (markQueues.get(id) ?? Promise.resolve()).catch(() => undefined).then(work)
    const tail = run.catch(() => undefined)
    markQueues.set(id, tail)
    void tail.then(() => markQueues.get(id) === tail && markQueues.delete(id))
    return run
  }

  orca.panels.handle('conv.read', async ({ teamId, channel, ts }) => {
    if (!isId(channel) || !isTs(ts)) throw fail('invalid_params', 'Unknown conversation.')
    return inMarkQueue(teamId, channel, () => markRead(teamId, channel, ts))
  })

  async function markRead(teamId: string, channel: string, ts: string): Promise<{ ok: true }> {
    const key = await token(teamId)
    const state = await getState(teamId)
    state.seen[channel] = maxTs(state.seen[channel], ts)
    saveState(teamId)
    const marks = slackRead.get(teamId) ?? new Map<string, { ts: string; at: number }>()
    slackRead.set(teamId, marks)
    marks.set(channel, { ts: maxTs(marks.get(channel)?.ts || undefined, ts), at: Date.now() })
    await publish(teamId, activities.get(teamId)?.error ?? null)
    // Also read in Slack's own apps. A failure here (a channel you left) keeps the plugin's mark.
    try {
      await slack(key, 'conversations.mark', { channel, ts })
    } catch (error) {
      orca.log(`conversations.mark ${channel}: ${(error as Error).message}`)
    }
    return { ok: true as const }
  }

  /**
   * "To read": the newest message becomes unread again, in the plugin and in Slack, as Slack's own
   * "Mark unread" on it. The plugin's read marks go back too (they only grow elsewhere).
   */
  orca.panels.handle('conv.unread', async ({ teamId, channel }) => {
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    return inMarkQueue(teamId, channel, async () => {
      const key = await token(teamId)
      const selfId = selfOf(teamId, await list())
      // The newest message someone else wrote: the plugin counts neither your own nor joins and topics.
      const recent = arr((await slack(key, 'conversations.history', { channel, limit: 10 })).messages) as Raw[]
      const logic = await loadTextLogic()
      const system = (m: Raw) => (logic?.isSystem ? logic.isSystem(m) : SYSTEM_SUBTYPES.has(String(m.subtype ?? '')))
      // A thread reply also sent to the channel is left out too (the plugin counts it in its thread).
      const latest = recent.find((m) => m.user !== selfId && !system(m) && !(m.thread_ts && m.thread_ts !== m.ts))?.ts
      // Nothing to leave unread (empty, or only your own messages lately).
      if (!isTs(latest)) return { ok: true as const, unread: false }
      const before = tsBefore(latest)
      // Note: your own message newer than `latest` still counts as a read mark in the plugin
      // (compute's `mine`), so the plugin shows no badge then; Slack does show it unread.
      const state = await getState(teamId)
      const marks = slackRead.get(teamId) ?? new Map<string, { ts: string; at: number }>()
      slackRead.set(teamId, marks)
      /** The plugin's marks (its own and Slack's it knows) set to `ts`, back as well as forward. */
      const setMarks = async (ts: string) => {
        state.seen[channel] = ts
        saveState(teamId)
        marks.set(channel, { ts, at: Date.now() })
        await publish(teamId, activities.get(teamId)?.error ?? null)
      }
      // Slack's own mark decides: it only ever goes back (a "Mark unread" made in Slack stays).
      let lastRead: string | null = null
      try {
        const l = (await slack(key, 'conversations.info', { channel })).channel?.last_read
        if (isTs(l)) lastRead = l
      } catch {
        // Not known: the plugin's marks below.
      }
      if (lastRead) {
        if (cmpTs(lastRead, latest) < 0) {
          // Already unread in Slack from an older message: the plugin follows Slack, Slack stays.
          await setMarks(lastRead)
          return { ok: true as const, unread: true }
        }
        await setMarks(before)
        await slack(key, 'conversations.mark', { channel, ts: before })
        return { ok: true as const, unread: true }
      }
      // Slack did not tell its mark: Slack is left as is (a mark sent blind could hide older unread
      // ones there). Only the plugin's marks go back, when they are past that message.
      const known = marks.get(channel)?.ts
      const current = known ? maxTs(state.seen[channel], known) : state.seen[channel]
      if (current && cmpTs(current, latest) >= 0) await setMarks(before)
      return { ok: true as const, unread: false }
    })
  })

  /**
   * Slack's public API has no read mark for threads. Slack's own apps use subscriptions.thread.mark;
   * it is tried once per workspace with this token, and left alone after a refusal (logged once).
   */
  const threadMarkRefused = new Set<string>()
  const THREAD_MARK_REFUSALS = new Set(['unknown_method', 'not_allowed_token_type', 'missing_scope', 'method_deprecated', 'invalid_auth', 'not_authed', 'token_revoked', 'no_permission', 'not_permitted'])
  async function markThreadInSlack(teamId: string, key: string, channel: string, threadTs: string, ts: string): Promise<void> {
    if (threadMarkRefused.has(teamId)) return
    try {
      await slack(key, 'subscriptions.thread.mark', { channel, thread_ts: threadTs, ts, read: 1 })
    } catch (error) {
      const code = String((error as Fail).slack ?? (error as Fail).code)
      // Only "this method is not for this token" stops it; Slack being busy, or one bad thread, does not.
      if (!THREAD_MARK_REFUSALS.has(code)) {
        // Busy or offline is no news; anything else is logged.
        if (code !== 'rate_limited' && code !== 'ratelimited' && code !== 'unavailable') orca.log(`subscriptions.thread.mark ${channel}: ${code}`)
        return
      }
      threadMarkRefused.add(teamId)
      orca.log(`threads are marked read in the plugin only (${teamId}): Slack answered ${code}`)
    }
  }

  orca.panels.handle('thread.read', async ({ teamId, channel, threadTs, ts }) => {
    if (!isId(teamId) || !isId(channel) || !isTs(threadTs) || !isTs(ts)) throw fail('invalid_params', 'Unknown thread.')
    const key = await token(teamId)
    void markThreadInSlack(teamId, key, channel, threadTs, ts)
    const state = await getState(teamId)
    const seenKey = `${channel}:${threadTs}`
    state.threadSeen[seenKey] = maxTs(state.threadSeen[seenKey], ts)
    saveState(teamId)
    await publish(teamId, activities.get(teamId)?.error ?? null)
    return { ok: true as const }
  })

  orca.panels.handle('conv.mute', async ({ teamId, channel, muted }) => {
    if (!isId(teamId) || !isId(channel) || typeof muted !== 'boolean') throw fail('invalid_params', 'Unknown channel.')
    if (!(await list()).some((w) => w.teamId === teamId)) throw fail('invalid_params', 'Unknown workspace.')
    const write = muteWrites.then(async () => {
      const before = await mutedOf(teamId)
      const next = muted ? [...before.filter((id) => id !== channel), channel].slice(-2000) : before.filter((id) => id !== channel)
      await orca.storage.set(`muted.${teamId}`, next as unknown as never)
      muteds.set(teamId, Promise.resolve(next))
      return next
    })
    muteWrites = write.catch(() => undefined)
    const next = await write
    await publish(teamId, activities.get(teamId)?.error ?? null)
    return { muted: next }
  })

  orca.panels.handle('search.run', async ({ teamId, query, page }) => {
    const q = typeof query === 'string' ? query.trim() : ''
    if (!q || q.length > 500) throw fail('invalid_params', 'Type what to search for (up to 500 characters).')
    const at = page ?? 1
    if (!Number.isInteger(at) || at < 1 || at > 100) throw fail('invalid_params', 'Bad result page.')
    const key = await token(teamId)
    const raw = await slack(key, 'search.messages', { query: q, sort: 'timestamp', sort_dir: 'desc', count: 20, page: at, highlight: false })
    const hits = ((raw.messages?.matches as Raw[]) ?? []).map(toSearchHit).filter((x): x is SearchHit => x !== null)
    const paging = raw.messages?.paging ?? {}
    // A DM's channel name is the other person's id: they are asked for too (someone from another org).
    const people = hits.map((x) => ({ user: x.user, text: x.kind === 'dm' && /^[UW][A-Z0-9]+$/.test(x.channelName) ? `${x.text} <@${x.channelName}>` : x.text }))
    const users = await missingUsers(teamId, key, people as unknown as SlackMessage[])
    return { hits, total: Number(raw.messages?.total ?? hits.length) || 0, page: Number(paging.page ?? at) || at, pages: Number(paging.pages ?? 1) || 1, users }
  })

  /**
   * Threads you are in. Slack's public API has no list of them: your newest messages and the
   * messages naming you (2 searches) give the threads; each is asked for its root and, when it
   * has a reply not seen before, for that newest reply (conversations.replies: at most 20 threads,
   * 2 calls each, a few at a time). Kept a minute per workspace: opening the
   * list again is free. The last whole list is also kept in storage: an older one answers at once
   * (`stale`) while a new one loads, and `threads.changed` says when it is ready.
   */
  type ThreadsAnswer = { threads: ThreadItem[]; users: SlackUser[]; partial?: boolean; stale?: boolean }
  const myThreads = new Map<string, { at: number; answer: ThreadsAnswer }>()
  /** One load per workspace at a time: two panels asking together share it. */
  const threadsLoading = new Map<string, { fresh: boolean; p: Promise<ThreadsAnswer> }>()
  /** When the activity search last ran per workspace, and whether it was cut (too many messages). */
  const searched = new Map<string, { at: number; cut: boolean }>()

  /** The list kept for the next open (a whole one only, at most 20 threads). */
  function saveThreads(teamId: string, answer: ThreadsAnswer, at = Date.now()): void {
    later(`threads.${teamId}`, async () => ((await connected(teamId)) ? { at, threads: answer.threads.slice(0, 20), users: answer.users } : undefined))
  }
  async function storedThreads(teamId: string): Promise<{ at: number; answer: ThreadsAnswer } | null> {
    const raw = (await orca.storage.get(`threads.${teamId}`).catch(() => null)) as unknown as { at?: number; threads?: ThreadItem[]; users?: SlackUser[] } | null
    if (!raw || !Array.isArray(raw.threads)) return null
    return { at: Number(raw.at) || 0, answer: { threads: raw.threads, users: Array.isArray(raw.users) ? raw.users : [] } }
  }
  function loadThreads(teamId: string, fresh: boolean): Promise<ThreadsAnswer> {
    const running = threadsLoading.get(teamId)
    // A Refresh does not join a load that may skip threads: it asks every one.
    if (running && (running.fresh || !fresh)) return running.p
    const p: Promise<ThreadsAnswer> = loadMyThreads(teamId, fresh).finally(() => threadsLoading.get(teamId)?.p === p && threadsLoading.delete(teamId))
    threadsLoading.set(teamId, { fresh, p })
    return p
  }

  orca.panels.handle('threads.mine', async ({ teamId, fresh, kept: onlyKept }) => {
    const mem = myThreads.get(teamId)
    // After threads.changed: the list that just loaded (whole or not), without asking Slack again.
    if (onlyKept && mem) return mem.answer
    if (mem && !mem.answer.partial && Date.now() - mem.at < (fresh ? 15_000 : 60_000)) return mem.answer
    if (!fresh) {
      const old = mem && !mem.answer.partial ? mem : await storedThreads(teamId)
      if (old) {
        // A workspace no longer connected answers nothing.
        await token(teamId)
        void loadThreads(teamId, false).then(
          () => orca.panels.post('threads.changed', { teamId }),
          (e) => orca.panels.post('threads.changed', { teamId, error: (e as Error).message || 'Threads did not load.' })
        )
        return { ...old.answer, stale: true }
      }
    }
    return loadThreads(teamId, Boolean(fresh))
  })

  /**
   * The thread can be left as kept (no conversations.replies): the copy is less than a day old, a
   * whole activity search ran after it, and that search shows no reply newer than the kept one.
   */
  function unchangedSince(teamId: string, was: ThreadItem | undefined, at: number): boolean {
    const s = searched.get(teamId)
    // Slack's search index lags a little: the search must have started a minute after the copy.
    if (!was || !s || s.cut || s.at - 60_000 <= at || Date.now() - at > 24 * 60 * 60_000) return false
    for (const h of lastHits.get(teamId) ?? [])
      if (h.channel === was.channel && h.threadTs === was.threadTs && isReply(h) && cmpTs(h.ts, was.latestReply) > 0) return false
    return true
  }

  async function loadMyThreads(teamId: string, fresh: boolean): Promise<ThreadsAnswer> {
    // A disconnect meanwhile: this answer is not kept for a workspace connected again later.
    const gen = generation.get(teamId) ?? 0
    const key = await token(teamId)
    const selfId = selfOf(teamId, await list())
    if (!selfId) throw fail('not_found', 'Unknown workspace.')
    // The last whole list: threads whose last reply did not change are not asked again.
    const mem = myThreads.get(teamId)
    const before = fresh ? null : mem && !mem.answer.partial ? mem : await storedThreads(teamId)
    const prior = new Map((before?.answer.threads ?? []).map((t) => [`${t.channel}:${t.threadTs}`, t]))
    // Newest replies already fetched, also on a Refresh: one with the same ts is not asked again.
    const known = before ?? mem ?? (await storedThreads(teamId))
    const lastOf = new Map((known?.answer.threads ?? []).filter((t) => t.last).map((t) => [`${t.channel}:${t.threadTs}`, t]))
    const hits: SearchHit[] = []
    for (const [query, count] of [[`from:<@${selfId}>`, 50], [`<@${selfId}>`, 30]] as const) {
      const raw = await slack(key, 'search.messages', { query, sort: 'timestamp', sort_dir: 'desc', count, page: 1, highlight: false })
      hits.push(...((raw.messages?.matches as Raw[]) ?? []).map(toSearchHit).filter((x): x is SearchHit => x !== null))
    }
    // One per thread; a reply is surely in a thread, a plain message only if it got replies.
    const cands = new Map<string, { hit: SearchHit; root: string; reply: boolean }>()
    for (const h of hits) {
      const root = h.threadTs ?? h.ts
      const k = `${h.channel}:${root}`
      const reply = !!h.threadTs && h.threadTs !== h.ts
      const had = cands.get(k)
      if (!had || (reply && !had.reply)) cands.set(k, { hit: h, root, reply })
    }
    // The most recent first, replies and thread starts alike: a thread you opened today is not
    // pushed out by replies of last week.
    const asked = [...cands.values()].sort((a, b) => cmpTs(b.hit.ts, a.hit.ts)).slice(0, 20)
    const threads: ThreadItem[] = []
    let slowed: Fail | null = null
    let next = 0
    // Four at a time: Slack allows about 50 conversations.replies a minute; a newest reply already
    // fetched is reused, so a list loaded again costs about one call per thread.
    const one = async () => {
      while (!slowed && next < asked.length) {
        const c = asked[next++]
        const was = prior.get(`${c.hit.channel}:${c.root}`)
        // A thread kept without its newest reply (a list from before 0.27.0) is asked again.
        if (before && was?.last && unchangedSince(teamId, was, before.at)) {
          threads.push(was!)
          continue
        }
        try {
          const raw = await slack(key, 'conversations.replies', { channel: c.hit.channel, ts: c.root, limit: 1 })
          const root = (raw.messages as Raw[] | undefined)?.[0]
          const count = Number(root?.reply_count ?? 0)
          if (!root || !count) continue
          const latestReply = String(root.latest_reply ?? root.ts)
          // The newest reply too, for the row: one more call, as the jump to a reply does.
          const reuse = lastOf.get(`${c.hit.channel}:${c.root}`)
          let last: SlackMessage | null = reuse && reuse.latestReply === latestReply ? (reuse.last ?? null) : null
          if (!last && latestReply !== c.root) {
            try {
              const got = await slack(key, 'conversations.replies', { channel: c.hit.channel, ts: c.root, oldest: latestReply, latest: latestReply, inclusive: true, limit: 2 })
              const m = (got.messages as Raw[] | undefined)?.find((x) => String(x.ts) === latestReply)
              if (m) last = toMessage(m, selfId)
            } catch (error) {
              // The row shows the root instead. Slack asking to slow down stops the list after this one.
              const code = (error as Fail).code
              if (code === 'rate_limited' || code === 'unavailable' || code === 'not_permitted') slowed = error as Fail
            }
          }
          threads.push({
            channel: c.hit.channel,
            channelName: c.hit.channelName,
            kind: c.hit.kind,
            threadTs: c.root,
            root: toMessage(root, selfId),
            last,
            replyCount: count,
            latestReply,
            replyUsers: (Array.isArray(root.reply_users) ? root.reply_users : []).filter(isId).slice(0, 5)
          })
        } catch (error) {
          // A channel left since, or a deleted thread: not listed. Slack asking to slow down stops here.
          const code = (error as Fail).code
          const slackError = (error as Fail).slack
          if (code === 'rate_limited' || code === 'unavailable' || code === 'not_permitted') {
            slowed = error as Fail
            break
          }
          if (!['channel_not_found', 'thread_not_found', 'not_in_channel', 'message_not_found'].includes(String(slackError))) {
            slowed = error as Fail
            break
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, asked.length) }, one))
    // A part of the list is not the list: said, not kept (an empty one would read "no threads").
    if (slowed && !threads.length) throw slowed
    threads.sort((a, b) => cmpTs(b.latestReply, a.latestReply))
    const people = threads.map((t) => ({ user: t.root.user, text: `${t.root.text} ${t.last ? `${t.last.user ? `<@${t.last.user}> ` : ''}${t.last.text}` : ''} ${t.replyUsers.map((u) => `<@${u}>`).join(' ')}${t.kind === 'dm' && /^[UW][A-Z0-9]+$/.test(t.channelName) ? ` <@${t.channelName}>` : ''}` }))
    const answer: ThreadsAnswer = { threads, users: await missingUsers(teamId, key, people as unknown as SlackMessage[]), ...(slowed ? { partial: true } : {}) }
    if ((generation.get(teamId) ?? 0) === gen) {
      // A part is kept only for the panel that asks after threads.changed: the next open asks again.
      const at = Date.now()
      myThreads.set(teamId, { at, answer })
      if (!slowed) saveThreads(teamId, answer, at)
    }
    return answer
  }

  /** "Mark as read" on New or Thread: every item shown becomes read (conversations in Slack too). */
  orca.panels.handle('activity.readAll', async ({ teamId, part }) => {
    if (part !== 'convs' && part !== 'threads') throw fail('invalid_params', 'Unknown part.')
    const key = await token(teamId)
    const state = await getState(teamId)
    const items = activities.get(teamId)?.[part] ?? []
    for (const item of items) {
      if (part === 'threads') state.threadSeen[`${item.channel}:${item.threadTs}`] = maxTs(state.threadSeen[`${item.channel}:${item.threadTs}`], item.latestTs)
      else state.seen[item.channel] = maxTs(state.seen[item.channel], item.latestTs)
    }
    if (part === 'threads') void (async () => {
      for (const item of items.slice(0, 25)) if (item.threadTs) await markThreadInSlack(teamId, key, item.channel, item.threadTs, item.latestTs)
    })()
    saveState(teamId)
    await publish(teamId, activities.get(teamId)?.error ?? null)
    // Read in Slack too, in the background: the panel need not wait for up to 40 calls.
    if (part === 'convs')
      void (async () => {
        for (const item of items.slice(0, 40)) {
          try {
            await slack(key, 'conversations.mark', { channel: item.channel, ts: item.latestTs })
          } catch (error) {
            orca.log(`conversations.mark ${item.channel}: ${(error as Error).message}`)
            if ((error as Fail).code === 'rate_limited') break
          }
        }
      })()
    return { ok: true as const }
  })

  orca.panels.handle('conv.open', async ({ teamId, userId }) => {
    if (!isId(userId)) throw fail('invalid_params', 'Unknown person.')
    const raw = await slack(await token(teamId), 'conversations.open', { users: userId })
    const id = String(raw.channel?.id ?? '')
    if (!isId(id)) throw fail('action_failed', 'Slack did not open the conversation.')
    const conv: Conv = { id, kind: 'dm', name: '', userId }
    const team = teams.get(teamId)
    if (team && !team.convs.some((c) => c.id === id)) teams.set(teamId, { ...team, convs: [...team.convs, conv] })
    return { conv }
  })

  // ---------- the reactions you gave (needs the optional reactions:read) ----------

  /** How many times you gave each reaction, on your newest reacted items. `scope: false` = no reactions:read. */
  orca.panels.handle('emoji.reactions', async ({ teamId }) => {
    const key = await token(teamId)
    const self = selfOf(teamId, await list())
    if (!self) throw fail('not_permitted', 'Your Slack user is not known: connect the workspace again.')
    let items: Raw[] & { cut?: boolean }
    try {
      items = await paged(key, 'reactions.list', 'items', { full: true, limit: 100 }, REACTION_PAGES, true)
    } catch (error) {
      if ((error as Fail).slack === 'missing_scope') return { scope: false as const, counts: {}, items: 0, truncated: false }
      throw error
    }
    const counts: Record<string, number> = {}
    // A message with several of your reactions comes once per reaction, each copy with all of them.
    const seen = new Set<string>()
    for (const item of items) {
      const target = item.type === 'file_comment' ? (item.comment ?? {}) : (item.message ?? item.file ?? {})
      const id = item.type === 'file_comment' ? `c:${target.id}` : item.message ? `m:${item.channel}:${target.ts}` : `f:${target.id}`
      if (seen.has(id)) continue
      seen.add(id)
      for (const r of (target.reactions as Raw[] | undefined) ?? []) {
        const name = String(r.name ?? '')
        const users = Array.isArray(r.users) ? r.users.map(String) : []
        if (name && users.includes(self)) counts[name] = (counts[name] ?? 0) + 1
      }
    }
    // Cut by a rate limit: the panel keeps nothing of it and reads it all again next time.
    return { scope: true as const, counts, items: seen.size, truncated: Boolean(items.cut) }
  })

  /** A web link in Orca's own browser (the panel asked the person where to open it). */
  orca.panels.handle('link.orca', async ({ url }) => {
    if (typeof url !== 'string') throw fail('invalid_params', 'Not a web address.')
    try {
      await openInOrca(url, undefined, await focusedWorktree(() => orca.host.call('workspace.readContext')))
    } catch (error) {
      throw fail('unavailable', (error as Error).message)
    }
    return { ok: true as const }
  })

  orca.panels.handle('reaction.set', async ({ teamId, channel, ts, name, on }) => {
    if (!isId(channel) || !isTs(ts) || !isEmoji(name)) throw fail('invalid_params', 'Unknown reaction.')
    try {
      await slack(await token(teamId), on ? 'reactions.add' : 'reactions.remove', { channel, timestamp: ts, name })
    } catch (error) {
      // Already as asked (another device did it): not an error for the person.
      const code = (error as Fail).slack
      if (code !== 'already_reacted' && code !== 'no_reaction') throw error
    }
    touched(teamId, channel, null)
    return { ok: true as const }
  })

  /** A thumbnail as a data: URL: the panel frame cannot fetch, and Slack wants the token for files. */
  orca.panels.handle('file.thumb', async ({ teamId, url }) => {
    if (typeof url !== 'string' || !FILE_HOST.test(url)) throw fail('invalid_params', 'Not a Slack file.')
    const key = await token(teamId)
    let response: Response
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) })
    } catch (error) {
      throw fail('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
    }
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !type.startsWith('image/')) throw fail('action_failed', `Slack answered ${response.status} for the image.`)
    if (Number(response.headers.get('content-length') ?? 0) > THUMB_MAX) throw fail('too_large', 'The image is too big to show here.')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > THUMB_MAX) throw fail('too_large', 'The image is too big to show here.')
    return { dataUrl: `data:${type.split(';')[0]};base64,${toBase64(bytes)}` }
  })

  // ---------- uploads: the panel sends a file in pieces, then asks to send it ----------

  const uploads = new Map<string, { parts: string[]; at: number }>()
  const isUploadId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]{8,64}$/.test(value)

  orca.panels.handle('upload.chunk', async ({ uploadId, index, data }) => {
    if (!isUploadId(uploadId) || !Number.isInteger(index) || index < 0 || index >= CHUNKS_MAX || typeof data !== 'string' || data.length > CHUNK_MAX)
      throw fail('invalid_params', 'Bad upload piece.')
    for (const [id, u] of uploads) if (Date.now() - u.at > 10 * 60_000) uploads.delete(id)
    const entry = uploads.get(uploadId) ?? { parts: [], at: Date.now() }
    entry.parts[index] = data
    entry.at = Date.now()
    uploads.set(uploadId, entry)
    return { ok: true as const }
  })

  orca.panels.handle('upload.send', async ({ teamId, channel, threadTs, text, files, broadcast }, { signal }) => {
    // The panel waits 120 s: stop before that, and never post the message after it gave up.
    const deadline = Date.now() + 110_000
    const budget = () => {
      const left = deadline - Date.now()
      if (left <= 0 || signal.aborted) throw fail('timeout', 'The upload took too long. Try fewer or smaller files.')
      return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(left)]) : AbortSignal.timeout(left)
    }
    if (!isId(channel)) throw fail('invalid_params', 'Unknown conversation.')
    if (threadTs !== undefined && !isTs(threadTs)) throw fail('invalid_params', 'Bad thread.')
    if (!Array.isArray(files) || !files.length || files.length > 10) throw fail('invalid_params', 'Choose 1 to 10 files.')
    const comment = typeof text === 'string' && text.trim() ? cleanText(text) : undefined
    let sent: { ok: true; warning?: string } = { ok: true }
    const key = await token(teamId)
    const ids: { id: string; title: string }[] = []
    try {
      for (const f of files) {
        const entry = uploads.get(f.uploadId)
        if (!entry) throw fail('conflict', 'The file did not reach the plugin. Attach it again.')
        const bytes = fromBase64(entry.parts.join(''))
        if (bytes.length !== f.size || bytes.length === 0 || bytes.length > UPLOAD_MAX) throw fail('invalid_params', `${f.name}: the file arrived incomplete.`)
        const name = String(f.name ?? 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'file'
        const target = await slack(key, 'files.getUploadURLExternal', { filename: name, length: bytes.length })
        const url = String(target.upload_url ?? '')
        if (!FILE_HOST.test(url)) throw fail('action_failed', 'Slack gave an upload address that is not its file host.')
        const putSignal = budget()
        let put: Response
        try {
          put = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/octet-stream' },
            body: bytes,
            redirect: 'error',
            signal: putSignal
          })
        } catch (error) {
          throw fail('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
        }
        if (!put.ok) throw fail('action_failed', `Slack refused the file ${name} (${put.status}).`)
        ids.push({ id: String(target.file_id), title: name })
      }
      // Slack's upload cannot also send a thread reply to the channel. With "Also send to", the
      // files go to the thread alone, then the text and the files' links go as a reply that is also
      // sent to the channel (Slack shows a file link of the workspace as the file).
      const alsoChannel = !!threadTs && broadcast === true
      await slack(
        key,
        'files.completeUploadExternal',
        { files: JSON.stringify(ids), channel_id: channel, thread_ts: threadTs, initial_comment: alsoChannel ? undefined : comment },
        budget()
      )
      if (alsoChannel) {
        // The files are in the thread now: a failure from here must not make a retry upload them again.
        try {
          const links: string[] = []
          for (const f of ids) {
            const info = await slack(key, 'files.info', { file: f.id }, budget())
            const link = String(info?.file?.permalink ?? '')
            if (link.startsWith('https://')) links.push(`<${link}|${f.title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '¦')}>`)
          }
          if (!links.length && !comment) throw new Error('no file link')
          await slack(key, 'chat.postMessage', { channel, thread_ts: threadTs, reply_broadcast: true, text: [comment, ...links].filter(Boolean).join('\n') }, budget())
        } catch (error) {
          orca.log(`also send to channel failed: ${(error as Error).message}`)
          sent = { ok: true, warning: 'The files are in the thread, but sending to the channel failed. Send the text again, without the files.' }
        }
      }
    } finally {
      for (const f of files) uploads.delete(f.uploadId)
    }
    touched(teamId, channel, threadTs ?? null)
    return sent
  })
}
