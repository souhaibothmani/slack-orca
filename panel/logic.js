// The panel's pure logic, with no DOM: Slack text in and out, mentions, lists and times.
// Tested in Node by test/logic.test.mjs.
import { EMOJI_DATA, SKIN_TONES } from './emoji-data.js'

// ---------- times ----------

/** Slack timestamps ("1733048000.123456") compare as numbers; strings keep the microseconds. */
export function cmpTs(a, b) {
  const [as, af = ''] = String(a).split('.')
  const [bs, bf = ''] = String(b).split('.')
  if (as.length !== bs.length) return as.length - bs.length
  if (as !== bs) return as < bs ? -1 : 1
  const x = af.padEnd(6, '0')
  const y = bf.padEnd(6, '0')
  return x === y ? 0 : x < y ? -1 : 1
}

export const tsDate = (ts) => new Date(Number(String(ts).split('.')[0]) * 1000)

export function clock(ts) {
  const d = tsDate(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

export function dayLabel(ts, now = new Date()) {
  const d = tsDate(ts)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (dayKey(d) === dayKey(now)) return 'Today'
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday'
  const opts = { weekday: 'short', day: 'numeric', month: 'short' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString('en-GB', opts)
}

export const sameDay = (a, b) => dayKey(tsDate(a)) === dayKey(tsDate(b))

const SYSTEM = new Set(['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name', 'group_join', 'group_leave', 'group_topic', 'group_purpose', 'channel_archive', 'pinned_item'])
export const isSystem = (m) => SYSTEM.has(m.subtype)

/** Slack shows the name again after 5 minutes, a new day, or another author. */
export function startsGroup(prev, m) {
  if (!prev || isSystem(m) || isSystem(prev)) return true
  if (prev.user !== m.user || prev.botName !== m.botName) return true
  if (!sameDay(prev.ts, m.ts)) return true
  return Number(String(m.ts).split('.')[0]) - Number(String(prev.ts).split('.')[0]) > 300
}

// ---------- pages of messages ----------

/**
 * The newest page replaces everything from its first message on: catches edits, deletes, replies.
 * When more messages arrived than one page holds (`pageHasMore` and the page starts after the last
 * message shown), keeping the old ones would hide a gap: start again from the page (`reset`).
 */
export function mergeLatest(messages, page, pageHasMore = false) {
  if (!page.length) return { messages: [], reset: true }
  const first = page[0].ts
  const last = messages[messages.length - 1]
  if (pageHasMore && (!last || cmpTs(last.ts, first) < 0)) return { messages: page, reset: true }
  return { messages: [...messages.filter((m) => cmpTs(m.ts, first) < 0), ...page], reset: false }
}

export function prependOlder(messages, page) {
  if (!messages.length) return page
  const first = messages[0].ts
  return [...page.filter((m) => cmpTs(m.ts, first) < 0), ...messages]
}

// ---------- people and conversations ----------

export function indexTeam(team, extra = []) {
  const users = new Map()
  const handles = new Map()
  for (const u of [...(team?.users ?? []), ...extra]) {
    users.set(u.id, u)
    handles.set(u.handle, u)
  }
  const convs = new Map((team?.convs ?? []).map((c) => [c.id, c]))
  return { users, handles, convs, selfId: team?.selfId ?? '' }
}

export function userLabel(ctx, id) {
  if (id === 'USLACKBOT') return 'Slackbot'
  return ctx.users.get(id)?.label ?? id
}

/** "mpdm-anna--bob--carl-1" -> "Anna, Bob, Carl", without yourself. */
export function groupTitle(ctx, name) {
  const handles = String(name).replace(/^mpdm-/, '').replace(/-\d+$/, '').split('--').filter(Boolean)
  const self = ctx.users.get(ctx.selfId)?.handle
  const names = handles.filter((h) => h !== self).map((h) => ctx.handles.get(h)?.label ?? h)
  return names.join(', ') || name
}

export function convTitle(ctx, conv) {
  if (!conv) return 'Conversation'
  if (conv.kind === 'dm') {
    const label = userLabel(ctx, conv.userId)
    return conv.userId === ctx.selfId ? `${label} (you)` : label
  }
  if (conv.kind === 'group') return groupTitle(ctx, conv.name)
  return conv.name
}

const fold = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/** Every word of the query starts a word of the text: "ro va" finds "Robin Vale". */
export function matches(text, query) {
  const words = fold(text).split(/[\s._\-,()]+/).filter(Boolean)
  const asked = fold(query).split(/\s+/).filter(Boolean)
  return asked.every((q) => words.some((w) => w.startsWith(q)))
}

/**
 * Sidebar sections: channels (public and private), then DMs and group DMs, the most recent first,
 * as Slack orders them. `recent` is the newest message seen per conversation; without one, Slack's
 * own "changed" time; then the name.
 */
export function sections(ctx, convs, query = '', recent = {}) {
  const named = convs
    .filter((c) => !(c.kind === 'dm' && ctx.users.get(c.userId)?.deleted))
    .map((c) => ({ conv: c, title: convTitle(ctx, c), when: Math.max(Number(String(recent[c.id] ?? '0').split('.')[0]), c.updated ?? 0) }))
    .filter((x) => !query.trim() || matches(x.title, query))
  const byRecent = (a, b) => b.when - a.when || fold(a.title).localeCompare(fold(b.title))
  return {
    channels: named.filter((x) => x.conv.kind === 'channel' || x.conv.kind === 'private').sort(byRecent),
    dms: named.filter((x) => x.conv.kind === 'dm' || x.conv.kind === 'group').sort(byRecent)
  }
}

// ---------- incoming text: Slack mrkdwn to a small tree ----------

const EMOJI = {
  smile: '😄', smiley: '😃', grinning: '😀', grin: '😁', joy: '😂', rofl: '🤣', sweat_smile: '😅', laughing: '😆',
  wink: '😉', blush: '😊', slightly_smiling_face: '🙂', upside_down_face: '🙃', heart_eyes: '😍', kissing_heart: '😘',
  thinking_face: '🤔', neutral_face: '😐', expressionless: '😑', unamused: '😒', roll_eyes: '🙄', grimacing: '😬',
  relieved: '😌', pensive: '😔', sleepy: '😪', sleeping: '😴', mask: '😷', sunglasses: '😎', nerd_face: '🤓',
  confused: '😕', worried: '😟', open_mouth: '😮', astonished: '😲', flushed: '😳', pleading_face: '🥺', cry: '😢',
  sob: '😭', scream: '😱', angry: '😠', rage: '😡', exploding_head: '🤯', partying_face: '🥳', star_struck: '🤩',
  hugging_face: '🤗', shushing_face: '🤫', face_with_hand_over_mouth: '🤭', melting_face: '🫠', saluting_face: '🫡',
  eyes: '👀', '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', ok_hand: '👌', clap: '👏', pray: '🙏',
  raised_hands: '🙌', muscle: '💪', wave: '👋', point_up: '☝️', point_right: '👉', point_left: '👈', v: '✌️',
  crossed_fingers: '🤞', handshake: '🤝', heart: '❤️', broken_heart: '💔', fire: '🔥', '100': '💯', tada: '🎉',
  sparkles: '✨', star: '⭐', boom: '💥', rocket: '🚀', white_check_mark: '✅', heavy_check_mark: '✔️', x: '❌',
  warning: '⚠️', question: '❓', exclamation: '❗', bulb: '💡', memo: '📝', pushpin: '📌', calendar: '📅',
  date: '📅', email: '📧', phone: '📱', computer: '💻', bug: '🐛', lock: '🔒', key: '🔑', moneybag: '💰',
  chart_with_upwards_trend: '📈', hourglass: '⌛', alarm_clock: '⏰', coffee: '☕', beer: '🍺', pizza: '🍕',
  see_no_evil: '🙈', skull: '💀', ghost: '👻', robot_face: '🤖', zap: '⚡', sunny: '☀️', rainbow: '🌈',
  arrow_right: '➡️', arrow_left: '⬅️', arrow_up: '⬆️', arrow_down: '⬇️', heavy_plus_sign: '➕', red_circle: '🔴',
  large_green_circle: '🟢', large_blue_circle: '🔵', white_circle: '⚪', black_circle: '⚫', speech_balloon: '💬',
  link: '🔗', gift: '🎁', trophy: '🏆', medal: '🏅', crown: '👑', gem: '💎', money_with_wings: '💸', ok: '🆗',
  new: '🆕', sos: '🆘', no_entry: '⛔', stop_sign: '🛑', checkered_flag: '🏁', triangular_flag_on_post: '🚩'
}

/** The emoji for a Slack name (":wave::skin-tone-3:" without the outer colons), or null. */
export function emoji(name) {
  const [, base, tone] = /^(.*?)(?:::skin-tone-([2-6](?:-[2-6])?))?$/.exec(String(name))
  // Own keys only: ":constructor:" or ":tostring:" must not find the object's built-ins.
  const char = Object.hasOwn(EMOJI, base) ? EMOJI[base] : Object.hasOwn(EMOJI_DATA, base) ? EMOJI_DATA[base] : null
  if (!char) return null
  // The exact sequence from the data: a tone goes inside a ZWJ sequence, not at its end.
  const tones = tone && Object.hasOwn(SKIN_TONES, base) ? SKIN_TONES[base] : null
  return tones && Object.hasOwn(tones, tone) ? tones[tone] : char
}

// ---------- the emoji you use most ----------

const NAME_TOKEN = /:([a-z0-9_+'-]+(?:::skin-tone-[2-6](?:-[2-6])?)?):/g
let BY_CHAR = null
/** The Slack name of an emoji typed as a character (the common name first). */
function nameOfChar(char) {
  if (!BY_CHAR) {
    BY_CHAR = new Map()
    for (const [n, c] of [...Object.entries(EMOJI), ...Object.entries(EMOJI_DATA)]) {
      if (!BY_CHAR.has(c)) BY_CHAR.set(c, n)
      const bare = c.replace(/\uFE0F/g, '')
      if (!BY_CHAR.has(bare)) BY_CHAR.set(bare, n)
    }
  }
  // A skin tone counts as its emoji.
  const plain = char.replace(/\uFE0F/g, '').replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '')
  return BY_CHAR.get(char) ?? BY_CHAR.get(char.replace(/\uFE0F/g, '')) ?? BY_CHAR.get(plain) ?? null
}

/** One name per emoji: ":thumbsup:", ":+1:", 👍 and 👍🏽 all count as "+1". */
export function emojiKey(name) {
  const base = String(name).replace(/::skin-tone-[2-6](?:-[2-6])?$/, '')
  const char = emoji(base)
  return char ? (nameOfChar(char) ?? base) : null
}

/** How many times each emoji is in a text: ":name:" tokens and emoji typed as characters. */
export function countEmoji(text) {
  const out = {}
  const add = (n) => n && (out[n] = (out[n] ?? 0) + 1)
  const s = String(text ?? '')
  for (const m of s.matchAll(NAME_TOKEN)) add(emojiKey(m[1]))
  const rest = s.replace(NAME_TOKEN, ' ')
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    for (const { segment } of new Intl.Segmenter().segment(rest)) {
      // Real emoji only: © or ™ draw as text; a keycap (1️⃣) or a skin tone counts.
      if (!/\p{Emoji_Presentation}|\uFE0F|[\u{1F3FB}-\u{1F3FF}]|\u20E3/u.test(segment)) continue
      add(nameOfChar(segment))
    }
  }
  return out
}

/** Counts added to a usage record ({ name: { n, at } }). */
export function addUsage(usage, counts, at = Date.now()) {
  const next = { ...(usage ?? {}) }
  for (const [k, c] of Object.entries(counts ?? {})) if (c > 0) next[k] = { n: (next[k]?.n ?? 0) + c, at }
  return next
}

/** The most used emoji names, most first (the latest used wins a tie). */
export function topEmoji(usage, n = 5) {
  return Object.entries(usage ?? {})
    .filter(([k, v]) => v && v.n > 0 && emoji(k))
    .sort((a, b) => b[1].n - a[1].n || b[1].at - a[1].at)
    .slice(0, n)
    .map(([k]) => k)
}

/** The pinned favourites: they head "Frequently used" always, in this order. */
export const PINNED_EMOJI = ['fire', '+1', 'white_check_mark', '100', 'pray']

/**
 * The "Frequently used" row: the pinned emoji first, then your most used ones while the row has
 * room (`n` long, as before).
 */
export function frequentEmoji(usage, n = 5) {
  const out = PINNED_EMOJI.slice(0, n)
  for (const k of topEmoji(usage, n + PINNED_EMOJI.length)) {
    if (out.length >= n) break
    if (!out.includes(k)) out.push(k)
  }
  return out
}

/** Names for the reaction picker: the common ones first, then every emoji whose name matches. */
export function searchEmoji(query, limit = 48) {
  const q = String(query).trim().toLowerCase()
  if (!q) return EMOJI_NAMES.slice(0, limit)
  const seen = new Set()
  const out = []
  for (const n of [...EMOJI_NAMES, ...Object.keys(EMOJI_DATA)]) {
    if (out.length >= limit) break
    const char = emoji(n)
    if (!n.includes(q) || seen.has(char)) continue
    seen.add(char)
    out.push(n)
  }
  return out
}

/** "Robin Vale, Sofia and you reacted with :raised_hands:" for a reaction's tooltip. */
export function whoReacted(ctx, r) {
  const ids = Array.isArray(r.users) ? r.users : []
  const names = ids.map((id) => (id === ctx.selfId ? 'you' : userLabel(ctx, id)))
  const more = Math.max(0, r.count - ids.length)
  if (more) names.push(`${more} other${more === 1 ? '' : 's'}`)
  if (!names.length) return `:${r.name}:`
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${list} reacted with :${r.name}:`
}

export const unescape = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** One <…> entity of Slack text as a node. */
function entity(inner, ctx) {
  const bar = inner.indexOf('|')
  const target = bar < 0 ? inner : inner.slice(0, bar)
  const label = bar < 0 ? '' : unescape(inner.slice(bar + 1))
  if (target.startsWith('@')) {
    const id = target.slice(1)
    const name = ctx.users.has(id) || !label ? userLabel(ctx, id) : label
    return { t: 'user', id, label: '@' + name.replace(/^@/, ''), me: id === ctx.selfId }
  }
  if (target.startsWith('#')) {
    const id = target.slice(1)
    const conv = ctx.convs.get(id)
    return { t: 'channel', id, label: '#' + (conv?.name || label || id) }
  }
  if (target.startsWith('!')) {
    const word = target.slice(1)
    if (word === 'here' || word === 'channel' || word === 'everyone') return { t: 'special', label: '@' + word, me: true, token: `<!${word}>` }
    if (word.startsWith('subteam^')) return { t: 'special', label: label || '@group', me: false, token: `<!${word}>` }
    return { t: 'text', v: label || word }
  }
  const url = unescape(target)
  return { t: 'link', url, label: label || url }
}

const STYLES = [
  { mark: '*', t: 'b' },
  { mark: '_', t: 'i' },
  { mark: '~', t: 's' }
]

/** *bold*, _italic_, ~strike~ inside plain text (entities and code are cut out before). */
function styled(text) {
  let best = null
  for (const s of STYLES) {
    const m = s.mark === '*' ? '\\*' : s.mark
    const re = new RegExp(`(^|[^\\w${m}])${m}(?=\\S)([^${m}\\n]*?\\S)${m}(?![\\w${m}])`)
    const found = re.exec(text)
    if (found && (!best || found.index + found[1].length < best.start)) {
      best = { s, start: found.index + found[1].length, end: found.index + found[0].length, inner: found[2] }
    }
  }
  if (!best) return text ? [{ t: 'text', v: unescape(text) }] : []
  return [
    ...(best.start ? [{ t: 'text', v: unescape(text.slice(0, best.start)) }] : []),
    { t: best.s.t, children: styled(best.inner) },
    ...styled(text.slice(best.end))
  ]
}

/** One line: entities, `code` and :emoji: first, then styles in the text between. */
export function inline(line, ctx) {
  const out = []
  const re = /<([^<>\n]+)>|`([^`\n]+)`|:([a-z0-9_+'-]+(?:::skin-tone-\d(?:-\d)?)?):/g
  let last = 0
  let found
  const plain = []
  const flush = () => {
    if (!plain.length) return
    out.push(...styled(plain.join('')))
    plain.length = 0
  }
  while ((found = re.exec(line))) {
    if (found[3] !== undefined && !emoji(found[3])) {
      // ":foo:smile:": the closing colon of an unknown name may open the next one.
      re.lastIndex = found.index + 1
      continue
    }
    plain.push(line.slice(last, found.index))
    last = found.index + found[0].length
    if (found[1] !== undefined) {
      flush()
      out.push(entity(found[1], ctx))
    } else if (found[2] !== undefined) {
      flush()
      out.push({ t: 'code', v: unescape(found[2]) })
    } else {
      plain.push(emoji(found[3]))
    }
  }
  plain.push(line.slice(last))
  flush()
  return out
}

/** Each <…> entity as its label and the rest unescaped, with no styles or emoji: code blocks. */
function literal(text, ctx, onEntity) {
  let out = ''
  let last = 0
  for (const found of String(text).matchAll(/<([^<>\n]+)>/g)) {
    out += unescape(text.slice(last, found.index))
    last = found.index + found[0].length
    const node = entity(found[1], ctx)
    const after = text.slice(last, last + 1)
    out += onEntity ? onEntity(node, found[1], found[0], out, after) : node.t === 'text' ? node.v : node.label
  }
  return out + unescape(text.slice(last))
}

/** Plain text of a node tree, for previews. */
export function plain(nodes) {
  return nodes.map((n) => (n.children ? plain(n.children) : n.v ?? n.label ?? '')).join('')
}

// A list item: "• ", "- ", "* " or "1. ", 4 spaces per level (Slack's own lists, see richListText).
const LIST_ITEM = /^( *)(?:([•◦▪▫‣-]|\*)|(\d{1,3})[.)]) +(\S.*)$/
// Slack marks deeper items with other bullets when it leaves the spaces out.
const GLYPH_DEPTH = { '◦': 1, '▪': 2, '▫': 2 }

/**
 * Blocks: { t: 'p' | 'quote', lines: Node[][] }, { t: 'pre', v } and
 * { t: 'list', items: { depth, ordered, n, lines: Node[][] }[], lines: Node[][] } (the lines as written).
 */
export function parse(text, ctx) {
  const blocks = []
  const parts = String(text ?? '').split(/```/)
  // An unclosed fence stays text: join it back onto the text before it.
  if (parts.length % 2 === 0) parts.push(parts.splice(-2).join('```'))
  parts.forEach((part, i) => {
    // Odd parts sit between ``` fences.
    if (i % 2 === 1) {
      const lines = part.replace(/^\n/, '').replace(/\n$/, '').split('\n')
      blocks.push({ t: 'pre', v: lines.map((l) => literal(l, ctx)).join('\n') })
      return
    }
    let source = part
    if (i > 0) source = source.replace(/^\n/, '')
    if (i < parts.length - 1) source = source.replace(/\n$/, '')
    if (!source && parts.length > 1) return
    for (const line of source.split('\n')) {
      const prev = blocks[blocks.length - 1]
      // A line break inside an item: the next line is indented under it, 3 spaces past the item's
      // level (an empty line too), even when it starts like an item.
      if (prev && prev.t === 'list' && /^( {4})* {3}(\S|$)/.test(line)) {
        prev.items[prev.items.length - 1].lines.push(inline(line.trimStart(), ctx))
        prev.lines.push(inline(line, ctx))
        continue
      }
      const item = LIST_ITEM.exec(line)
      if (item) {
        const [, spaces, glyph, n, rest] = item
        const depth = Math.min(spaces ? Math.floor(spaces.length / 4) : (GLYPH_DEPTH[glyph] ?? 0), 8)
        const entry = { depth, ordered: n !== undefined, n: n === undefined ? 1 : Number(n), lines: [inline(rest, ctx)] }
        // `lines` keeps each line as written, marker too: previews, copy and edit read it.
        if (prev && prev.t === 'list') {
          prev.items.push(entry)
          prev.lines.push(inline(line, ctx))
        } else blocks.push({ t: 'list', items: [entry], lines: [inline(line, ctx)] })
        continue
      }
      const quote = /^&gt;\s?/.exec(line)
      const kind = quote ? 'quote' : 'p'
      const nodes = inline(quote ? line.slice(quote[0].length) : line, ctx)
      if (prev && prev.t === kind) prev.lines.push(nodes)
      else blocks.push({ t: kind, lines: [nodes] })
    }
  })
  return blocks
}

// ---------- outgoing text: what was typed to Slack text ----------

export const escapeSlack = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const SPECIALS = [
  { label: '@here', token: '<!here>' },
  { label: '@channel', token: '<!channel>' },
  { label: '@everyone', token: '<!everyone>' }
]

/**
 * `tokens` are what the composer inserted: { label: '@Robin Vale', token: '<@U123>' }. Each
 * label still in the text, as a whole word, becomes its token; the rest is escaped as Slack asks.
 */
export function encode(text, tokens = []) {
  // A token marked `once` (a link found when editing) is used for one occurrence only, in order:
  // the same word elsewhere in the text stays plain instead of becoming the link too.
  // `nth` says which occurrence of its label it was (0 = the first), so the link stays on its word.
  const byLabel = new Map()
  for (const x of [...tokens, ...SPECIALS]) {
    const label = escapeSlack(x.label)
    const entry = byLabel.get(label) ?? { always: null, once: new Map(), seen: 0 }
    if (x.once) entry.once.set(x.nth ?? entry.once.size, x.token)
    else entry.always ??= x.token
    byLabel.set(label, entry)
  }
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length)
  const escaped = escapeSlack(text)
  if (!labels.length) return escaped
  const re = new RegExp(`(^|[^\\w@#])(${labels.map(escapeRe).join('|')})(?![\\w])`, 'g')
  return escaped.replace(re, (_, before, label) => {
    const entry = byLabel.get(label)
    const nth = entry.seen++
    // A link found when editing wins over a mention with the same label: "@here" as a link text
    // must not become a real @here that notifies the channel.
    return before + (entry.once.get(nth) ?? entry.always ?? label)
  })
}

/** How many times `label` stands as a whole word in `text`, with encode's rule. */
function count(text, label) {
  const re = new RegExp(`(^|[^\\w@#])(${escapeRe(label)})(?![\\w])`, 'g')
  return [...text.matchAll(re)].length
}

/** Slack text back to what the composer shows when editing, with the tokens to re-encode it. */
export function decode(text, ctx) {
  const tokens = []
  /** Two mentions that show the same name keep apart: the second gets its id. */
  const add = (label, token, extra = {}) => {
    const clash = tokens.some((x) => x.label === label && x.token !== token && !x.once && !extra.once)
    const name = clash ? `${label} (${ctx.users.get(token.slice(2, -1))?.handle ?? token.slice(2, -1)})` : label
    tokens.push({ label: name, token, ...extra })
    return name
  }
  const out = literal(String(text ?? ''), ctx, (node, inner, whole, before, after) => {
    if (node.t === 'user') return add(node.label, `<@${node.id}>`)
    if (node.t === 'channel') return add(node.label, `<#${node.id}>`)
    if (node.t === 'special' && inner.startsWith('!subteam^')) return add(node.label, `<${inner.split('|')[0]}>`)
    if (node.t === 'link' && node.label !== node.url) {
      // A link glued to a word ("foo<url|bar>", "<url|PR>s") cannot be found again as a whole word,
      // and its url glued to the word would be a wrong link: keep the text right, drop the link.
      if (/\w$/.test(before) || /^\w/.test(after)) return node.label
      return add(node.label, whole, { once: true, nth: count(before, node.label) })
    }
    if (node.t === 'link') return node.url
    return node.t === 'text' ? node.v : node.label
  })
  return { text: out, tokens }
}

// ---------- the mention picker ----------

/** The @word or #word being typed just before the caret, if any. */
export function mentionAt(text, caret) {
  const before = String(text).slice(0, caret)
  const m = /(?:^|[\s(])([@#])([^\s@#]{0,40})$/.exec(before)
  if (!m) return null
  return { trigger: m[1], query: m[2], start: caret - m[2].length - 1 }
}

export function suggest(ctx, convs, trigger, query, limit = 8) {
  if (trigger === '#') {
    return convs
      .filter((c) => (c.kind === 'channel' || c.kind === 'private') && (!query || matches(c.name, query)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((c) => ({ key: c.id, label: '#' + c.name, sub: c.kind === 'private' ? 'private' : '', token: `<#${c.id}>` }))
  }
  const specials = SPECIALS.filter((s) => s.label.slice(1).startsWith(fold(query))).map((s) => ({
    key: s.token,
    label: s.label,
    sub: s.label === '@here' ? 'people online in this conversation' : 'everyone in this conversation',
    token: s.token
  }))
  const people = [...ctx.users.values()]
    .filter((u) => !u.deleted && u.id !== 'USLACKBOT' && (!query || matches(`${u.label} ${u.realName} ${u.handle}`, query)))
    .sort((a, b) => {
      const pa = fold(a.label).startsWith(fold(query)) ? 0 : 1
      const pb = fold(b.label).startsWith(fold(query)) ? 0 : 1
      return pa - pb || fold(a.label).localeCompare(fold(b.label))
    })
    .slice(0, limit)
    .map((u) => ({ key: u.id, label: '@' + u.label, sub: u.realName && u.realName !== u.label ? u.realName : '@' + u.handle, token: `<@${u.id}>` }))
  return [...people, ...(query ? specials : [])].slice(0, limit)
}

/** Two people with the same name: the second gets its handle, so each label maps to one token. */
export function uniqueLabel(tokens, pick, ctx) {
  const clash = tokens.some((x) => x.label === pick.label && x.token !== pick.token)
  if (!clash) return pick.label
  const handle = ctx.users.get(pick.key)?.handle
  return handle ? `${pick.label} (${handle})` : `${pick.label} (${pick.key})`
}

// ---------- links ----------

/** The message in Slack's own app: https://team.slack.com/archives/C1/p1733048000123456 */
export function archiveUrl(base, channel, ts, threadTs) {
  if (!base) return null
  const root = base.endsWith('/') ? base : base + '/'
  const p = ts ? `/p${String(ts).replace('.', '')}` : ''
  const thread = ts && threadTs && threadTs !== ts ? `?thread_ts=${threadTs}&cid=${channel}` : ''
  return `${root}archives/${channel}${p}${thread}`
}

export const safeUrl = (url) => /^(https?:|mailto:)/i.test(String(url))

// ---------- v0.2: people, previews, emoji list ----------

/** People you have no DM with yet, for "write to someone": the filter shows them under Persone. */
export function people(ctx, convs, query, limit = 8) {
  if (!query.trim()) return []
  const withDm = new Set(convs.filter((c) => c.kind === 'dm').map((c) => c.userId))
  return [...ctx.users.values()]
    .filter((u) => !u.deleted && !u.bot && u.id !== ctx.selfId && !withDm.has(u.id) && matches(`${u.label} ${u.realName} ${u.handle}`, query))
    .sort((a, b) => fold(a.label).localeCompare(fold(b.label)))
    .slice(0, limit)
}

/** One line of a message for a list row: names for mentions, no styles, at most `max` characters. */
export function preview(text, ctx, max = 120) {
  for (const b of parse(text, ctx)) {
    const line = b.t === 'pre' ? b.v.split('\n').find((l) => l.trim()) : b.lines.map((l) => plain(l)).find((l) => l.trim())
    if (line && line.trim()) {
      const one = line.replace(/\s+/g, ' ').trim()
      return one.length > max ? one.slice(0, max - 1) + '…' : one
    }
  }
  return ''
}

/** Emoji names for the reaction picker, one name per picture, in the table's order. */
export const EMOJI_NAMES = (() => {
  const seen = new Set()
  return Object.entries(EMOJI)
    .filter(([, char]) => !seen.has(char) && seen.add(char))
    .map(([name]) => name)
})()

/** Who reacted is not kept; the count and whether you did are. Toggling yours changes both. */
export function toggleReaction(reactions, name, selfId = '') {
  const found = reactions.find((r) => r.name === name)
  const users = (r) => (Array.isArray(r.users) ? r.users : [])
  if (!found) return [...reactions, { name, count: 1, mine: true, users: selfId ? [selfId] : [] }]
  if (!found.mine)
    return reactions.map((r) => (r.name === name ? { ...r, count: r.count + 1, mine: true, users: selfId ? [...users(r), selfId] : users(r) } : r))
  return reactions
    .map((r) => (r.name === name ? { ...r, count: r.count - 1, mine: false, users: users(r).filter((u) => u !== selfId) } : r))
    .filter((r) => r.count > 0)
}

// ---------- the Slack app manifest shown in Connect (same as slack-app-manifest.json) ----------

export const MANIFEST = {
  display_information: {
    name: 'Orca Slack',
    description: 'Read and write Slack from the Orca sidebar, as yourself.'
  },
  oauth_config: {
    scopes: {
      user: [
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
        'search:read',
        'im:write',
        'channels:write',
        'groups:write',
        'mpim:write',
        'reactions:read',
        'reactions:write',
        'files:read',
        'files:write',
        'team:read'
      ]
    }
  },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, is_hosted: false, token_rotation_enabled: false }
}

export const MANIFEST_TEXT = JSON.stringify(MANIFEST, null, 2)

/** The first message after the read mark that someone else wrote: the "New messages" line goes
 *  before it. Null when there is no mark or nothing new. */
export function firstUnread(messages, lastRead, selfId) {
  if (!lastRead) return null
  const m = messages.find((x) => cmpTs(x.ts, lastRead) > 0 && x.user !== selfId && !SYSTEM.has(x.subtype))
  return m ? m.ts : null
}

// ---------- formatting in the composer ----------

/**
 * Wraps the selection in a Slack format mark (* bold, _ italic, ~ strike, ` code), or takes the
 * mark away when the selection already has it. With nothing selected: two marks, caret between.
 * Answers the new text and selection.
 */
export function toggleWrap(value, start, end, mark) {
  const text = String(value)
  const m = mark.length
  if (start === end) return { value: text.slice(0, start) + mark + mark + text.slice(end), start: start + m, end: start + m }
  const inside = text.slice(start, end)
  if (inside.length > 2 * m && inside.startsWith(mark) && inside.endsWith(mark))
    return { value: text.slice(0, start) + inside.slice(m, -m) + text.slice(end), start, end: end - 2 * m }
  if (text.slice(start - m, start) === mark && text.slice(end, end + m) === mark)
    return { value: text.slice(0, start - m) + inside + text.slice(end + m), start: start - m, end: end - m }
  return { value: text.slice(0, start) + mark + inside + mark + text.slice(end), start: start + m, end: end + m }
}

/** A URL Slack can link: http, https or mailto, written without spaces; "www.x" gets https. */
export function cleanUrl(raw) {
  const url = String(raw ?? '').trim()
  if (!url || /\s/.test(url)) return null
  const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`
  return safeUrl(full) ? full.replace(/[<>|]/g, (c) => encodeURIComponent(c)) : null
}

/**
 * The composer token for a link: `label` shown in the text, sent as <url|label>. `before` is the
 * text before the label, so the link stays on this occurrence of the label (see encode).
 */
export function linkToken(before, label, url) {
  return { label, token: `<${url}|${escapeSlack(label)}>`, once: true, nth: count(before, label) }
}

/** True when `label` stands as a whole word between `before` and `after`, as encode needs it. */
export function standsAlone(before, label, after) {
  return label.length > 0 && /(^|[^\w@#])$/.test(before) && !/^\w/.test(after)
}
