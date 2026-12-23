// The Slack panel: plain DOM in Orca's sandboxed frame. It talks only to the plugin's own worker
// (`orca.plugin.request` / `orca.plugin.on`), which is the part that calls Slack.
// Screens: Connect -> Conversations -> Conversation -> Thread, with a back button.
import { keep, kept, keptLoaded, loadKept, onKeptLate } from './keep.js'
import { installAccents } from './accent.js'
import { openLink } from './links.js'
import {
  MANIFEST_TEXT,
  archiveUrl,
  clock,
  cmpTs,
  convTitle,
  firstUnread,
  escapeSlack,
  cleanUrl,
  searchEmoji,
  whoReacted,
  dayLabel,
  emoji,
  indexTeam,
  isSystem,
  matches,
  mentionAt,
  mergeLatest,
  parse,
  people,
  prependOlder,
  preview,
  safeUrl,
  sameDay,
  sections,
  startsGroup,
  suggest,
  toggleReaction,
  groupTitle,
  userLabel,
  addUsage,
  countEmoji,
  emojiKey,
  frequentEmoji
} from './logic.js'
import { appendQuote, buildRich, caretText, caretToEnd, insertChip, insertLink, insertPlain, leaveQuote, serializeRich, toggleCode, toggleQuote, wholeWords } from './rich.js'

const orca = window.orca
// Formats as <b>, <i>, <strike> tags, which the box turns into Slack text, not as CSS styles.
try {
  document.execCommand('styleWithCSS', false, false)
} catch {}
// Parts of the panel's kept state (keep.js): it lasts when Orca closes the panel for another one.
const NAV_KEY = 'slack.nav'
const FOLD_KEY = 'slack.collapsed'
const SPEED_KEY = 'slack.speed'
const DRAFTS_KEY = 'slack.drafts'
const EDIT_KEY = 'slack.editing'
/** Drafts kept, newest last, and the characters kept per text: the kept state stays small. */
const DRAFTS_KEPT = 30
const TEXT_KEPT = 20_000
/** All kept drafts together stay under this many characters: past it the oldest go. */
const DRAFTS_CHARS = 200_000
/** Direct messages listed before "Show more". */
const DMS_SHOWN = 15
/**
 * Files go to the worker in pieces of this many bytes (a multiple of 3, so base64 parts join).
 * Orca caps a panel request at 66,560 bytes ("message too large"): 45 KiB is 61,440 in base64.
 */
const CHUNK_BYTES = 45 * 1024
/** Text a request can still carry inside Orca's 66,560-byte cap, with room for the rest. */
const TEXT_MAX_BYTES = 60_000

/** Too long for one request to the worker: say so instead of Orca's "message too large". */
function tooLong(text, max = TEXT_MAX_BYTES) {
  if (new TextEncoder().encode(text).length <= max) return false
  S.error = 'This message is too long to send from here: split it, or send it from Slack.'
  render()
  return true
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const UPLOAD_MAX = 20 * 1024 * 1024
/** An open conversation or thread asks Slack for its newest messages this often. */
const POLL_MS = 6000

// ---------- icons (lucide paths, drawn inline: the frame has no network) ----------

const ICONS = {
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  refresh:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  hash: '<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3 8 21"/><path d="M16 3l-2 18"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  reply: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  compose:
    '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01"/><path d="M15 9h.01"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  mute: '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/>',
  bell: '<path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  forward: '<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
  quote:
    '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
  bold: '<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>',
  italic: '<line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/>',
  strike: '<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" x2="20" y1="12" y2="12"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
  checks: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  thread: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8 12h8"/><path d="M8 8h5"/>'
}

/** Each icon is parsed once; a copy of it is drawn (a render draws many). */
const iconMade = new Map()
function icon(name, cls) {
  const key = `${name} ${cls || ''}`
  let made = iconMade.get(key)
  if (!made) {
    const span = document.createElement('span')
    span.innerHTML = `<svg viewBox="0 0 24 24"${cls ? ` class="${cls}"` : ''}>${ICONS[name]}</svg>`
    made = span.firstChild
    iconMade.set(key, made)
  }
  return made.cloneNode(true)
}

// ---------- tiny DOM helper ----------

/**
 * h('div', { class, key, keep, onclick, ...attrs }, ...children). `key` lets render() keep focus;
 * `keep` (with a key) keeps the very same element across renders on the same screen, so a text
 * field keeps its caret, undo history and an IME composition while the page redraws.
 */
function h(tag, props, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'key') el.dataset.k = v
    else if (k === 'keep') el.dataset.keep = ''
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value') el.value = v
    else if (k === 'disabled') el.disabled = true
    else if (k === 'checked') el.checked = true
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

// ---------- state ----------

/** The screen kept from last time: a chat, a thread (with where Back goes), the Threads list or the home. */
function loadNav() {
  const nav = kept(NAV_KEY)
  if (!nav || typeof nav.team !== 'string') return { screen: 'home', team: null }
  const { team, channel, thread, from } = nav
  if (nav.screen === 'thread' && typeof channel === 'string' && typeof thread === 'string') {
    return { screen: 'thread', team, channel, thread, ...(from === 'home' || from === 'threads' ? { from } : {}) }
  }
  // The members list opens again on its conversation; a search on the home.
  if ((nav.screen === 'conv' || nav.screen === 'members') && typeof channel === 'string') return { screen: 'conv', team, channel }
  if (nav.screen === 'threads') return { screen: 'threads', team }
  return { screen: 'home', team }
}

/** Drafts kept from last time: key -> { text, tokens, broadcast }, oldest first. */
function loadDrafts() {
  const out = new Map()
  const list = kept(DRAFTS_KEY)
  if (!Array.isArray(list)) return out
  for (const item of list) {
    const [key, d] = Array.isArray(item) ? item : []
    if (typeof key !== 'string' || typeof d?.text !== 'string') continue
    out.set(key, { text: d.text, tokens: Array.isArray(d.tokens) ? d.tokens : [], broadcast: d.broadcast === true })
  }
  return out
}

const hasText = (text) => Boolean(text?.replace(/[\u200b\s]/g, ''))

/** What is typed goes to the kept state: `key`, the draft just typed in, becomes the newest. Empty
 *  drafts are not kept; past DRAFTS_KEPT or DRAFTS_CHARS the oldest go. A draft longer than TEXT_KEPT
 *  is not kept at all (cut, it could be sent cut or break a mention). Files are never kept. */
function keepDrafts(key) {
  const d = key && S.drafts.get(key)
  if (d) {
    S.drafts.delete(key)
    S.drafts.set(key, d)
  }
  const list = [...S.drafts]
    .filter(([, x]) => hasText(x.text) && x.text.length <= TEXT_KEPT)
    .slice(-DRAFTS_KEPT)
    .map(([k, x]) => [k, { text: x.text, tokens: x.tokens, broadcast: x.broadcast }])
  // Each entry's length once (+1 for its comma), not the whole list again per entry dropped.
  const sizes = list.map((x) => JSON.stringify(x).length + 1)
  let chars = sizes.reduce((a, b) => a + b, 1)
  while (list.length && chars > DRAFTS_CHARS) {
    list.shift()
    chars -= sizes.shift()
  }
  keepPart(DRAFTS_KEY, list.length ? list : undefined)
}

/** Parts changed before the stored ones were merged in, with their value: kept only after the merge
 *  (mergeLate()), or they would write over the stored ones (saved drafts lost). */
const held = new Map()
/** The stored parts are in this panel's state: true after a start that read them, or after mergeLate(). */
let merged = false
function keepPart(part, value) {
  if (merged) keep(part, value)
  else held.set(part, value)
}

const S = {
  /** null until ws.list answers. */
  workspaces: null,
  /** Filled from the kept state at the start (start()). */
  nav: { screen: 'home', team: null },
  /** teamId -> TeamData, and people found later by history pages. */
  teams: new Map(),
  extra: new Map(),
  /** The open conversation: { key, messages, hasMore } and the open thread: { key, messages }. */
  conv: null,
  thread: null,
  /** What is typed per composer: key -> { text, tokens, broadcast }. */
  drafts: new Map(),
  /** The message being edited: { ts, text, tokens }. */
  editing: null,
  confirmDelete: null,
  /** The @/# picker of the focused composer: { field, items, index, start }. */
  pick: null,
  query: '',
  /** What is pasted in Connect, kept when a connect fails. */
  token: '',
  /** Connect: the manifest box is open; 'copied' or 'select' after the copy button. */
  manifestOpen: false,
  copied: null,
  /** The URL field of "Link": { field, start, end, url }. */
  linkFor: null,
  /** Workspace logos: teamId -> data: URL (only when the token has team:read). */
  teamIcons: {},
  /** "Show N more" under Direct messages is open. */
  allDms: false,
  /** The Forward window: { m, channel, query, target, comment, sending }; then { channel, title } for the note. */
  forward: null,
  forwarded: null,
  /** Real forwarding: the login under way { teamId, browser, state: 'opening' | 'waiting' }; the
   *  "it is on" note { teamId, text }; the Other ways window { teamId, token, cookie, sending }. */
  login: null,
  loginNote: null,
  /** A short note that is not an error (showHint). */
  hint: null,
  paste: null,
  /** Workspaces whose Forward window already offered the login once (plugin storage). */
  offered: [],
  /** Playback speed for audio, kept in this browser. */
  speed: 1,
  /** vtt url -> full transcript text, or 'loading'. */
  transcripts: new Map(),
  /** Preview image url -> data: URL, 'loading' or 'error'. */
  previewImgs: new Map(),
  menu: false,
  pending: 0,
  error: null,
  sending: false,
  /** Scroll asks for the next render: 'bottom' or 'older' (keep the distance from the bottom). */
  scroll: null,
  /** teamId -> the worker's last new-activity answer; teamId -> badge counts. */
  activity: new Map(),
  totals: {},
  /** Home sections folded away, as in Slack: { channels, dms }. */
  folded: {},
  /** The open profile card and reaction picker: the message ts they hang under. */
  profile: null,
  emojiFor: null,
  emojiQuery: '',
  /** The emoji picker of a message box: { field, at (the caret, as plain positions), query }. */
  emojiInto: null,
  /** Emoji used, { name: { n, at } }: they follow the pinned ones in the pickers when there is room. */
  emojiUsage: {},
  /** Files waiting to be sent, per composer: key -> [{ id, file }]. */
  attach: new Map(),
  /** Thumbnail url -> data: URL, 'loading' or 'error'. */
  thumbs: new Map(),
  /** Favourite conversations per workspace: teamId -> [channel ids], in the plugin's storage. */
  favorites: {},
  /** "To read" conversations per workspace: teamId -> [channel ids], in the plugin's storage. */
  toRead: {},
  /** Profile pictures: "teamId:userId" -> data: URL, from the worker's cache. */
  avatars: new Map(),
  /** The members screen: { key, ids, more, loaded }; the full-screen image: { full, thumb, name, url }. */
  members: null,
  memberQuery: '',
  lightbox: null,
  /** The search screen (Cmd+F): { teamId, query, asked, hits, total, page, pages, loading, error, from }. */
  search: null,
  /** The Threads screen: { teamId, items, loading, error }. */
  threadList: null,
  /** A message opened from search, marked for a few seconds: { ts, until }. */
  highlight: null
}

const FAV_KEY = 'favorites'
const TOREAD_KEY = 'toRead'
const EMOJI_KEY = 'emoji.usage'

// ---------- the emoji you use most ----------

async function loadEmojiUsage() {
  try {
    const saved = await orca.storage.get(EMOJI_KEY)
    if (saved && typeof saved === 'object' && saved.usage) S.emojiUsage = saved.usage
    return saved && typeof saved === 'object' ? saved : { usage: {}, seeded: [] }
  } catch {
    return { usage: {}, seeded: [] }
  }
}

/**
 * Usage writes go one after the other, each added to what is stored then (another panel too).
 * `seed`: these counts are a workspace's first reading, from its messages ('seeded') or from the
 * reactions you gave ('reacted'); the workspace is then marked, so it is read once.
 */
let emojiWrites = Promise.resolve()
function useEmoji(counts, seed = null) {
  if (!Object.keys(counts).length && !seed) return
  S.emojiUsage = addUsage(S.emojiUsage, counts)
  emojiWrites = emojiWrites
    .then(async () => {
      // A failed read is not "nothing stored": writing then would wipe every count.
      const stored = await orca.storage.get(EMOJI_KEY)
      const base = stored && typeof stored === 'object' ? stored : { usage: {}, seeded: [] }
      // Another panel read this workspace meanwhile: its counts are in already.
      if (seed && (base[seed.list] ?? []).includes(seed.team)) counts = {}
      const next = { ...base, usage: addUsage(base.usage, counts) }
      if (seed) next[seed.list] = [...new Set([...(base[seed.list] ?? []), seed.team])]
      S.emojiUsage = next.usage
      await orca.storage.set(EMOJI_KEY, next)
    })
    .catch(() => undefined)
}

/**
 * First run per workspace: your own recent messages (search "from:me", 3 pages) tell which emoji
 * you use. Slowly, one ask every few seconds: search shares Slack's limit with the activity poll.
 */
let seeding = false
async function seedEmojiUsage() {
  if (seeding) return
  seeding = true
  try {
    for (const w of S.workspaces ?? []) {
      // Read again per workspace: another panel may have done it meanwhile.
      const saved = await loadEmojiUsage()
      if ((saved.seeded ?? []).includes(w.teamId) || !w.userId) continue
      const counts = {}
      let answered = false
      for (let page = 1; page <= 3; page++) {
        await new Promise((r) => setTimeout(r, 4000))
        // Your own messages, by your id (as Slack's own search writes it).
        const answer = await request('search.run', { teamId: w.teamId, query: `from:<@${w.userId}>`, page }).catch(() => null)
        if (!answer) break
        answered = true
        for (const hit of answer.hits) for (const [k, c] of Object.entries(countEmoji(hit.text))) counts[k] = (counts[k] ?? 0) + c
        if (page >= answer.pages) break
      }
      // Slack said nothing (busy, offline): tried again next time, not marked done.
      if (answered) useEmoji(counts, { list: 'seeded', team: w.teamId })
    }
    // Then every reaction you gave (your newest 1,000 reacted items): what you react with most.
    for (const w of S.workspaces ?? []) {
      const saved = await loadEmojiUsage()
      if ((saved.reacted ?? []).includes(w.teamId) || !w.userId) continue
      await new Promise((r) => setTimeout(r, 2000))
      // Orca's longest wait for one request; slower (Slack very slow) is tried again next time.
      const answer = await request('emoji.reactions', { teamId: w.teamId }, { timeoutMs: 120_000 }).catch(() => null)
      // Cut by Slack's rate limit: nothing counted, all read again next time (no count twice).
      if (!answer || answer.truncated) continue
      // The Slack app has no reactions:read yet: asked again after Add workspace or the next start.
      if (!answer.scope) continue
      const counts = {}
      for (const [name, c] of Object.entries(answer.counts)) {
        const k = emojiKey(name)
        if (k) counts[k] = (counts[k] ?? 0) + c
      }
      useEmoji(counts, { list: 'reacted', team: w.teamId })
    }
  } finally {
    seeding = false
    render()
  }
}

/** The emoji grid of a picker: with no search, "Frequently used" first, then the rest. */
function emojiGrid(query, names, pick, extra = {}) {
  const favs = query ? [] : frequentEmoji(S.emojiUsage)
  const button = (n) => h('button', { class: 'emoji', 'aria-label': n, 'data-tip': `:${n}:`, ...extra, onclick: () => pick(n) }, emoji(n))
  if (!favs.length) return h('div', { class: 'emoji-grid' }, names.map(button), names.length ? null : h('span', { class: 'muted' }, 'No emoji.'))
  const rest = names.filter((n) => !favs.includes(n))
  return h(
    'div',
    { class: 'emoji-grid' },
    h('div', { class: 'emoji-section' }, 'Frequently used'),
    favs.map(button),
    h('div', { class: 'emoji-section' }, 'All'),
    rest.map(button)
  )
}

/** Favourites (FAV_KEY → S.favorites) or To read (TOREAD_KEY → S.toRead), as stored. */
async function loadList(key, field) {
  try {
    const saved = await orca.storage.get(key)
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) S[field] = saved
  } catch {}
  render()
}
const loadFavorites = () => loadList(FAV_KEY, 'favorites')
const loadToRead = () => loadList(TOREAD_KEY, 'toRead')

/** Muted channels of a workspace: the worker keeps them (it leaves them out of New and the badges). */
const mutedOf = (teamId) => new Set(S.activity.get(teamId)?.muted ?? [])

async function toggleMute(e, channel) {
  e.stopPropagation()
  const teamId = S.nav.team
  const a = S.activity.get(teamId)
  const muted = !mutedOf(teamId).has(channel)
  // Shown at once; the worker's answer (and its new New list) follows.
  if (a) S.activity.set(teamId, { ...a, muted: muted ? [...a.muted, channel] : a.muted.filter((id) => id !== channel) })
  render()
  try {
    const answer = await request('conv.mute', { teamId, channel, muted })
    const now = S.activity.get(teamId)
    if (now) S.activity.set(teamId, { ...now, muted: answer.muted })
  } catch (error) {
    const now = S.activity.get(teamId)
    if (now) S.activity.set(teamId, { ...now, muted: muted ? now.muted.filter((id) => id !== channel) : [...now.muted, channel] })
    S.error = `Not ${muted ? 'muted' : 'unmuted'}: ${error?.message ?? error}`
  }
  render()
}

const listOf = (field, teamId) => (Array.isArray(S[field][teamId]) ? S[field][teamId] : [])
const favoritesOf = (teamId) => listOf('favorites', teamId)
const toReadOf = (teamId) => listOf('toRead', teamId)

/** Favourite and To read writes go one after the other: two quick clicks never read the same stored value. */
let listWrites = Promise.resolve()

/** `on`: true adds, false removes; a function decides when the write's turn comes. */
function setInList(key, field, teamId, channel, on, label) {
  // An unexpected error never stops the writes after it.
  listWrites = listWrites.then(() => writeList(key, field, teamId, channel, typeof on === 'function' ? on() : on, label)).catch(() => undefined)
  return listWrites
}

async function writeList(key, field, teamId, channel, on, label) {
  const set = (all) => {
    const list = Array.isArray(all[teamId]) ? all[teamId] : []
    const rest = list.filter((id) => id !== channel)
    return { ...all, [teamId]: on ? [...rest, channel] : rest }
  }
  S[field] = set(S[field])
  render()
  try {
    // Another panel may have changed them meanwhile: apply this one change to what is stored now.
    const stored = await orca.storage.get(key)
    S[field] = set(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {})
    render()
    await orca.storage.set(key, S[field])
  } catch (error) {
    S.error = `${label} not saved: ${error?.message ?? error}`
    render()
  }
}

function toggleFavorite(e, channel) {
  e.stopPropagation()
  const teamId = S.nav.team
  return setInList(FAV_KEY, 'favorites', teamId, channel, () => !favoritesOf(teamId).includes(channel), 'Favourites')
}

/**
 * "To read": the conversation goes on top of the list and its newest message is unread again, also
 * in Slack. From inside it, the panel goes back to the list, so it is not read again at once.
 */
async function markToRead(channel) {
  const teamId = S.nav.team
  if (S.conv?.key === `${teamId}:${channel}`) S.conv.held = true
  if (S.nav.screen === 'conv' && S.nav.channel === channel) go({ screen: 'home', team: teamId })
  void setInList(TOREAD_KEY, 'toRead', teamId, channel, true, 'To read')
  try {
    const answer = await request('conv.unread', { teamId, channel })
    if (answer?.unread === false) showHint('Kept in To read; left as is in Slack.')
  } catch (error) {
    S.error = `Not marked unread in Slack: ${error?.message ?? error}`
    render()
  }
}

/** A short note that is not an error: it goes by itself after a few seconds. */
function showHint(text) {
  const hint = { text }
  S.hint = hint
  render()
  setTimeout(() => S.hint === hint && ((S.hint = null), render()), 6000)
}

function unmarkToRead(e, channel) {
  e.stopPropagation()
  return setInList(TOREAD_KEY, 'toRead', S.nav.team, channel, false, 'To read')
}

/** Opened again: it leaves To read by itself. True when it was in the list (and is now taken out). */
function clearToRead(teamId, channel) {
  if (!toReadOf(teamId).includes(channel)) return false
  void setInList(TOREAD_KEY, 'toRead', teamId, channel, false, 'To read')
  return true
}

async function readAll(part) {
  const teamId = S.nav.team
  const a = S.activity.get(teamId)
  if (a) S.activity.set(teamId, { ...a, [part]: [] })
  render()
  await run(() => request('activity.readAll', { teamId, part }))
}

const SPEEDS = [1, 1.2, 1.5, 2]

function loadSpeed() {
  const v = Number(kept(SPEED_KEY))
  return SPEEDS.includes(v) ? v : 1
}

function loadFolded() {
  const v = kept(FOLD_KEY)
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

/** Muted channels start folded, as Slack keeps them out of the way. */
const isFolded = (section) => (section === 'muted' ? S.folded.muted !== false : Boolean(S.folded[section]))

function fold(section) {
  S.folded = { ...S.folded, [section]: !isFolded(section) }
  keepPart(FOLD_KEY, S.folded)
  render()
}

const busy = () => S.pending > 0
const team = () => S.teams.get(S.nav.team) ?? null
const ws = () => S.workspaces?.find((w) => w.teamId === S.nav.team) ?? null
const ctx = () => indexTeam(team(), S.extra.get(S.nav.team) ?? [])
const convOf = (id) => team()?.convs.find((c) => c.id === id) ?? null

/** The chat a person can see right now, so the worker skips its desktop notifications. */
let lastFocus = ''
function sendFocus() {
  const visible = document.visibilityState === 'visible'
  const channel = visible && (S.nav.screen === 'conv' || S.nav.screen === 'thread') ? S.nav.channel ?? null : null
  const key = `${S.nav.team}:${channel}`
  if (key === lastFocus || !S.nav.team) return
  lastFocus = key
  void request('conv.focus', { teamId: S.nav.team, channel }).catch(() => undefined)
}

function go(nav) {
  if (nav.team !== S.nav.team || nav.channel !== S.nav.channel || nav.screen !== S.nav.screen || nav.thread !== S.nav.thread) {
    if (nav.team !== S.nav.team || nav.channel !== S.nav.channel) {
      askedImgs.clear()
      reaskedImgs.clear()
      avatarsReasked.clear()
    }
    // The controls leave the screen: so does the sound, also a clip still downloading.
    wantedAudio = null
    audioEl.pause()
  }
  // A scroll to a found message belongs to the screen it was asked on.
  if (S.scroll?.to && (nav.channel !== S.nav.channel || nav.screen !== S.nav.screen)) S.scroll = null
  S.nav = nav
  queueMicrotask(sendFocus)
  S.menu = false
  S.pick = null
  S.editing = null
  S.confirmDelete = null
  S.profile = null
  S.emojiFor = null
  S.linkFor = null
  S.emojiInto = null
  // render() keeps the new screen (keepPlace).
  render()
}

// ---------- worker calls ----------

let lastCode
let pollPausedUntil = 0
async function run(work, quiet = false) {
  S.pending += 1
  if (!quiet) S.error = null
  lastCode = undefined
  // A quiet call (a poll) draws nothing itself: its caller draws when the answer changed.
  if (!quiet) render()
  const drawn = renders
  const error = S.error
  try {
    return await work()
  } catch (e) {
    lastCode = e && e.code
    // Slack asked to slow down: the poll waits instead of asking again every 6 s.
    if (lastCode === 'rate_limited') pollPausedUntil = Date.now() + 30_000
    if (!quiet || lastCode === 'not_permitted') S.error = (e && e.message) || String(e)
    return undefined
  } finally {
    S.pending -= 1
    // Drawn meanwhile (with the spinner on), or an error to show: draw again.
    if (!quiet || renders !== drawn || S.error !== error) render()
  }
}

// Orca takes JSON only: a field left undefined would refuse the whole request ("Invalid input").
const request = (name, input, options) => orca.plugin.request(name, input === undefined ? undefined : JSON.parse(JSON.stringify(input)), options)

function addUsers(teamId, users) {
  if (!users?.length) return false
  const had = S.extra.get(teamId) ?? []
  const ids = new Set(had.map((u) => u.id))
  const added = users.filter((u) => !ids.has(u.id))
  // The same people again: the list stays the same array, so ctxOf keeps its lookups.
  if (added.length) S.extra.set(teamId, [...had, ...added])
  // New people: their names replace ids on screen, so the caller draws again.
  return added.length > 0
}

async function loadTeam(fresh = false, quiet = false) {
  const teamId = S.nav.team
  if (!teamId) return
  const answer = await run(() => request('team.load', { teamId, fresh }, { timeoutMs: 90_000 }), quiet)
  if (answer) {
    forgetChangedAvatars(teamId, S.teams.get(teamId), answer)
    S.teams.set(teamId, answer)
  }
  render()
}

// ---------- new activity (the worker searches every workspace each 20 s) ----------

async function loadActivity(teamId) {
  if (!teamId) return
  const answer = await request('activity.get', { teamId }).catch(() => null)
  if (!answer) return
  if (answer.activity) S.activity.set(teamId, answer.activity)
  S.totals = answer.totals
  render()
}

/** Unread count and mention per conversation of the open workspace, for bold rows and badges. */
/** What is under New: a channel muted a moment ago leaves at once, before the worker's next list. */
function newConvs() {
  const muted = mutedOf(S.nav.team)
  return (S.activity.get(S.nav.team)?.convs ?? []).filter((x) => x.mention || !muted.has(x.channel))
}

function unreadByChannel() {
  const out = new Map()
  for (const item of newConvs()) out.set(item.channel, item)
  return out
}

/** Other workspaces with something for you: the dot on the workspace button. */
function othersUnread() {
  return Object.entries(S.totals).some(([teamId, t]) => teamId !== S.nav.team && t.unread > 0)
}

/** Read in the plugin and in Slack, once per newer message, only while someone can see it. */
function markConvRead(conv) {
  // Just marked To read: not read again until it is opened again.
  if (conv.held) return
  if (document.visibilityState !== 'visible') return
  // Seen here: out of To read, also when it has no message yet. Marked in another panel while
  // open here: Slack has it unread again, so the read goes again even for the same message.
  if (clearToRead(...conv.key.split(':'))) conv.marked = null
  // A "sending" stand-in has a made-up ts: never a read mark.
  const last = [...conv.messages].reverse().find((m) => !m.pending)
  if (!last) return
  if (conv.marked && cmpTs(last.ts, conv.marked) <= 0) return
  conv.marked = last.ts
  const [teamId, channel] = conv.key.split(':')
  const a = S.activity.get(teamId)
  if (a) S.activity.set(teamId, { ...a, convs: a.convs.filter((x) => x.channel !== channel) })
  void request('conv.read', { teamId, channel, ts: last.ts }).catch(() => undefined)
}

function markThreadRead(thread) {
  const last = [...thread.messages].reverse().find((m) => !m.pending)
  if (!last || document.visibilityState !== 'visible') return
  if (thread.marked && cmpTs(last.ts, thread.marked) <= 0) return
  thread.marked = last.ts
  const [teamId, channel, threadTs] = thread.key.split(':')
  const a = S.activity.get(teamId)
  if (a) S.activity.set(teamId, { ...a, threads: a.threads.filter((x) => !(x.channel === channel && x.threadTs === threadTs)) })
  void request('thread.read', { teamId, channel, threadTs, ts: last.ts }).catch(() => undefined)
}

/** `from`: the list the click came from ('home' or 'threads'); the thread's back button goes there. */
async function openActivity(item, from) {
  if (!item.threadTs) return openConv(item.channel)
  // Only the thread is shown: its channel is not loaded, so it is not marked read. It loads if
  // you go to it from the thread.
  const key = convKey(item.channel)
  if (S.conv?.key !== key) S.conv = { key, channel: item.channel, messages: [], hasMore: false, loaded: false }
  // From the Threads list the row has the thread's first message: it shows at once.
  await openThread(item.threadTs, from, item.root)
}

/** The DM with a person: the one in the list, or Slack opens a new one. */
async function openDm(userId) {
  const t = team()
  const known = t?.convs.find((c) => c.kind === 'dm' && c.userId === userId)
  if (known) return openConv(known.id)
  const teamId = S.nav.team
  const answer = await run(() => request('conv.open', { teamId, userId }))
  if (!answer) return
  const now = S.teams.get(teamId)
  if (now && !now.convs.some((c) => c.id === answer.conv.id)) S.teams.set(teamId, { ...now, convs: [...now.convs, answer.conv] })
  S.query = ''
  await openConv(answer.conv.id)
}

async function loadIcons() {
  const answer = await request('ws.icons', undefined, { timeoutMs: 60_000 }).catch(() => null)
  if (!answer) return
  S.teamIcons = answer.icons
  S.iconsLoaded = true
  render()
}

/** The workspace's logo when Slack gives one, else its letters. */
function wsLogo(w, small = true) {
  const data = S.teamIcons[w.teamId]
  return data ? h('img', { class: `avatar${small ? ' small' : ''} ws-logo`, src: data, alt: '', 'aria-hidden': 'true' }) : avatar(w.teamId, w.name, small)
}

async function loadWorkspaces() {
  const answer = await run(() => request('ws.list'))
  if (!answer) return
  setWorkspaces(answer.workspaces, true)
  void loadIcons()
}

/** `startup`: reopen the screen saved in the nav (reopen()). Later calls (another panel added or removed
 *  a workspace) leave the open screen alone unless its workspace is gone. */
function setWorkspaces(list, startup = false) {
  S.workspaces = list
  if (!list.length) {
    S.conv = null
    S.thread = null
    S.nav = { screen: 'add', team: null }
  } else if (!list.some((w) => w.teamId === S.nav.team)) {
    S.conv = null
    S.thread = null
    S.nav = { screen: 'home', team: list[0].teamId }
  }
  // Drafts of a workspace that was removed go too.
  const teams = new Set(list.map((w) => w.teamId))
  let dropped = false
  for (const key of [...S.drafts.keys()]) if (!teams.has(key.split(':')[0])) dropped = S.drafts.delete(key)
  if (dropped) keepDrafts()
  render()
  if (S.nav.team && !S.teams.has(S.nav.team)) void loadTeam()
  if (S.nav.team && !S.activity.has(S.nav.team)) void loadActivity(S.nav.team)
  if (startup) void reopen()
}

/** Slack's answer for a chat or thread that is gone, or that you left. */
const isGone = (e) =>
  e?.code === 'invalid_params' || e?.code === 'not_found' || /channel_not_found|thread_not_found|not_in_channel|is_archived|message_not_found/.test(String(e?.message))

/** The edit kept from last time, given back once its chat is open again (see reopen). */
let pendingEdit = null
/** False until the kept state is in: no draw before that writes over it. */
let booted = false

/**
 * The start: the chat, thread or Threads list open when the panel closed, opened again, with an edit
 * that was in progress. A chat or thread that is gone falls back to the home, with no error.
 */
async function reopen() {
  const nav = S.nav
  const edit = pendingEdit
  try {
    if (nav.screen === 'threads') return void (await openThreads())
    if (nav.screen !== 'conv' && nav.screen !== 'thread') return
    if (nav.screen === 'thread') {
      // A thread needs its conversation under it: Back goes there when it came from neither list.
      S.conv = { key: convKey(nav.channel), channel: nav.channel, messages: [], hasMore: false, loaded: false }
      await openThread(nav.thread, nav.from)
    } else await openConv(nav.channel)
    const open = nav.screen === 'thread' ? S.thread : S.conv
    // Moved on meanwhile: what is on screen now is theirs.
    if (S.nav.channel !== nav.channel || S.nav.screen !== nav.screen || S.nav.thread !== nav.thread) return
    if (open?.failed && isGone(open.failed)) {
      S.conv = null
      S.thread = null
      S.error = null
      return go({ screen: 'home', team: nav.team })
    }
    if (edit && S.conv?.key === edit.key && (edit.thread ?? null) === (nav.thread ?? null) && open.messages.some((m) => m.ts === edit.ts && !m.pending)) {
      // Kept, not typed here: a notification may still take the panel away from it (writing()).
      S.editing = { ts: edit.ts, text: edit.text, kept: true }
      render()
    }
  } finally {
    pendingEdit = null
    render()
  }
}

async function connect(token) {
  const answer = await run(() => request('ws.connect', { token }))
  if (!answer) return
  S.token = ''
  S.workspaces = answer.workspaces
  // Maybe another person on the same workspace: no thread copy of the first one is shown.
  for (const key of threadCache.keys()) if (key.startsWith(`${answer.workspace.teamId}:`)) dropCachedThread(key)
  void loadIcons()
  S.teams.delete(answer.workspace.teamId)
  switchTeam(answer.workspace.teamId)
}

async function disconnect(teamId) {
  const answer = await run(() => request('ws.disconnect', { teamId }))
  if (!answer) return
  S.teams.delete(teamId)
  setWorkspaces(answer.workspaces)
}

function switchTeam(teamId) {
  S.conv = null
  S.thread = null
  S.query = ''
  go({ screen: 'home', team: teamId })
  if (!S.teams.has(teamId)) void loadTeam()
  void loadActivity(teamId)
}

// ---------- conversations ----------

const convKey = (channel) => `${S.nav.team}:${channel}`

async function openConv(channel) {
  const key = convKey(channel)
  const fresh = S.conv?.key !== key
  if (fresh) S.conv = { key, channel, messages: [], hasMore: false, loaded: false }
  // Opening it again reads it again (an earlier mark may not have reached Slack), and the
  // "New messages" line is drawn again from where you had read.
  else {
    S.conv.held = false
    S.conv.marked = null
    S.conv.fetched = false
    S.conv.newFrom = null
    S.conv.newAbove = false
    S.conv.lastRead = null
  }
  S.thread = null
  S.scroll = 'bottom'
  go({ screen: 'conv', team: S.nav.team, channel })
  if (fresh || !S.conv.loaded) void showCached(S.conv)
  await refreshConv()
}

/** Last time's copy of a chat, shown while Slack answers; never marked read from it. */
async function showCached(conv) {
  const [teamId, channel] = conv.key.split(':')
  const page = await request('history.load', { teamId, channel, cached: true }).catch(() => null)
  if (!page || S.conv !== conv || conv.loaded) return
  conv.messages = page.messages
  conv.hasMore = page.hasMore
  conv.loaded = true
  conv.cached = true
  S.scroll = 'bottom'
  render()
}

/** The newest page; also the poll. Quiet: a failed poll does not cover the screen with errors. */
/**
 * One refresh at a time: a call while one runs asks for one more run after it, so two answers
 * never land out of order (a send, its `conv.touched` and a poll can all ask at once).
 */
function single(work) {
  let running = null
  /** null: no run asked meanwhile; else whether every caller asked to be quiet, and only polled. */
  let again = null
  return (quiet = false, poll = false) => {
    if (running) {
      again = again === null ? { quiet, poll } : { quiet: again.quiet && quiet, poll: again.poll && poll }
      return running
    }
    running = (async () => {
      try {
        let next = { quiet, poll }
        do {
          again = null
          await work(next.quiet, next.poll)
          next = again
        } while (next !== null)
      } finally {
        running = null
      }
    })()
    return running
  }
}

/** A fingerprint of a list of messages, all of what is drawn (texts, edits, reactions, files, link
 *  previews, cards): a poll that brings the same list draws nothing. */
function pageSig(messages) {
  const t = JSON.stringify(messages)
  let h = 0x811c9dc5
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193)
  return `${t.length}:${h >>> 0}`
}

const refreshConv = single(async (quiet = false) => {
  const conv = S.conv
  if (!conv) return
  const [teamId, channel] = conv.key.split(':')
  // The first answer after opening also says where you had read up to.
  const first = !conv.fetched
  const answer = await run(() => request('history.load', { teamId, channel, ...(first ? { readMark: true } : {}) }).catch((e) => Promise.reject((conv.failed = e))), quiet)
  if (!answer || S.conv !== conv) return
  conv.failed = null
  const people = addUsers(teamId, answer.users)
  if (first) {
    conv.fetched = true
    conv.lastRead = answer.lastRead ?? null
    conv.newFrom = firstUnread(answer.messages, answer.lastRead ?? null, ctx().selfId)
    // The mark is older than this whole page: more new messages wait above it.
    const oldest = answer.messages[0]
    conv.newAbove = Boolean(conv.newFrom && answer.hasMore && oldest && cmpTs(oldest.ts, answer.lastRead) > 0)
  }
  const merged = conv.loaded ? mergeLatest(conv.messages, answer.messages, answer.hasMore) : { messages: answer.messages, reset: true }
  conv.messages = withLocal(conv.key, merged.messages)
  if (merged.reset) {
    conv.hasMore = answer.hasMore
    // The list was replaced: a scroll position into the old one means nothing.
    if (conv.loaded) S.scroll = 'bottom'
  }
  // The same page as last time (most polls): nothing to draw again.
  const sig = `${pageSig(conv.messages)}:${conv.hasMore}`
  const same = !first && !people && conv.loaded && !conv.cached && !merged.reset && sig === conv.sig
  conv.sig = sig
  conv.cached = false
  conv.loaded = true
  if (!same) render()
  markConvRead(conv)
})

async function loadOlder() {
  const conv = S.conv
  if (!conv?.messages.length) return
  const [teamId, channel] = conv.key.split(':')
  const answer = await run(() => request('history.load', { teamId, channel, before: conv.messages[0].ts }))
  if (!answer || S.conv !== conv) return
  addUsers(teamId, answer.users)
  conv.messages = prependOlder(conv.messages, answer.messages)
  conv.hasMore = answer.hasMore
  // Older messages may hold the real first unread one: place the line again.
  if (conv.lastRead) {
    conv.newFrom = firstUnread(conv.messages, conv.lastRead, ctx().selfId)
    const oldest = conv.messages[0]
    conv.newAbove = Boolean(conv.newFrom && conv.hasMore && oldest && cmpTs(oldest.ts, conv.lastRead) > 0)
  }
  S.scroll = 'older'
  render()
}

/** "replied to a thread": opens the thread, this reply marked in it. */
async function openBroadcast(m) {
  await openThread(m.threadTs)
  if (S.thread?.ts !== m.threadTs || !S.thread.loaded) return
  if (!S.thread.messages.some((x) => x.ts === m.ts)) {
    S.error = 'That message is not loaded here: open it in Slack.'
    return render()
  }
  S.highlight = { ts: m.ts, until: Date.now() + 3000 }
  S.scroll = { to: m.ts }
  render()
  setTimeout(() => S.highlight?.ts === m.ts && Date.now() >= S.highlight.until && ((S.highlight = null), render()), 3100)
}

/**
 * Threads read lately (key -> { messages, hasMore, size }), newest last: one opened again shows at
 * once, marked `cached` (never read from), while Slack answers. At most 30, about 5 MB.
 */
const threadCache = new Map()
const THREADS_CACHED = 30
const THREAD_CACHE_BYTES = 5_000_000
let threadCacheSize = 0
function cacheThread(key, messages, hasMore) {
  const size = JSON.stringify(messages).length
  // One thread bigger than the whole cache is not kept.
  dropCachedThread(key)
  if (size > THREAD_CACHE_BYTES) return
  threadCache.set(key, { messages, hasMore, size })
  threadCacheSize += size
  for (const [old, entry] of threadCache) {
    if (threadCache.size <= THREADS_CACHED && threadCacheSize <= THREAD_CACHE_BYTES) break
    threadCache.delete(old)
    threadCacheSize -= entry.size
  }
}
function dropCachedThread(key) {
  const had = threadCache.get(key)
  if (!had) return
  threadCache.delete(key)
  threadCacheSize -= had.size
}

/** `root`: the thread's first message when the caller has it (the chat, the Threads list): shown at once. */
async function openThread(ts, from, root) {
  const conv = S.conv
  if (!conv) return
  const key = `${conv.key}:${ts}`
  const first = root ?? conv.messages.find((m) => m.ts === ts && !m.pending)
  const kept = threadCache.get(key)
  S.thread = kept
    ? { key, ts, messages: withLocal(key, kept.messages), hasMore: kept.hasMore, loaded: true, cached: true }
    : { key, ts, messages: first ? [first] : [], loaded: false }
  S.scroll = 'bottom'
  go({ screen: 'thread', team: S.nav.team, channel: conv.channel, thread: ts, ...(from ? { from } : {}) })
  if (!kept) void showCachedThread(S.thread)
  await refreshThread()
}

/** The worker's copy of the thread (in its memory), shown while Slack answers; never read from. */
async function showCachedThread(thread) {
  const [teamId, channel, ts] = thread.key.split(':')
  const page = await request('thread.load', { teamId, channel, ts, cached: true }).catch(() => null)
  if (!page || S.thread !== thread || thread.loaded) return
  thread.messages = withLocal(thread.key, page.messages)
  thread.hasMore = page.hasMore
  thread.loaded = true
  thread.cached = true
  S.scroll = 'bottom'
  render()
}

/** `poll`: the 6 s poll, which asks the worker only for new replies (it reads the whole thread each minute). */
const refreshThread = single(async (quiet = false, poll = false) => {
  const thread = S.thread
  if (!thread) return
  const [teamId, channel, ts] = thread.key.split(':')
  const answer = await run(() => request('thread.load', { teamId, channel, ts, ...(poll ? { poll: true } : {}) }).catch((e) => Promise.reject((thread.failed = e))), quiet)
  if (!answer || S.thread !== thread) return
  thread.failed = null
  const people = addUsers(teamId, answer.users)
  thread.messages = withLocal(thread.key, answer.messages)
  thread.hasMore = answer.hasMore
  // The same thread as last time (most polls): nothing to draw again.
  const sig = `${pageSig(thread.messages)}:${thread.hasMore}`
  const same = !people && thread.loaded && !thread.cached && sig === thread.sig
  if (!same) cacheThread(thread.key, answer.messages, answer.hasMore)
  thread.sig = sig
  thread.cached = false
  thread.loaded = true
  if (!same) render()
  markThreadRead(thread)
})

/** Back from a thread: to the list it was opened from (home, Threads), else to its conversation.
 *  `fresh`: the Threads list is asked from Slack again (a thread was deleted). */
function backToConv(fresh = false) {
  const from = S.nav.from
  S.thread = null
  if (from === 'threads') return void openThreads(fresh)
  if (from === 'home') return go({ screen: 'home', team: S.nav.team })
  S.scroll = 'bottom'
  go({ screen: 'conv', team: S.nav.team, channel: S.nav.channel })
  if (S.conv && !S.conv.loaded) void showCached(S.conv)
  void refreshConv(true)
}

// ---------- writing ----------

const draftKey = () => (S.nav.screen === 'thread' ? `${S.thread?.key}` : `${S.conv?.key}`)

function draft(key) {
  let d = S.drafts.get(key)
  if (!d) S.drafts.set(key, (d = { text: '', tokens: [], broadcast: false }))
  return d
}

const attached = (key) => S.attach.get(key) ?? []

function addFiles(key, list) {
  const files = [...list]
  const big = files.find((f) => f.size > UPLOAD_MAX)
  if (big) {
    S.error = `${big.name} is over 20 MB: send it from Slack.`
    return render()
  }
  const empty = files.find((f) => f.size === 0)
  if (empty) {
    S.error = `${empty.name || 'The file'} is empty.`
    return render()
  }
  const now = attached(key)
  const next = [...now, ...files.map((file) => ({ id: crypto.randomUUID(), file, url: previewUrl(file) }))]
  // Past 10 files the newest are left out: their previews are let go at once.
  for (const x of next.slice(10)) if (x.url) URL.revokeObjectURL(x.url)
  S.attach.set(key, next.slice(0, 10))
  render()
}

/** Pictures and videos the panel can draw get a preview in the box, as in Slack. */
const PREVIEWABLE = /^(image\/(png|jpeg|gif|webp|bmp|svg\+xml|avif)|video\/(mp4|webm|quicktime))$/
function previewUrl(file) {
  return PREVIEWABLE.test(file.type) ? URL.createObjectURL(file) : null
}

/** The files leave the box (sent, or removed): their previews are let go. */
function clearAttached(key) {
  for (const x of attached(key)) letGo(x)
  S.attach.delete(key)
}

/** A preview let go; its big view closes with it (a let-go picture would show broken). */
function letGo(x) {
  if (!x?.url) return
  if (S.lightbox?.local === x.url) S.lightbox = null
  URL.revokeObjectURL(x.url)
}

function dropFile(key, id) {
  letGo(attached(key).find((x) => x.id === id))
  S.attach.set(key, attached(key).filter((x) => x.id !== id))
  render()
}

function base64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Each file goes to the worker in pieces (a request is capped), then one call sends them all. */
async function uploadAll(teamId, channel, threadTs, text, list, broadcast = false) {
  const files = []
  for (const { file } of list) {
    // A new id on every attempt: a retry after a timeout never mixes with the pieces of the first.
    const id = crypto.randomUUID()
    const bytes = new Uint8Array(await file.arrayBuffer())
    for (let i = 0, n = 0; i < bytes.length; i += CHUNK_BYTES, n++) {
      const data = base64(bytes.subarray(i, i + CHUNK_BYTES))
      // Orca allows 600 requests per 10 s: a big file can meet that, so wait and send the piece again.
      for (let tries = 0; ; tries++) {
        try {
          await request('upload.chunk', { uploadId: id, index: n, data })
          break
        } catch (e) {
          if (e?.code !== 'rate_limited' || tries >= 5) throw e
          await pause(e.retryAfterMs ?? 2000)
        }
      }
    }
    files.push({ uploadId: id, name: file.name || 'file', size: bytes.length })
  }
  return request('upload.send', { teamId, channel, ...(threadTs ? { threadTs } : {}), ...(text ? { text } : {}), ...(threadTs && broadcast ? { broadcast: true } : {}), files }, { timeoutMs: 120_000 })
}

/**
 * Messages sent from here, shown at once and kept until Slack's history has them: Slack can take
 * a moment (files longer), and a refresh in between must not make them vanish. key -> entries.
 */
const sentLocal = new Map()
const LOCAL_MS = 20_000

function keepLocal(key, message, startedAt) {
  sentLocal.set(key, [...(sentLocal.get(key) ?? []), { message, startedAt, at: Date.now() }])
}

/** An edited or deleted message: its local copy must not come back. */
function forgetLocal(ts) {
  for (const [key, list] of sentLocal) {
    const rest = list.filter((p) => p.message.ts !== ts)
    if (rest.length) sentLocal.set(key, rest)
    else sentLocal.delete(key)
  }
}

/** Adds the local messages Slack does not list yet; drops those it lists, or that are too old. */
function withLocal(key, messages) {
  const self = ctx().selfId
  const live = (sentLocal.get(key) ?? []).filter((p) => {
    if (Date.now() - p.at > LOCAL_MS) return false
    if (!p.message.pending) return !messages.some((m) => m.ts === p.message.ts)
    // An upload: done once a message of yours with files, sent after it started, is listed.
    return !messages.some((m) => m.user === self && m.files.length && Number(m.ts.split('.')[0]) >= p.startedAt - 2)
  })
  if (live.length) sentLocal.set(key, live)
  else sentLocal.delete(key)
  const extra = live.map((p) => p.message).filter((m) => !messages.some((x) => x.ts === m.ts))
  return extra.length ? [...messages, ...extra].sort((a, b) => cmpTs(a.ts, b.ts)) : messages
}

async function send() {
  const key = draftKey()
  const d = draft(key)
  const files = attached(key)
  if ((!d.text.trim() && !files.length) || S.sending) return
  const [teamId, channel, threadTs] = key.split(':')
  // The box already holds Slack text (formats, links and mention tokens).
  const text = d.text.trim() ? d.text : ''
  // With files, the same request also carries up to 10 file names: leave room for them.
  if (tooLong(text, files.length ? 55_000 : TEXT_MAX_BYTES)) return
  const sent = d.text
  S.sending = true
  try {
    const answer = await run(() =>
      files.length
        ? uploadAll(teamId, channel, threadTs, text, files, !!threadTs && d.broadcast)
        : request('message.send', { teamId, channel, text, ...(threadTs ? { threadTs, broadcast: d.broadcast } : {}) })
    )
    if (!answer) return
    if (answer.warning) {
      // The files went; only the text for the channel did not: the files leave the box, the text stays.
      clearAttached(key)
      S.error = answer.warning
      return render()
    }
    useEmoji(countEmoji(text))
    // Shown at once: the message Slack answered with, or for files a "Sending…" stand-in.
    const startedAt = Math.floor(Date.now() / 1000)
    const shown = (threadTs ? S.thread : S.conv)?.messages.filter((m) => !m.pending) ?? []
    const newest = shown[shown.length - 1]?.ts ?? `${startedAt}.000000`
    const local = files.length
      ? {
          // Just after the newest real message, unique per upload: never a clock time.
          ts: `${newest.split('.')[0]}.${String(Math.min(999999, Number(newest.split('.')[1] ?? 0) + 1 + (sentLocal.get(key)?.length ?? 0))).padStart(6, '0')}`,
          user: ctx().selfId,
          botName: null,
          text: text,
          threadTs: threadTs ?? null,
          replyCount: 0,
          subtype: null,
          edited: false,
          pending: true,
          files: files.map((x) => ({ name: `${x.file.name || 'file'} (sending…)`, url: null, thumb: null, full: null, width: 0, height: 0 })),
          reactions: []
        }
      : answer.message
    if (local) {
      keepLocal(key, local, startedAt)
      const target = threadTs ? S.thread : S.conv
      if (target && (threadTs ? S.thread?.key : S.conv?.key) === key) target.messages = withLocal(key, target.messages)
    }
    if (files.length) clearAttached(key)
    // Cleared only now: a failed send keeps what was typed.
    if (d.text === sent) {
      d.text = ''
      d.tokens = []
      // As in Slack, "Also send to" applies to one reply.
      d.broadcast = false
      S.drafts.delete(key)
      keepDrafts()
      const field = document.querySelector(`[data-k="${CSS.escape('compose:' + key)}"]`)
      if (field) field.replaceChildren()
    }
    S.scroll = 'bottom'
    render()
    // Slack lists a new message after a moment (a file later): ask again a little after.
    const refresh = () => (threadTs ? refreshThread(true) : refreshConv(true))
    // Only while that chat is still the one on screen.
    const later = () => (S.nav.screen === 'conv' || S.nav.screen === 'thread') && draftKey() === key && refresh()
    setTimeout(later, 1500)
    setTimeout(later, 4000)
    if (files.length) setTimeout(later, 8000)
    await refresh()
  } finally {
    S.sending = false
    render()
  }
}

async function react(m, name) {
  const conv = S.conv
  if (!conv) return
  const on = !m.reactions.find((r) => r.name === name)?.mine
  const before = m.reactions
  m.reactions = toggleReaction(m.reactions, name, ctx().selfId)
  S.emojiFor = null
  render()
  const [teamId, channel] = conv.key.split(':')
  const answer = await run(() => request('reaction.set', { teamId, channel, ts: m.ts, name, on }))
  const key = emojiKey(name)
  if (answer && on && key) useEmoji({ [key]: 1 })
  if (!answer) {
    m.reactions = before
    render()
  }
}

/** At most this many thumbnails stay in memory; the oldest goes first. */
const THUMBS_KEPT = 60

function keepThumb(url, value) {
  S.thumbs.delete(url)
  S.thumbs.set(url, value)
  while (S.thumbs.size > THUMBS_KEPT) S.thumbs.delete(S.thumbs.keys().next().value)
}

/**
 * Pictures asked for on this screen: one dropped from the cache while still shown is not asked
 * again until the screen changes, so a chat with many pictures never asks in a loop.
 */
const askedImgs = new Set()

function loadThumb(url) {
  if (S.thumbs.has(url) || askedImgs.has(url)) return
  askedImgs.add(url)
  keepThumb(url, 'loading')
  const teamId = S.nav.team
  request('file.thumb', { teamId, url })
    .then((a) => keepThumb(url, a.dataUrl))
    .catch(() => keepThumb(url, 'error'))
    .finally(() => render())
}

// ---------- forward a message ----------

let forwardOpener = null

function openForward(m, opener) {
  forwardOpener = opener ?? null
  S.forward = { m, channel: S.conv?.channel ?? S.nav.channel, query: '', target: null, comment: '', sending: false }
  render()
  fieldEl('fwd-q')?.focus()
}

function closeForward() {
  S.forward = null
  render()
  // Focus back where it came from; the hover actions are gone, so the message box takes it then.
  if (forwardOpener?.isConnected) forwardOpener.focus()
  else fieldEl('compose:' + draftKey())?.focus()
  forwardOpener = null
}

/** Where it can go: conversations (most recent first) and people without a DM, matching the search. */
function forwardTargets(query) {
  const t = team()
  if (!t) return []
  const c = ctx()
  const { channels, dms } = sections(c, t.convs, query, S.activity.get(S.nav.team)?.recent ?? {})
  const convs = [...channels, ...dms].sort((a, b) => b.when - a.when).map((x) => ({ kind: 'conv', id: x.conv.id, title: x.conv.kind === 'channel' || x.conv.kind === 'private' ? '#' + x.title : x.title, conv: x.conv }))
  const ppl = people(c, t.convs, query).map((u) => ({ kind: 'user', id: u.id, title: u.label, user: u }))
  return [...convs, ...ppl].slice(0, 8)
}

async function sendForward() {
  const f = S.forward
  if (!f?.target || f.sending) return
  const comment = f.comment.trim() ? escapeSlack(f.comment.trim()) : ''
  if (comment && tooLong(comment)) return
  f.sending = true
  render()
  const teamId = S.nav.team
  const answer = await run(() =>
    request('message.forward', { teamId, channel: f.channel, ts: f.m.ts, ...(f.target.kind === 'conv' ? { to: f.target.id } : { toUser: f.target.id }), ...(comment ? { comment } : {}) })
  )
  if (S.forward !== f) return
  f.sending = false
  if (!answer) return render()
  closeForward()
  S.forwarded = { channel: answer.channel, title: f.target.title, native: answer.native === true, notice: answer.notice ?? null }
  if (answer.notice) S.loginNote = null
  if (f.target.kind === 'user' && !team()?.convs.some((x) => x.id === answer.channel)) {
    const now = S.teams.get(teamId)
    if (now) S.teams.set(teamId, { ...now, convs: [...now.convs, { id: answer.channel, kind: 'dm', name: '', userId: f.target.id }] })
  }
  render()
  setTimeout(() => {
    if (S.forwarded?.channel === answer.channel) (S.forwarded = null), render()
  }, answer.notice ? 15000 : 8000)
}

function forwardedNote() {
  const f = S.forwarded
  if (!f) return null
  return h(
    'div',
    { class: 'banner ok' },
    icon('forward'),
    h('div', { class: 'banner-text' }, f.native ? `Forwarded to ${f.title}` : `Sent a link to ${f.title}`, f.notice ? h('div', { class: 'note-line' }, f.notice) : null),
    h('button', { class: 'btn ghost', onclick: () => ((S.forwarded = null), openConv(f.channel)) }, 'Open'),
    h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close note', onclick: () => ((S.forwarded = null), render()) }, icon('x'))
  )
}

function forwardModal() {
  const f = S.forward
  if (!f) return null
  const c = ctx()
  const results = f.target ? [] : forwardTargets(f.query)
  const pickTarget = (x) => {
    f.target = x
    render()
    fieldEl('fwd-comment')?.focus()
  }
  return h(
    'div',
    { class: 'modal-back', onclick: closeForward },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': 'Forward message', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'modal-head' }, h('span', { class: 'grow' }, 'Forward message'), h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close forward', onclick: closeForward }, icon('x'))),
      h(
        'div',
        { class: 'fwd-preview' },
        h('div', { class: 'fwd-author' }, f.m.botName ?? userLabel(c, f.m.user)),
        h('div', { class: 'fwd-text' }, preview(f.m.text, c, 160) || (f.m.files.length ? f.m.files.map((x) => x.name).join(', ') : ''))
      ),
      f.target
        ? h(
            'div',
            { class: 'fwd-target' },
            h('span', { class: 'grow' }, 'To ', h('b', {}, f.target.title)),
            h('button', { class: 'icon-btn', title: 'Change', 'aria-label': 'Change destination', onclick: () => ((f.target = null), render(), fieldEl('fwd-q')?.focus()) }, icon('x'))
          )
        : [
            h(
              'label',
              { class: 'filter' },
              icon('search'),
              h('input', {
                key: 'fwd-q',
                keep: true,
                value: f.query,
                placeholder: 'Search channels and people',
                'aria-label': 'Forward to',
                oninput: (e) => ((f.query = e.target.value), render()),
                // A kept field keeps its first handler: read the list for what is typed now.
                onkeydown: (e) => {
                  if (e.key !== 'Enter' || !S.forward) return
                  const best = forwardTargets(S.forward.query)[0]
                  if (best) {
                    e.preventDefault()
                    pickTarget(best)
                  }
                }
              })
            ),
            h(
              'div',
              { class: 'fwd-list' },
              results.map((x) =>
                h(
                  'button',
                  { class: 'row', key: `fwd-${x.id}`, onclick: () => pickTarget(x) },
                  x.conv ? convIcon(x.conv) : avatar(x.id, x.title, true),
                  h('span', { class: 'name' }, x.title)
                )
              ),
              results.length ? null : h('div', { class: 'empty' }, 'No results.')
            )
          ],
      forwardMode(),
      h('textarea', {
        class: 'field fwd-comment',
        key: 'fwd-comment',
        keep: true,
        rows: 2,
        value: f.comment,
        placeholder: 'Add a message (optional)',
        'aria-label': 'Message with the forward',
        oninput: (e) => (f.comment = e.target.value),
        onkeydown: (e) => e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && (e.preventDefault(), sendForward())
      }),
      // Errors show here: the page's banner sits behind the window.
      S.error ? h('div', { class: 'banner error modal-error' }, icon('alert'), h('div', { class: 'msg' }, S.error)) : null,
      h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn ghost', onclick: closeForward }, 'Cancel'),
        h('button', { class: 'btn primary', disabled: !f.target || f.sending, onclick: sendForward }, f.sending ? 'Forwarding…' : 'Forward')
      )
    )
  )
}

// ---------- real forwarding: a login per workspace (the worker keeps a browser session) ----------

const OFFER_KEY = 'forward.offered'

async function loadOffered() {
  try {
    const saved = await orca.storage.get(OFFER_KEY)
    if (Array.isArray(saved)) S.offered = saved.filter((x) => typeof x === 'string')
  } catch {}
}

/** The Forward window offers the login once per workspace: "Not now" or a login ends the offer. */
async function endOffer(teamId) {
  if (S.offered.includes(teamId)) return
  S.offered = [...S.offered, teamId]
  render()
  try {
    const stored = await orca.storage.get(OFFER_KEY)
    const all = Array.isArray(stored) ? stored : []
    if (!all.includes(teamId)) await orca.storage.set(OFFER_KEY, [...all, teamId])
  } catch {}
}

async function startLogin(teamId) {
  if (S.login || !teamId) return
  S.menu = false
  S.loginNote = null
  void endOffer(teamId)
  S.login = { teamId, browser: '', state: 'opening' }
  render()
  const answer = await run(() => request('session.login', { teamId }))
  // The end may come (session.state) before this answer: then nothing waits any more.
  if (S.login?.teamId !== teamId || S.login.state !== 'opening') return render()
  // browser '': cancelled before a browser opened.
  S.login = answer?.browser ? { teamId, browser: answer.browser, state: 'waiting' } : null
  render()
}

function cancelLogin() {
  const l = S.login
  if (l) void run(() => request('session.cancel', { teamId: l.teamId }))
}

async function logoutForward(teamId) {
  S.menu = false
  const answer = await run(() => request('session.logout', { teamId }))
  if (answer) setWorkspaces(answer.workspaces)
}

function openPaste(teamId) {
  S.menu = false
  S.paste = { teamId, token: '', cookie: '', sending: false }
  render()
  fieldEl('paste-token')?.focus()
}

async function sendPaste() {
  const p = S.paste
  if (!p || p.sending || !p.token.trim() || !p.cookie.trim()) return
  p.sending = true
  render()
  const answer = await run(() => request('session.paste', { teamId: p.teamId, token: p.token.trim(), cookie: p.cookie.trim() }))
  if (S.paste !== p) return
  p.sending = false
  if (!answer) return render()
  S.paste = null
  setWorkspaces(answer.workspaces)
  showLoginNote(p.teamId)
}

function showLoginNote(teamId) {
  const name = S.workspaces?.find((w) => w.teamId === teamId)?.name ?? 'this workspace'
  const note = { teamId, text: `Real forwarding is on for ${name}.` }
  S.loginNote = note
  render()
  setTimeout(() => S.loginNote === note && ((S.loginNote = null), render()), 8000)
}

/** The login under way, or its result: on the page, and in the Forward window. */
function loginBanner(inModal = false) {
  const l = S.login
  if (l) {
    const name = S.workspaces?.find((w) => w.teamId === l.teamId)?.name ?? 'the workspace'
    const text = l.state === 'opening' ? 'Opening a browser to log in…' : `Log in to ${name} in the ${l.browser} window that opened. It closes by itself once you are in.`
    return h('div', { class: `banner login${inModal ? ' modal-error' : ''}` }, icon('lock'), h('div', { class: 'banner-text' }, text), h('button', { class: 'btn ghost', onclick: cancelLogin }, 'Cancel'))
  }
  const n = S.loginNote
  if (n && (!inModal || n.teamId === S.nav.team))
    return h('div', { class: `banner ok${inModal ? ' modal-error' : ''}` }, icon('check'), h('div', { class: 'banner-text' }, n.text), h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close note', onclick: () => ((S.loginNote = null), render()) }, icon('x')))
  return null
}

/** In the Forward window: which forward will happen, and the login when there is no session. */
function forwardMode() {
  const w = ws()
  if (!w) return null
  if (w.session === 'on') return [loginBanner(true), h('div', { class: 'fwd-mode on' }, icon('check'), h('span', {}, 'Real forward'))]
  const busy = Boolean(S.login)
  const again = w.session === 'expired'
  const offer = !again && !busy && !S.offered.includes(w.teamId)
  return [
    loginBanner(true),
    offer
      ? h(
          'div',
          { class: 'fwd-offer' },
          h('div', {}, 'Forward here sends a link, so a voice message or a file cannot be played from it. Log in to ', h('b', {}, w.name), ' once to forward as Slack does.'),
          h(
            'div',
            { class: 'modal-actions' },
            h('button', { class: 'btn ghost', onclick: () => endOffer(w.teamId) }, 'Not now'),
            h('button', { class: 'btn primary', onclick: () => startLogin(w.teamId) }, 'Log in')
          )
        )
      : null,
    h(
      'div',
      { class: 'fwd-mode' },
      icon('link'),
      h('span', {}, 'Sends a link'),
      busy ? null : [h('span', {}, '·'), h('button', { class: 'link-btn', onclick: () => startLogin(w.teamId) }, again ? 'Log in again for real forwarding' : 'Log in for real forwarding')]
    )
  ]
}

/** Other ways: paste a browser session (the xoxc- token and the d cookie). */
function pasteModal() {
  const p = S.paste
  if (!p) return null
  const name = S.workspaces?.find((w) => w.teamId === p.teamId)?.name ?? 'the workspace'
  const close = () => ((S.paste = null), render())
  return h(
    'div',
    { class: 'modal-back', onclick: close },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': 'Paste a browser session', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'modal-head' }, h('span', { class: 'grow' }, 'Real forwarding: other ways'), h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close', onclick: close }, icon('x'))),
      h(
        'div',
        { class: 'paste-help' },
        `In a browser logged in to ${name}, open the developer tools on the Slack tab. In the console, `,
        h('code', {}, 'JSON.parse(localStorage.localConfig_v2).teams'),
        ` shows the "token" of ${name} (xoxc-…); under Application → Cookies, copy the value of "d" (xoxd-…). Both are checked with Slack, then kept in Orca's secrets.`
      ),
      h('input', { class: 'field', key: 'paste-token', keep: true, type: 'password', value: p.token, placeholder: 'xoxc-…', 'aria-label': 'Session token', oninput: (e) => (p.token = e.target.value) }),
      h('input', {
        class: 'field',
        key: 'paste-cookie',
        keep: true,
        type: 'password',
        value: p.cookie,
        placeholder: 'xoxd-…',
        'aria-label': 'd cookie',
        oninput: (e) => (p.cookie = e.target.value),
        onkeydown: (e) => e.key === 'Enter' && (e.preventDefault(), sendPaste())
      }),
      S.error ? h('div', { class: 'banner error modal-error' }, icon('alert'), h('div', { class: 'msg' }, S.error)) : null,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', disabled: p.sending, onclick: sendPaste }, p.sending ? 'Checking…' : 'Save'))
    )
  )
}

/** The message, as a quote, into the box of this chat or thread, with the caret under it. */
function quoteMessage(m) {
  const field = 'compose:' + draftKey()
  const el = fieldEl(field)
  if (!el) return
  appendQuote(el, m.text, ctx())
  syncField(field)
  render()
}

function startEdit(m) {
  // The box is built from the message's Slack text, formats and mentions included.
  S.editing = { ts: m.ts, text: m.text }
  typedHere.delete('edit')
  S.confirmDelete = null
  render()
  const field = fieldEl('edit')
  if (field) caretToEnd(field)
}

async function saveEdit() {
  const e = S.editing
  if (!e || !e.text.trim()) return
  const [teamId, channel] = S.conv.key.split(':')
  const text = e.text
  if (tooLong(text)) return
  const answer = await run(() => request('message.edit', { teamId, channel, ts: e.ts, text }))
  if (!answer) return
  forgetLocal(e.ts)
  S.editing = null
  if (S.linkFor?.field === 'edit') S.linkFor = null
  if (S.nav.screen === 'thread') await refreshThread(true)
  else await refreshConv(true)
}

async function remove(m) {
  const [teamId, channel] = S.conv.key.split(':')
  const answer = await run(() => request('message.delete', { teamId, channel, ts: m.ts }))
  if (answer) forgetLocal(m.ts)
  S.confirmDelete = null
  if (!answer) return render()
  if (S.nav.screen === 'thread') {
    if (m.ts === S.thread?.ts) {
      // Not shown again from memory: opened again, it is read from Slack.
      dropCachedThread(S.thread.key)
      // No replies: the thread is gone, from the Threads list too, before Back may show it. With
      // replies Slack keeps it ("This message was deleted"), so it stays listed. Only a thread read
      // from Slack tells (a copy, or replies still loading, may miss replies).
      if (S.thread.loaded && !S.thread.cached && !S.thread.messages.some((x) => x.ts !== m.ts && !x.pending)) {
        deletedThreads.add(`${teamId}:${channel}:${m.ts}`)
        if (S.threadList?.items) S.threadList.items = S.threadList.items.filter((t) => !(t.channel === channel && t.threadTs === m.ts))
      }
      return backToConv(true)
    }
    await refreshThread(true)
  } else await refreshConv(true)
}

// ---------- the @ / # picker ----------

/** Text field state: the composer draft, or the message being edited. */
function holder(field) {
  return field === 'edit' ? S.editing : draft(field.slice('compose:'.length))
}

function updatePick(el, field) {
  const c = el ? caretText(el) : null
  const at = c ? mentionAt(c.node.data.slice(0, c.offset), c.offset) : null
  const t = team()
  if (!at || !t) {
    if (S.pick) {
      S.pick = null
      render()
    }
    return
  }
  const items = suggest(ctx(), t.convs, at.trigger, at.query)
  const before = S.pick
  S.pick = items.length ? { field, items, index: 0, node: c.node, start: at.start } : null
  // Redraw only when the list changed: a redraw on every key would end an IME composition.
  const same = (a, b) => a && b && a.field === b.field && a.items.map((x) => x.key).join() === b.items.map((x) => x.key).join()
  if (!same(before, S.pick)) render()
}

/** The picked person or channel becomes a pill in the box, sent as its Slack token. */
function choose(item) {
  const pick = S.pick
  if (!pick) return
  const el = fieldEl(pick.field)
  const c = el ? caretText(el) : null
  S.pick = null
  if (!c || c.node !== pick.node || c.offset < pick.start) return render()
  insertChip(c.node, pick.start, c.offset, item.label, item.token)
  syncField(pick.field)
  render()
}

/** Arrow keys, Enter and Tab drive an open picker; answers true when it took the key. */
function pickKey(e, field) {
  const pick = S.pick
  if (!pick || pick.field !== field) return false
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const n = pick.items.length
    pick.index = (pick.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
    render()
    return true
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault()
    choose(pick.items[pick.index])
    return true
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    S.pick = null
    render()
    return true
  }
  return false
}

/**
 * A redraw moves the kept field, and the browser blurs it on the way: close the picker only if
 * focus really went elsewhere.
 */
function closePickLater(field) {
  setTimeout(() => {
    if (S.pick?.field !== field || document.activeElement?.dataset?.k === field) return
    S.pick = null
    render()
  }, 0)
}

function picker(field) {
  const pick = S.pick
  if (!pick || pick.field !== field) return null
  return h(
    'div',
    { class: 'picker', role: 'listbox' },
    pick.items.map((item, i) =>
      h(
        'button',
        {
          class: `pick${i === pick.index ? ' on' : ''}`,
          role: 'option',
          // mousedown, not click: the field must not lose focus first.
          onmousedown: (e) => {
            e.preventDefault()
            choose(item)
          }
        },
        h('span', { class: 'pick-label' }, item.label),
        item.sub ? h('span', { class: 'pick-sub' }, item.sub) : null
      )
    )
  )
}

// ---------- pieces ----------

function page(head, body, foot, bodyClass = '') {
  return h(
    'div',
    { class: 'page' },
    head ? h('div', { class: 'head' }, head) : null,
    errorBanner(),
    forwardedNote(),
    S.forward ? null : loginBanner(),
    S.hint ? h('div', { class: 'banner ok' }, icon('bookmark'), h('div', { class: 'banner-text' }, S.hint.text), h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close note', onclick: () => ((S.hint = null), render()) }, icon('x'))) : null,
    h('div', { class: `body ${bodyClass}`, key: 'body' }, body),
    foot ? h('div', { class: 'foot' }, foot) : null
  )
}

function errorBanner() {
  if (!S.error) return null
  return h(
    'div',
    { class: 'banner error' },
    icon('alert'),
    h('div', { class: 'msg' }, S.error),
    h('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close', onclick: () => ((S.error = null), render()) }, icon('x'))
  )
}

/** A small "Copied" label next to the button, for 3 s, outside the redrawn tree. */
const flash = h('div', { class: 'flash', role: 'status', 'aria-live': 'polite' })
document.body.append(flash)
let flashTimer = null

function showFlash(anchor, text) {
  flash.textContent = text
  flash.classList.add('on')
  const r = anchor?.isConnected ? anchor.getBoundingClientRect() : { left: window.innerWidth / 2, top: 60, bottom: 60, width: 0 }
  const f = flash.getBoundingClientRect()
  const top = r.top - f.height - 6 >= 4 ? r.top - f.height - 6 : r.bottom + 6
  const left = Math.min(Math.max(4, r.left + r.width / 2 - f.width / 2), window.innerWidth - f.width - 4)
  flash.style.top = `${top}px`
  flash.style.left = `${left}px`
  // Emptied and set again in the next frame, so a screen reader announces a repeated "Copied".
  flash.textContent = ''
  requestAnimationFrame(() => (flash.textContent = text))
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => flash.classList.remove('on'), 3000)
}

/**
 * Puts `text` on the clipboard; answers whether it worked. Orca's frame denies every permission,
 * so the clipboard API fails there; a copy from a hidden field during the click needs none.
 */
function copyText(text) {
  const keep = document.activeElement
  // One selection per document: the message box's caret comes back after the copy.
  const sel = document.getSelection()
  const caret = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null
  const field = h('textarea', { readonly: true, 'aria-hidden': 'true' })
  field.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0'
  field.value = text
  document.body.append(field)
  field.select()
  let done = false
  try {
    done = document.execCommand('copy')
  } catch {}
  field.remove()
  // The caret first: a range put back in the message box also focuses it, so the focus comes after.
  if (caret?.startContainer.isConnected) {
    sel.removeAllRanges()
    sel.addRange(caret)
  }
  keep?.focus?.({ preventScroll: true })
  if (!done) void navigator.clipboard?.writeText(text).catch(() => undefined)
  return done
}

/**
 * "Copy message": the worker puts the message (or, on a thread's first message, the whole thread)
 * on the clipboard with its files (macOS); pasted in Orca they come as files. Slow with big files:
 * Orca's longest wait, 120 s.
 */
const copying = new Set()
async function copyMessage(m, whole, anchor) {
  const k = `${S.nav.team}/${m.ts}`
  if (copying.has(k)) return
  copying.add(k)
  showFlash(anchor, whole ? 'Copying the thread…' : 'Copying…')
  try {
    const r = await request('message.copy', { teamId: S.nav.team, channel: S.conv?.channel, ts: m.ts, threadTs: m.threadTs ?? null, whole }, { timeoutMs: 120_000 })
    const files = r.files === 1 ? '1 file' : `${r.files} files`
    const left = r.skipped ? ` (${r.skipped} too big or slow: names only)` : ''
    showFlash(anchor, r.textOnly ? `Copied (text only${r.reason ? `: ${r.reason}` : ''})` : r.files ? `Copied with ${files}${left}` : `Copied${left}`)
  } catch (error) {
    showFlash(anchor, `Copy failed: ${error?.message ?? error}`)
  } finally {
    copying.delete(k)
  }
}

function copyLink(url, anchor) {
  if (!url) {
    S.error = 'No Slack link for this workspace.'
    return render()
  }
  showFlash(anchor, copyText(url) ? 'Copied' : 'Copy failed')
}

/** Threads, with a red dot when threads you are in have new replies (as Slack's bold "Threads"). */
function threadsButton() {
  const n = S.activity.get(S.nav.team)?.threads?.length ?? 0
  const label = n ? `Threads (${n} with new replies)` : 'Threads'
  return h('button', { class: 'icon-btn has-dot', title: label, 'aria-label': label, onclick: () => void openThreads() }, icon('thread'), n ? h('span', { class: 'btn-dot' }) : null)
}

function iconButton(name, label, onclick, opts = {}) {
  return h('button', { class: `icon-btn${opts.cls ? ' ' + opts.cls : ''}`, title: label, 'aria-label': label, disabled: opts.disabled, onclick }, icon(name, opts.spin ? 'spin' : ''))
}

/** A web link: in Orca's browser or the computer's, as the person chooses (see links.js). */
function open(url) {
  if (!url || !safeUrl(url)) return
  // An e-mail address opens the mail app, as before.
  if (/^mailto:/i.test(url)) return void orca.shell?.openExternal(url)?.catch?.(() => undefined)
  openLink(url, {
    inOrca: (u) => request('link.orca', { url: u }, { timeoutMs: 30_000 }),
    outside: (u) => orca.shell?.openExternal(u),
    onError: (text) => ((S.error = text), render())
  })
}

const initials = (name) =>
  String(name)
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?'

function hue(id) {
  let n = 0
  for (const c of String(id)) n = (n * 31 + c.charCodeAt(0)) % 360
  return n
}

/** People whose picture was asked for, per workspace, so each is asked once. */
const avatarAsked = new Set()
/** At most this many pictures are kept; the oldest go first. */
const AVATARS_SHOWN = 500
/** Pictures pushed out, and those asked again on this screen: once each, never in a loop (a
 *  members list of 1,000 people has more faces than the cache). */
const avatarsGone = new Set()
const avatarsReasked = new Set()
/** "teamId:userId" keys waiting to be asked; each keeps its own workspace. */
let avatarQueue = []

function wantAvatar(teamId, id) {
  const key = `${teamId}:${id}`
  if (avatarAsked.has(key)) {
    if (!avatarsGone.has(key) || avatarsReasked.has(key)) return
    avatarsReasked.add(key)
    avatarsGone.delete(key)
  }
  avatarAsked.add(key)
  avatarQueue.push(key)
  if (avatarQueue.length === 1) setTimeout(flushAvatars, 0)
}

async function flushAvatars() {
  const keys = avatarQueue
  avatarQueue = []
  const byTeam = new Map()
  for (const key of keys) {
    const [teamId, id] = key.split(':')
    byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), id])
  }
  for (const [teamId, ids] of byTeam)
    for (let i = 0; i < ids.length; i += 20) {
      const batch = ids.slice(i, i + 20)
      const answer = await request('avatars.get', { teamId, ids: batch }, { timeoutMs: 60_000 }).catch(() => null)
      // A failed ask (the worker starting, a timeout) is asked again, after a minute.
      if (!answer) {
        setTimeout(() => {
          for (const id of batch) avatarAsked.delete(`${teamId}:${id}`)
          render()
        }, 60_000)
        continue
      }
      // Left out only for the answer's size: ask again in the next round.
      const left = batch.filter((id) => !answer.avatars[id])
      for (const [id, data] of Object.entries(answer.avatars)) S.avatars.set(`${teamId}:${id}`, data)
      // At most about 500 pictures: the oldest go (asked again once if drawn again on this screen).
      for (const key of S.avatars.keys()) {
        if (S.avatars.size <= AVATARS_SHOWN) break
        S.avatars.delete(key)
        avatarsGone.add(key)
      }
      if (left.length && Object.keys(answer.avatars).length) for (const id of left) avatarAsked.delete(`${teamId}:${id}`)
      render()
    }
}

/** People whose profile picture changed in a fresher list: asked again (the old one shows meanwhile). */
function forgetChangedAvatars(teamId, before, after) {
  if (!before) return
  const old = new Map(before.users.map((u) => [u.id, u.avatar]))
  for (const u of after.users) {
    if (!old.has(u.id) || old.get(u.id) === u.avatar) continue
    const key = `${teamId}:${u.id}`
    avatarsGone.delete(key)
    avatarsReasked.delete(key)
    // A picture removed from the profile: the initials.
    if (!u.avatar) S.avatars.delete(key)
    avatarAsked.delete(key)
    // A picture already shown is asked again now; the others when they are drawn.
    if (S.avatars.has(key)) wantAvatar(teamId, u.id)
  }
}

function avatar(id, name, small = false, teamId = S.nav.team) {
  const person = typeof id === 'string' && /^[UW][A-Z0-9]+$/.test(id)
  const picture = person ? S.avatars.get(`${teamId}:${id}`) : null
  if (person && !picture && teamId) wantAvatar(teamId, id)
  if (picture) return h('img', { class: `avatar${small ? ' small' : ''}`, src: picture, alt: '', 'aria-hidden': 'true' })
  return h('span', { class: `avatar${small ? ' small' : ''}`, style: `--h:${hue(id)}`, 'aria-hidden': 'true' }, initials(name))
}

function convIcon(c) {
  if (c.kind === 'private') return h('span', { class: 'kind' }, icon('lock'))
  if (c.kind === 'channel') return h('span', { class: 'kind' }, icon('hash'))
  if (c.kind === 'group') return h('span', { class: 'kind' }, icon('users'))
  return avatar(c.userId, convTitle(ctx(), c), true)
}

// ---------- message text ----------

function inlineNodes(nodes) {
  return nodes.map((n) => {
    if (n.t === 'text') return n.v
    if (n.t === 'b') return h('b', {}, inlineNodes(n.children))
    if (n.t === 'i') return h('i', {}, inlineNodes(n.children))
    if (n.t === 's') return h('s', {}, inlineNodes(n.children))
    if (n.t === 'code') return h('code', {}, n.v)
    if (n.t === 'user' || n.t === 'special') return h('span', { class: `mention${n.me ? ' me' : ''}` }, n.label)
    if (n.t === 'channel')
      return h('button', { class: 'mention link', onclick: () => convOf(n.id) && openConv(n.id) }, n.label)
    if (n.t === 'link') return h('a', { class: 'slink', href: '#', title: n.url, onclick: (e) => (e.preventDefault(), open(n.url)) }, icon('link'), n.label)
    return ''
  })
}

function textOf(m) {
  return richText(m.ownText ?? m.text)
}

/** List items as nested <ul> and <ol>: a deeper item goes in the item above it. */
function listNode(items) {
  const root = h('div', { class: 'p' })
  const stack = []
  for (const it of items) {
    while (stack.length && (stack[stack.length - 1].depth > it.depth || (stack[stack.length - 1].depth === it.depth && stack[stack.length - 1].ordered !== it.ordered))) stack.pop()
    let top = stack[stack.length - 1]
    if (!top || top.depth < it.depth) {
      const list = h(it.ordered ? 'ol' : 'ul', it.ordered && it.n !== 1 ? { start: String(it.n) } : {})
      const parent = top?.list.lastElementChild ?? root
      parent.append(list)
      top = { depth: it.depth, ordered: it.ordered, list }
      stack.push(top)
    }
    top.list.append(h('li', it.ordered ? { value: String(it.n) } : {}, it.lines.flatMap((line, i) => (i ? [h('br'), ...inlineNodes(line)] : inlineNodes(line)))))
  }
  return root
}

/** Slack text (mrkdwn) as paragraphs, quotes, lists and code blocks. */
function richText(text) {
  const blocks = parse(text, ctx())
  return blocks.map((b) => {
    if (b.t === 'pre') return h('pre', {}, b.v)
    if (b.t === 'list') return listNode(b.items)
    const lines = b.lines.flatMap((line, i) => (i ? [h('br'), ...inlineNodes(line)] : inlineNodes(line)))
    return h(b.t === 'quote' ? 'blockquote' : 'div', { class: 'p' }, lines)
  })
}

function authorOf(m) {
  if (m.botName) return m.botName
  return userLabel(ctx(), m.user)
}

function reactions(m) {
  if (!m.reactions.length) return null
  return h(
    'div',
    { class: 'reactions' },
    m.reactions.map((r) =>
      h(
        'button',
        {
          class: `reaction${r.mine ? ' mine' : ''}`,
          'aria-label': whoReacted(ctx(), r),
          // Read by the shared tooltip (Orca's frame does not show the browser's title tooltips).
          'data-tip': whoReacted(ctx(), r),
          'data-tip-emoji': emoji(r.name) ?? `:${r.name}:`,
          onclick: () => react(m, r.name)
        },
        emoji(r.name) ?? `:${r.name}:`,
        ' ',
        String(r.count)
      )
    ),
    h('button', { class: 'reaction add', title: 'Add reaction', 'aria-label': 'Add reaction', onclick: (e) => openEmoji(e, m) }, icon('smile'))
  )
}

function openEmoji(e, m) {
  e.stopPropagation()
  S.emojiFor = S.emojiFor === m.ts ? null : m.ts
  S.emojiQuery = ''
  S.emojiInto = null
  S.profile = null
  render()
}

function emojiPicker(m) {
  if (S.emojiFor !== m.ts) return null
  const q = S.emojiQuery.trim().toLowerCase()
  const names = searchEmoji(q)
  return h(
    'div',
    { class: 'popover emoji-pop', onclick: (e) => e.stopPropagation() },
    h('input', {
      class: 'field small',
      // One field per message: a kept field keeps its first handlers, so they read the state now.
      key: `emoji-q-${m.ts}`,
      keep: true,
      value: S.emojiQuery,
      placeholder: 'Search emoji',
      'aria-label': 'Search emoji',
      oninput: (e) => ((S.emojiQuery = e.target.value), render()),
      onkeydown: (e) => {
        if (e.key === 'Escape') return (S.emojiFor = null), render()
        if (e.key !== 'Enter') return
        const now = S.emojiQuery.trim().toLowerCase()
        // With no search, the first shown: the first of "Frequently used".
        const best = (now ? null : frequentEmoji(S.emojiUsage)[0]) ?? searchEmoji(now, 1)[0]
        const target = [...(S.conv?.messages ?? []), ...(S.thread?.messages ?? [])].find((x) => x.ts === S.emojiFor)
        if (best && target) react(target, best)
      }
    }),
    emojiGrid(q, names, (n) => react(m, n))
  )
}

function thumb(f, key) {
  const data = S.thumbs.get(f.thumb)
  if (!data) loadThumb(f.thumb)
  const width = Math.min(f.width || 260, 260)
  const ratio = f.width && f.height ? `${f.width} / ${f.height}` : '4 / 3'
  return h(
    'button',
    { class: 'thumb', key, title: f.name, style: `width:${width}px;aspect-ratio:${ratio}`, onclick: () => openLightbox(f, key) },
    data && data !== 'loading' && data !== 'error' ? h('img', { src: data, alt: f.name }) : h('span', { class: 'thumb-name' }, data === 'error' ? f.name : '')
  )
}

/** Big images are heavy (up to ~1 MB each): only the last few stay in memory. */
const bigImages = new Map()

function loadBig(url) {
  if (bigImages.has(url)) return
  bigImages.set(url, 'loading')
  while (bigImages.size > 3) bigImages.delete(bigImages.keys().next().value)
  request('file.thumb', { teamId: S.nav.team, url })
    .then((a) => bigImages.set(url, a.dataUrl))
    .catch(() => bigImages.set(url, 'error'))
    .finally(() => render())
}

function openLightbox(f, opener) {
  S.lightbox = { full: f.full ?? f.thumb, thumb: f.thumb, name: f.name, url: f.url, opener }
  if (S.lightbox.full) loadBig(S.lightbox.full)
  render()
  // Keyboard users land on Close, and nothing behind the image can be reached.
  root.querySelector('[data-k="lightbox-close"]')?.focus()
}

/** A file still in the message box, big: the picture, or the video with its controls. */
function openLocal(x, opener) {
  S.lightbox = { local: x.url, video: x.file.type.startsWith('video/'), name: x.file.name || 'file', opener }
  render()
  root.querySelector('[data-k="lightbox-close"]')?.focus()
}

/** Closes the image and puts the focus back on the picture that opened it. */
function closeLightbox() {
  const opener = S.lightbox?.opener
  S.lightbox = null
  render()
  if (opener) root.querySelector(`[data-k="${CSS.escape(opener)}"]`)?.focus()
}

/** The image over the whole panel, as in Slack: Esc, ✕ or a click outside closes it. */
function lightbox() {
  const box = S.lightbox
  if (!box) return null
  if (box.local) {
    const close = () => closeLightbox()
    return h(
      'div',
      { class: 'lightbox', role: 'dialog', 'aria-label': box.name, onclick: close },
      h('div', { class: 'lightbox-bar', onclick: (e) => e.stopPropagation() }, h('span', { class: 'lightbox-name' }, box.name), h('button', { class: 'icon-btn', key: 'lightbox-close', title: 'Close', 'aria-label': 'Close', onclick: close }, icon('x'))),
      box.video
        ? h('video', { class: 'lightbox-img', key: 'lightbox-video', keep: true, src: box.local, controls: true, autoplay: true, playsinline: true, onclick: (e) => e.stopPropagation() })
        : h('img', { class: 'lightbox-img', src: box.local, alt: box.name, onclick: (e) => e.stopPropagation() })
    )
  }
  const full = bigImages.get(box.full)
  const small = S.thumbs.get(box.thumb)
  const ready = (v) => v && v !== 'loading' && v !== 'error'
  const src = ready(full) ? full : ready(small) ? small : null
  const close = () => closeLightbox()
  return h(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-label': box.name, onclick: close },
    h(
      'div',
      { class: 'lightbox-bar', onclick: (e) => e.stopPropagation() },
      h('span', { class: 'lightbox-name' }, box.name),
      box.url ? iconButton('external', 'Open in Slack', () => open(box.url)) : null,
      h('button', { class: 'icon-btn', key: 'lightbox-close', title: 'Close', 'aria-label': 'Close', onclick: close }, icon('x'))
    ),
    src ? h('img', { class: 'lightbox-img', src, alt: box.name, onclick: (e) => e.stopPropagation() }) : h('div', { class: 'lightbox-wait' }, full === 'error' ? 'Image not available.' : 'Loading…')
  )
}

// ---------- audio: one player for the panel, outside the redrawn tree ----------
// A redraw takes nodes out of the page, and a media element out of the page pauses: so the one
// <audio> lives on <body>, and each message only draws its controls.

const audioEl = document.createElement('audio')
audioEl.preload = 'auto'
document.body.append(audioEl)
/** download url -> blob: URL of the downloaded file, or 'loading' / 'error'. */
const audioSrc = new Map()
let audioUrl = null

function bytesOf(b64) {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** Downloads (in pieces, through the worker) once; then plays, or pauses when it is playing. */
/** The clip clicked last: a download that ends after another click does not take over. */
let wantedAudio = null

async function playAudio(f) {
  wantedAudio = f.download
  if (audioUrl === f.download && audioEl.src) {
    if (audioEl.paused) audioEl.play().catch(() => undefined)
    else audioEl.pause()
    return
  }
  let src = audioSrc.get(f.download)
  if (src === 'loading') return
  if (!src || src === 'error') {
    audioSrc.set(f.download, 'loading')
    render()
    try {
      const meta = await request('file.fetch', { teamId: S.nav.team, url: f.download }, { timeoutMs: 90_000 })
      const parts = []
      for (let i = 0; i < meta.pieces; i++) parts.push(bytesOf((await request('file.piece', { id: meta.id, index: i })).data))
      src = URL.createObjectURL(new Blob(parts, { type: f.mimetype || meta.type }))
      audioSrc.set(f.download, src)
      // At most a few clips stay in memory; the one playing is kept.
      for (const [url, blob] of audioSrc)
        if (audioSrc.size > 6 && url !== f.download && url !== audioUrl && blob.startsWith?.('blob:')) {
          URL.revokeObjectURL(blob)
          audioSrc.delete(url)
        }
    } catch (e) {
      audioSrc.set(f.download, 'error')
      S.error = `Cannot play ${f.name}: ${e?.message ?? e}`
      render()
      return
    }
  }
  if (wantedAudio !== f.download) return render()
  audioUrl = f.download
  audioEl.src = src
  audioEl.defaultPlaybackRate = S.speed
  audioEl.playbackRate = S.speed
  audioEl.play().catch(() => undefined)
  render()
}

function setSpeed(v) {
  S.speed = v
  audioEl.defaultPlaybackRate = v
  audioEl.playbackRate = v
  keepPart(SPEED_KEY, v)
  render()
}

function seekAudio(e, f) {
  if (audioUrl !== f.download || !Number.isFinite(audioEl.duration)) return
  const r = e.currentTarget.getBoundingClientRect()
  audioEl.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * audioEl.duration
}

const mmss = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Moves the bars and times of the players on screen, without a redraw. */
function paintAudio() {
  for (const el of root.querySelectorAll('.audio')) {
    const mine = el.dataset.src === audioUrl
    const dur = mine && Number.isFinite(audioEl.duration) ? audioEl.duration : Number(el.dataset.duration || 0)
    const cur = mine ? audioEl.currentTime : 0
    const fill = el.querySelector('.audio-fill')
    const time = el.querySelector('.audio-time')
    if (fill) fill.style.width = dur ? `${Math.min(100, (cur / dur) * 100)}%` : '0%'
    if (time) time.textContent = mine && cur ? `${mmss(cur)} / ${mmss(dur)}` : mmss(dur)
  }
}

audioEl.addEventListener('timeupdate', paintAudio)
audioEl.addEventListener('loadedmetadata', paintAudio)
for (const ev of ['play', 'pause', 'ended']) audioEl.addEventListener(ev, () => render())

async function loadTranscript(f) {
  S.transcripts.set(f.vtt, 'loading')
  render()
  try {
    const answer = await request('file.vtt', { teamId: S.nav.team, url: f.vtt })
    S.transcripts.set(f.vtt, answer.text || f.transcript || '')
  } catch {
    S.transcripts.delete(f.vtt)
    S.error = 'Cannot load the full transcript.'
  }
  render()
}

function audioPlayer(f) {
  const state = audioSrc.get(f.download)
  const playing = audioUrl === f.download && !audioEl.paused
  const loading = state === 'loading'
  const full = f.vtt ? S.transcripts.get(f.vtt) : null
  const text = typeof full === 'string' && full && full !== 'loading' ? full : f.transcript
  return h(
    'div',
    { class: 'audio-wrap' },
    h(
      'div',
      { class: 'audio', 'data-src': f.download, 'data-duration': String((f.durationMs || 0) / 1000) },
      h(
        'button',
        { class: 'audio-play', 'aria-label': `${playing ? 'Pause' : 'Play'} ${f.name}`, disabled: loading, onclick: () => playAudio(f) },
        icon(loading ? 'refresh' : playing ? 'pause' : 'play', loading ? 'spin' : '')
      ),
      h('div', { class: 'audio-bar', role: 'presentation', onclick: (e) => seekAudio(e, f) }, h('div', { class: 'audio-fill' })),
      h('span', { class: 'audio-time' }, mmss((f.durationMs || 0) / 1000)),
      h(
        'div',
        { class: 'audio-speeds' },
        SPEEDS.map((v) => h('button', { class: `audio-speed${S.speed === v ? ' on' : ''}`, 'aria-label': `Speed ${v}×`, onclick: () => setSpeed(v) }, `${v}×`))
      )
    ),
    state === 'error' && f.url ? h('button', { class: 'more-dms', onclick: () => open(f.url) }, 'Cannot play here: open in Slack') : null,
    text
      ? h(
          'div',
          { class: 'transcript' },
          h('i', {}, text),
          f.transcriptMore && f.vtt && !(typeof full === 'string' && full && full !== 'loading')
            ? h('button', { class: 'more-dms', disabled: full === 'loading', onclick: () => loadTranscript(f) }, full === 'loading' ? 'Loading…' : 'Show full transcript')
            : null
        )
      : null
  )
}

// ---------- link previews (YouTube, articles): cards; a video opens in the browser ----------

/** Picture addresses that failed: never asked again in this panel (the next copy is tried). */
const failedImgs = new Set()
/** Pictures asked a second time on this screen (pushed out of the cache once): no third time by itself. */
const reaskedImgs = new Set()

function loadPreviewImg(url) {
  if (S.previewImgs.has(url) || askedImgs.has(url)) return
  askedImgs.add(url)
  S.previewImgs.set(url, 'loading')
  while (S.previewImgs.size > 60) S.previewImgs.delete(S.previewImgs.keys().next().value)
  request('preview.image', { url })
    .then((a) => S.previewImgs.set(url, a.dataUrl))
    .catch(() => S.previewImgs.set(url, 'error'))
    .finally(() => render())
}

/** An app's attachment (Linear, GitHub…) as in Slack: coloured bar, title link, text, fields side by side, footer. */
function appCard(card) {
  return h(
    'div',
    { class: 'appcard', style: card.color ? `border-left-color:${card.color}` : '' },
    card.pretext ? h('div', { class: 'appcard-pre' }, richText(card.pretext)) : null,
    card.title
      ? card.titleLink
        ? h('button', { class: 'appcard-title link', title: card.titleLink, onclick: () => open(card.titleLink) }, preview(card.title, ctx(), 300))
        : h('div', { class: 'appcard-title' }, preview(card.title, ctx(), 300))
      : null,
    card.text ? h('div', { class: 'appcard-text' }, richText(card.text)) : null,
    card.fields.length
      ? h(
          'div',
          { class: 'appcard-fields' },
          card.fields.map((f) =>
            h('div', { class: `appcard-field${f.short ? '' : ' long'}` }, f.title ? h('span', { class: 'appcard-label' }, preview(f.title, ctx(), 80)) : null, h('span', { class: 'appcard-value' }, richText(f.value)))
          )
        )
      : null,
    card.footer ? h('div', { class: 'appcard-foot' }, richText(card.footer)) : null
  )
}

/** Shared cards opened whole ("Show more"), by message and place. */
const openShares = new Set()
/** A click on a shared card's words, waiting to see if it is a double click. */
let shareClick = 0

/** Where a shared message is, as Slack writes it under its author. */
function shareWhere(share) {
  const conv = convOf(share.channel)
  if (conv?.kind === 'dm' || conv?.kind === 'group' || share.channel.startsWith('D')) return [share.reply ? 'From a thread in a direct message' : 'From a direct message']
  const name = conv ? convTitle(ctx(), conv) : share.channelName
  const lead = share.reply ? 'From a thread in ' : 'Posted in '
  if (!name) return [share.reply ? 'From a thread' : 'From a channel']
  return [lead, h('span', { class: 'share-chan' }, icon(conv?.kind === 'private' || (!conv && share.channel.startsWith('G')) ? 'lock' : 'hash'), name)]
}

/**
 * A Slack message shared or forwarded here, as Slack draws it: author, where it is, its words. A
 * click opens it where it is (its thread for a reply); a chat this workspace cannot open goes to Slack.
 */
function shareCard(m, share, i) {
  const key = `${m.ts}:${i}`
  const whole = openShares.has(key)
  const long = share.text.length > 360 || share.text.split('\n').length > 6
  const go = () => {
    // A chat not in this workspace, or a reply whose thread Slack left out: Slack opens it.
    if (!convOf(share.channel) || (share.reply && !share.threadTs)) return open(share.url || archiveUrl(ws()?.url, share.channel, share.ts, share.threadTs))
    void jumpTo({ team: S.nav.team, channel: share.channel, ts: share.ts, threadTs: share.threadTs })
  }
  const name = share.author || (share.user ? userLabel(ctx(), share.user) : 'Message')
  return h(
    'div',
    {
      class: 'share',
      role: 'link',
      tabindex: '0',
      title: share.reply ? 'Open the thread' : 'Open the message',
      // Links and buttons inside the card do their own thing; selecting its words opens nothing.
      // On the words a click waits a moment: a double click (a word selected) cancels it.
      onclick: (e) => {
        clearTimeout(shareClick)
        if (e.target.closest('a, button') || e.detail > 1) return
        const selected = () => String(document.getSelection() ?? '').trim()
        if (!e.target.closest('.share-text')) return void (!selected() && go())
        // Not if the screen changed meanwhile (Back, another chat). render() redraws every node, so
        // the screen is compared, not the card.
        const here = () => `${S.nav.team}:${S.nav.screen}:${S.nav.channel}:${S.thread?.ts ?? ''}`
        const at = here()
        shareClick = setTimeout(() => here() === at && !selected() && go(), 300)
      },
      onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && go()
    },
    h(
      'div',
      { class: 'share-head' },
      avatar(share.user ?? share.author, name, true),
      h('span', { class: 'share-author' }, name),
      h('span', { class: 'time' }, clock(share.ts))
    ),
    h('div', { class: 'share-where' }, shareWhere(share)),
    share.text ? h('div', { class: `share-text${long && !whole ? ' clamped' : ''}` }, richText(share.text)) : null,
    long
      ? h(
          'button',
          {
            class: 'share-more',
            onclick: () => {
              if (whole) openShares.delete(key)
              else openShares.add(key)
              render()
            }
          },
          whole ? 'Show less' : 'Show more'
        )
      : null
  )
}

/**
 * A GIF or picture put in the message: fetched by the worker (public, no token). Giphy's smaller
 * copy (200 px high) is asked first: the full GIF is often over the size a panel answer may carry.
 */
function inlineImage(img, key) {
  const giphy = /^https:\/\/(media\d*|i)\.giphy\.com\/media\/.*\/giphy\.gif(\?|$)/.test(img.url)
  const tries = giphy ? ['200.gif', '100.gif'].map((n) => img.url.replace(/\/giphy\.gif(\?|$)/, `/${n}$1`)).concat(img.url) : [img.url]
  const ok = (v) => v && v !== 'loading' && v !== 'error'
  for (const u of tries) if (S.previewImgs.get(u) === 'error') failedImgs.add(u)
  // A copy already here; else the first not known to fail (the next is asked only once it failed).
  let src = tries.map((u) => S.previewImgs.get(u)).find(ok)
  if (!src) {
    const url = tries.find((u) => !failedImgs.has(u))
    if (!url) src = 'error'
    else {
      src = S.previewImgs.get(url)
      if (src === undefined) {
        // Pushed out of the small cache: asked again once on this screen; after that, on a click
        // only (a chat with many GIFs must not ask in a loop).
        if (!askedImgs.has(url) || !reaskedImgs.has(url)) {
          if (askedImgs.has(url)) reaskedImgs.add(url)
          askedImgs.delete(url)
          loadPreviewImg(url)
          src = 'loading'
        } else src = 'later'
      }
    }
  }
  const ready = ok(src)
  const ratio = img.width && img.height ? `aspect-ratio:${img.width} / ${img.height}` : ''
  return h(
    'button',
    {
      class: 'gif',
      key,
      style: ratio,
      'aria-label': src === 'later' ? `Show ${img.alt || 'picture'}` : `Open ${img.alt || 'picture'}`,
      'aria-disabled': ready || src === 'later' ? undefined : 'true',
      title: img.alt,
      onclick: () => {
        if (ready) return openPicture(src, img.alt || 'Picture', key)
        if (src !== 'later') return
        const url = tries.find((u) => !failedImgs.has(u))
        askedImgs.delete(url)
        loadPreviewImg(url)
        render()
      }
    },
    ready ? h('img', { src, alt: img.alt }) : h('span', { class: 'muted' }, src === 'error' ? (img.alt || 'Picture') + ' (not available)' : src === 'later' ? (giphy || /\.gif(\?|$)/i.test(img.url) ? 'Show GIF' : 'Show picture') : 'Loading…')
  )
}

function openPicture(src, name, opener) {
  S.lightbox = { local: src, video: false, name, opener }
  render()
  root.querySelector('[data-k="lightbox-close"]')?.focus()
}

function previewCard(p) {
  const img = p.thumb ? S.previewImgs.get(p.thumb) : null
  if (p.thumb && !img) loadPreviewImg(p.thumb)
  const shown = img && img !== 'loading' && img !== 'error'
  return h(
    'button',
    { class: `pcard${p.video ? ' video' : ''}`, title: p.url, 'aria-label': `${p.video ? 'Play' : 'Open'} ${p.title || p.url}`, onclick: () => open(p.url) },
    shown ? h('span', { class: 'pcard-thumb' }, h('img', { src: img, alt: '' }), p.video ? h('span', { class: 'pcard-play' }, icon('play')) : null) : null,
    h(
      'span',
      { class: 'pcard-text' },
      p.service ? h('span', { class: 'pcard-service' }, p.service) : null,
      p.title ? h('span', { class: 'pcard-title' }, p.title) : null,
      p.text ? h('span', { class: 'pcard-desc' }, preview(p.text, ctx(), 200)) : null
    )
  )
}

function files(m) {
  if (!m.files.length) return null
  return h(
    'div',
    { class: 'files' },
    m.files.map((f, i) =>
      f.audio ? audioPlayer(f) : f.thumb ? thumb(f, `thumb-${m.ts}-${i}`) : h('button', { class: 'file', disabled: !f.url, title: f.url ? 'Open in Slack' : '', onclick: () => open(f.url) }, icon('file'), h('span', {}, f.name))
    )
  )
}

function profileCard(m) {
  if (S.profile !== m.ts || !m.user) return null
  const u = ctx().users.get(m.user)
  const name = userLabel(ctx(), m.user)
  const self = m.user === ctx().selfId
  return h(
    'div',
    { class: 'popover profile', onclick: (e) => e.stopPropagation() },
    h(
      'div',
      { class: 'profile-head' },
      avatar(m.user, name),
      h(
        'div',
        { class: 'profile-text' },
        h('div', { class: 'profile-name' }, name),
        u?.realName && u.realName !== name ? h('div', { class: 'muted' }, u.realName) : null,
        u?.title ? h('div', { class: 'muted' }, u.title) : null,
        u ? h('div', { class: 'muted' }, '@' + u.handle) : null
      )
    ),
    h(
      'div',
      { class: 'profile-actions' },
      h('button', { class: 'btn primary', onclick: () => openDm(m.user) }, self ? 'Notes to self' : 'Message'),
      h('button', { class: 'btn ghost', onclick: () => open(ws()?.url ? `${ws().url}team/${m.user}` : null) }, 'Open in Slack')
    )
  )
}

function showProfile(e, m) {
  e.stopPropagation()
  if (!m.user) return
  S.profile = S.profile === m.ts ? null : m.ts
  S.emojiFor = null
  render()
}

function editor() {
  const e = S.editing
  return h(
    'div',
    { class: 'editing' },
    formatBar('edit'),
    emojiIntoPicker('edit'),
    h(
      'div',
      { class: 'compose-wrap' },
      picker('edit'),
      richField({
        key: 'edit',
        text: e.text,
        label: 'Edit message',
        onEnter: saveEdit,
        onEscape: () => {
          S.editing = null
          if (S.linkFor?.field === 'edit') S.linkFor = null
          render()
        }
      })
    ),
    h(
      'div',
      { class: 'edit-actions' },
      h('button', { class: 'btn ghost', onclick: () => ((S.editing = null), S.linkFor?.field === 'edit' && (S.linkFor = null), render()) }, 'Cancel'),
      h('button', { class: 'btn primary', disabled: busy() || !e.text.trim(), onclick: saveEdit }, 'Save')
    )
  )
}

function message(m, prev, { inThread = false } = {}) {
  const c = ctx()
  const mine = m.user && m.user === c.selfId && !m.botName
  const head = startsGroup(prev, m)
  if (isSystem(m)) return h('div', { class: 'system', key: `m-${m.ts}` }, h('span', {}, authorOf(m)), ' ', inlineNodes(parse(m.text.replace(/^<@[^>]+>\s*/, ''), c)[0]?.lines?.[0] ?? []))
  const isParent = m.threadTs === m.ts
  const editing = S.editing?.ts === m.ts
  const actions = h(
    'div',
    { class: 'actions' },
    iconButton('smile', 'Add reaction', (e) => openEmoji(e, m)),
    !inThread ? iconButton('reply', 'Reply in thread', () => openThread(m.threadTs ?? m.ts)) : null,
    iconButton('quote', 'Quote in your reply', () => quoteMessage(m)),
    iconButton('forward', 'Forward', (e) => openForward(m, e.currentTarget)),
    mine && !m.truncated ? iconButton('edit', 'Edit', () => startEdit(m)) : null,
    mine ? iconButton('trash', 'Delete', () => ((S.confirmDelete = m.ts), (S.editing = null), render()), { cls: 'danger' }) : null,
    // A thread's first message copies the whole thread; a reply (or a message alone) only itself.
    // In a thread every message belongs to it (its ts), also when Slack left thread_ts out.
    iconButton('copy', isParent && m.replyCount ? 'Copy thread (all messages and files)' : 'Copy message', (e) =>
      void copyMessage(inThread && !m.threadTs && S.thread?.ts ? { ...m, threadTs: S.thread.ts } : m, Boolean(isParent && m.replyCount), e.currentTarget)
    ),
    iconButton('link', m.threadTs === m.ts && m.replyCount ? 'Copy link to thread' : 'Copy link', (e) => copyLink(archiveUrl(ws()?.url, S.conv?.channel, m.ts, m.threadTs), e.currentTarget)),
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.conv?.channel, m.ts, m.threadTs)))
  )
  const person = (child, cls) =>
    m.user ? h('button', { class: cls, title: 'Profile', onclick: (e) => showProfile(e, m) }, child) : h('span', { class: cls }, child)
  return h(
    'div',
    { class: `msg${head ? ' first' : ''}${S.highlight?.ts === m.ts && Date.now() < S.highlight.until ? ' found' : ''}${m.pending ? ' pending' : ''}${editing ? ' is-editing' : ''}${S.emojiFor === m.ts || S.profile === m.ts ? ' is-open' : ''}`, key: `m-${m.ts}` },
    h('div', { class: 'gutter' }, head ? person(avatar(m.user ?? m.botName, authorOf(m)), 'avatar-btn') : h('span', { class: 'hover-time' }, clock(m.ts))),
    h(
      'div',
      { class: 'content' },
      head ? h('div', { class: 'meta' }, person(authorOf(m), 'author'), h('span', { class: 'time' }, m.pending ? 'sending…' : clock(m.ts))) : null,
      profileCard(m),
      // A thread reply also sent here, as Slack shows it: "replied to a thread: <its start>"; a click opens it.
      !inThread && m.subtype === 'thread_broadcast' && m.threadTs
        ? h(
            'button',
            { class: 'broadcast-of', onclick: () => void openBroadcast(m) },
            h('span', { class: 'muted' }, 'replied to a thread: '),
            h('span', { class: 'broadcast-root' }, m.root ? preview(m.root.text, c, 160) || 'File or attachment' : 'open the thread')
          )
        : null,
      editing
        ? editor()
        : h(
            'div',
            { class: 'text' },
            textOf(m),
            m.edited ? h('span', { class: 'edited' }, ' (edited)') : null,
            m.truncated ? h('span', { class: 'edited' }, ' (shortened here: open in Slack for all of it)') : null
          ),
      m.shares?.length ? h('div', { class: 'cards' }, m.shares.map((x, i) => shareCard(m, x, i))) : null,
      m.cards?.length ? h('div', { class: 'cards' }, m.cards.map(appCard)) : null,
      m.images?.length ? h('div', { class: 'gifs' }, m.images.map((img, i) => inlineImage(img, `img-${m.ts}-${i}`))) : null,
      files(m),
      m.previews?.length ? h('div', { class: 'previews' }, m.previews.map(previewCard)) : null,
      reactions(m),
      emojiPicker(m),
      !inThread && isParent && m.replyCount
        ? h(
            'div',
            { class: 'replies-row' },
            h('button', { class: 'replies', onclick: () => openThread(m.ts) }, `${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}`),
            h('button', { class: 'replies-link', title: 'Copy link to thread', 'aria-label': 'Copy link to thread', onclick: (e) => copyLink(archiveUrl(ws()?.url, S.conv?.channel, m.ts), e.currentTarget) }, icon('link'))
          )
        : null,
      S.confirmDelete === m.ts
        ? h(
            'div',
            { class: 'confirm' },
            h('span', {}, 'Delete this message?'),
            h('button', { class: 'btn ghost', onclick: () => ((S.confirmDelete = null), render()) }, 'Cancel'),
            h('button', { class: 'btn danger', disabled: busy(), onclick: () => remove(m) }, 'Delete')
          )
        : null
    ),
    editing || m.pending ? null : actions
  )
}

function messageList(messages, opts, newFrom = null) {
  const out = []
  let prev = null
  for (const m of messages) {
    if (!prev || !sameDay(prev.ts, m.ts)) out.push(h('div', { class: 'day' }, h('span', {}, dayLabel(m.ts))))
    const isNew = newFrom && m.ts === newFrom
    if (isNew) out.push(h('div', { class: 'new-line', key: 'new-line' }, h('span', {}, opts?.newAbove ? 'New (more above)' : 'New')))
    // After the line, the author shows again, as in Slack.
    out.push(message(m, prev && !isNew && sameDay(prev.ts, m.ts) ? prev : null, opts))
    prev = m
  }
  return out
}

// ---------- formatting: bold, italic, strike, code, link ----------

function fieldEl(field) {
  return root.querySelector(`[data-k="${CSS.escape(field)}"]`)
}

/** The box changed: its Slack text goes to the draft (or the edit), and an emptied box is empty. */
function syncField(field) {
  const el = fieldEl(field)
  const state = holder(field)
  if (!el || !state) return
  if (!el.textContent.replace(/[\u200b\s]/g, '') && !el.querySelector('[data-token], a, code')) el.replaceChildren()
  state.text = serializeRich(el)
  typedHere.add(field)
  if (field === 'edit') keepPlace()
  else keepDrafts(field.slice('compose:'.length))
}

const COMMANDS = { bold: 'bold', italic: 'italic', strike: 'strikeThrough' }

function applyMark(field, kind) {
  const el = fieldEl(field)
  if (!el) return
  el.focus()
  if (kind !== 'quote') wholeWords(el)
  if (kind === 'code') toggleCode(el)
  else if (kind === 'quote') toggleQuote(el)
  else document.execCommand(COMMANDS[kind])
  syncField(field)
  render()
}

/** The selection in `el` as plain positions (the end of the box when it is elsewhere). */
function savedAt(el) {
  const sel = document.getSelection()
  let range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null
  if (!range || !el.contains(range.commonAncestorContainer)) {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  // Plain positions: a live Range would move with the box on the next redraw.
  return { sc: range.startContainer, so: range.startOffset, ec: range.endContainer, eo: range.endOffset }
}

/** A Range back from savedAt; the end of the box when those nodes are gone. */
function rangeAt(el, at) {
  const range = document.createRange()
  try {
    range.setStart(at.sc, at.so)
    range.setEnd(at.ec, at.eo)
  } catch {
    range.selectNodeContents(el)
    range.collapse(false)
  }
  if (!el.contains(range.commonAncestorContainer)) {
    range.selectNodeContents(el)
    range.collapse(false)
  }
  return range
}

/** Opens the small URL field for a link on the selected text (or on the URL itself). */
function startLink(field) {
  const el = fieldEl(field)
  if (!el) return
  S.emojiInto = null
  S.linkFor = { field, at: savedAt(el), url: '' }
  render()
  fieldEl('link-url')?.focus()
}

/** Opens the emoji picker of a message box, remembering where the caret was. */
function startEmoji(e, field) {
  e.stopPropagation()
  const el = fieldEl(field)
  if (!el) return
  if (S.emojiInto?.field === field) return closeEmojiInto()
  S.emojiInto = { field, at: savedAt(el), query: '' }
  S.emojiFor = null
  S.linkFor = null
  render()
  fieldEl(`emoji-into-${field}`)?.focus()
}

function closeEmojiInto() {
  const field = S.emojiInto?.field
  S.emojiInto = null
  render()
  if (field) fieldEl(field)?.focus()
}

/** Puts the emoji where the caret was, as the character (Slack shows it the same). */
function insertEmoji(name) {
  const into = S.emojiInto
  const char = emoji(name)
  if (!into || !char) return
  const el = fieldEl(into.field)
  S.emojiInto = null
  if (!el) return render()
  el.focus()
  const range = rangeAt(el, into.at)
  const sel = document.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  insertPlain(char)
  syncField(into.field)
  render()
}

function emojiIntoPicker(field) {
  if (S.emojiInto?.field !== field) return null
  const names = searchEmoji(S.emojiInto.query.trim().toLowerCase())
  return h(
    'div',
    { class: 'popover emoji-pop emoji-into', onclick: (e) => e.stopPropagation() },
    h('input', {
      class: 'field small',
      key: `emoji-into-${field}`,
      keep: true,
      value: S.emojiInto.query,
      placeholder: 'Search emoji',
      'aria-label': 'Search emoji',
      // A kept field keeps its first handlers: they read the state now.
      oninput: (e) => S.emojiInto && ((S.emojiInto.query = e.target.value), render()),
      onkeydown: (e) => {
        if (e.key === 'Escape') return e.preventDefault(), closeEmojiInto()
        if (e.key !== 'Enter' || !S.emojiInto) return
        e.preventDefault()
        const q = S.emojiInto.query.trim().toLowerCase()
        const best = (q ? null : frequentEmoji(S.emojiUsage)[0]) ?? searchEmoji(q, 1)[0]
        if (best) insertEmoji(best)
      }
    }),
    emojiGrid(S.emojiInto.query.trim(), names, (n) => insertEmoji(n), { onmousedown: (e) => e.preventDefault() })
  )
}

function addLink() {
  const l = S.linkFor
  if (!l) return
  const url = cleanUrl(l.url)
  if (!url) {
    S.error = 'Write a web address (https://…) or an email (mailto:…).'
    return render()
  }
  const el = fieldEl(l.field)
  S.linkFor = null
  if (!el) return render()
  el.focus()
  insertLink(rangeAt(el, l.at), url)
  syncField(l.field)
  render()
}

function cancelLink() {
  const field = S.linkFor?.field
  S.linkFor = null
  render()
  if (field) fieldEl(field)?.focus()
}

/** Slack's shortcuts; true when the key was a format key. Shift or Option+Enter adds a line. */
function formatKey(e, field) {
  if (e.key === 'Enter' && (e.altKey || e.shiftKey) && !e.isComposing) {
    e.preventDefault()
    const el = fieldEl(field)
    if (!(el && leaveQuote(el))) document.execCommand('insertLineBreak')
    syncField(field)
    return true
  }
  const mod = e.metaKey || e.ctrlKey
  if (!mod) return false
  const k = e.key.toLowerCase()
  const kind = !e.shiftKey && k === 'b' ? 'bold' : !e.shiftKey && k === 'i' ? 'italic' : e.shiftKey && k === 'x' ? 'strike' : e.shiftKey && k === 'c' ? 'code' : null
  if (kind) {
    e.preventDefault()
    applyMark(field, kind)
    return true
  }
  if (e.shiftKey && k === 'u') {
    e.preventDefault()
    startLink(field)
    return true
  }
  return false
}

let dragFrom = null

/**
 * Typing in a box: its Slack text goes to the draft, the picker follows, and the Send or Save
 * button follows too, without redrawing the panel.
 */
function typed(el, key) {
  syncField(key)
  updatePick(el, key)
  const has = Boolean(holder(key)?.text.trim())
  if (key === 'edit') {
    const save = el.closest('.editing')?.querySelector('.edit-actions .btn.primary')
    if (save) save.disabled = busy() || !has
  } else {
    const sendBtn = el.closest('.compose-wrap')?.querySelector('.send')
    if (sendBtn) sendBtn.disabled = S.sending || (!has && !attached(key.slice('compose:'.length)).length)
  }
}

/**
 * The rich box: shows formats as they will look in Slack and holds the draft as Slack text.
 * Paste and drop insert plain text only; files go to `onFiles`.
 */
function richField({ key, text, label, placeholder = '', onEnter, onEscape, onFiles }) {
  return h(
    'div',
    {
      class: 'compose-field rich',
      contenteditable: 'true',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': label,
      'data-placeholder': placeholder,
      key,
      keep: true,
      // While an IME composes (Japanese, Chinese, dead keys) nothing runs: compositionend does it.
      oninput: (e) => !e.isComposing && typed(e.currentTarget, key),
      oncompositionend: (e) => typed(e.currentTarget, key),
      // A drag inside the box moves its own text, as the browser does; outside text comes as plain.
      ondragstart: () => (dragFrom = key),
      ondragend: () => (dragFrom = null),
      onkeydown: (e) => {
        if (pickKey(e, key) || formatKey(e, key)) return
        if (e.key === 'Escape' && onEscape) onEscape()
        else if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault()
          void onEnter()
        }
      },
      onkeyup: (e) => (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && updatePick(e.currentTarget, key),
      onclick: (e) => updatePick(e.currentTarget, key),
      onpaste: (e) => {
        e.preventDefault()
        const files = e.clipboardData?.files
        // A pasted screenshot becomes an attachment, as in Slack.
        if (files && files.length && onFiles) return onFiles(files)
        insertPlain(e.clipboardData?.getData('text/plain') ?? '')
      },
      ondrop: (e) => {
        if (hasFiles(e) || dragFrom === key) return
        e.preventDefault()
        const dropped = e.dataTransfer?.getData('text/plain')
        if (!dropped) return
        const at = document.caretRangeFromPoint?.(e.clientX, e.clientY)
        if (at) {
          const sel = document.getSelection()
          sel.removeAllRanges()
          sel.addRange(at)
        }
        insertPlain(dropped)
      },
      onblur: () => closePickLater(key)
    },
    buildRich(text, ctx())
  )
}

function formatBar(field) {
  const tool = (name, label, onclick) =>
    // mousedown: the text field keeps its selection and focus.
    h('button', { class: 'fmt', title: label, 'aria-label': label, onmousedown: (e) => e.preventDefault(), onclick }, icon(name))
  return h(
    'div',
    { class: 'format-bar' },
    tool('bold', 'Bold (Cmd+B)', () => applyMark(field, 'bold')),
    tool('italic', 'Italic (Cmd+I)', () => applyMark(field, 'italic')),
    tool('strike', 'Strikethrough (Cmd+Shift+X)', () => applyMark(field, 'strike')),
    tool('code', 'Code (Cmd+Shift+C)', () => applyMark(field, 'code')),
    tool('quote', 'Quote', () => applyMark(field, 'quote')),
    h('span', { class: 'fmt-sep' }),
    tool('link', 'Link (Cmd+Shift+U)', () => startLink(field)),
    tool('smile', 'Emoji', (e) => startEmoji(e, field)),
    S.linkFor?.field === field
      ? h(
          'span',
          { class: 'link-row' },
          h('input', {
            class: 'field small',
            key: 'link-url',
            keep: true,
            value: S.linkFor.url,
            placeholder: 'https://…',
            'aria-label': 'Link address',
            oninput: (e) => S.linkFor && (S.linkFor.url = e.target.value),
            onkeydown: (e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addLink()
              } else if (e.key === 'Escape') cancelLink()
            }
          }),
          h('button', { class: 'btn primary', onclick: addLink }, 'Add'),
          h('button', { class: 'icon-btn', title: 'Cancel', 'aria-label': 'Cancel link', onclick: cancelLink }, icon('x'))
        )
      : null
  )
}

/** A file in the message box, as Slack shows it: a picture or video as a small square, any other file as a card. A click opens it big. */
function attachmentTile(key, x) {
  const name = x.file.name || 'file'
  const video = x.url && x.file.type.startsWith('video/')
  const remove = h('button', { class: 'tile-x', title: 'Remove', 'aria-label': `Remove ${name}`, disabled: S.sending, onclick: () => dropFile(key, x.id) }, icon('x'))
  if (x.url)
    return h(
      'span',
      { class: 'tile' },
      h(
        'button',
        { class: 'tile-open', key: `att-${x.id}`, title: name, 'aria-label': `Preview ${name}`, onclick: () => openLocal(x, `att-${x.id}`) },
        video ? h('video', { key: `att-v-${x.id}`, keep: true, src: x.url, muted: true, preload: 'metadata', playsinline: true }) : h('img', { src: x.url, alt: '' }),
        video ? h('span', { class: 'tile-play' }, icon('play')) : null
      ),
      remove
    )
  const ext = (name.includes('.') ? name.split('.').pop() : '').slice(0, 6).toUpperCase()
  return h(
    'span',
    { class: 'tile file-card', title: name },
    h('span', { class: 'file-card-icon' }, icon('file')),
    h('span', { class: 'file-card-text' }, h('span', { class: 'file-card-name' }, name), h('span', { class: 'file-card-kind' }, [ext || 'File', fileSize(x.file.size)].join(' · '))),
    remove
  )
}

function fileSize(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function composer(placeholder, extra) {
  const key = draftKey()
  const field = 'compose:' + key
  const d = draft(key)
  const files = attached(key)
  const picker$ = h('input', {
    type: 'file',
    multiple: true,
    class: 'hidden',
    'aria-hidden': 'true',
    onchange: (e) => {
      addFiles(key, e.target.files)
      e.target.value = ''
    }
  })
  return h(
    'div',
    { class: 'composer' },
    files.length
      ? h(
          'div',
          { class: 'attachments' },
          files.map((x) => attachmentTile(key, x))
        )
      : null,
    formatBar(field),
    emojiIntoPicker(field),
    h(
      'div',
      { class: 'compose-wrap' },
      picker(field),
      picker$,
      h('button', { class: 'clip', title: 'Attach files', 'aria-label': 'Attach files', disabled: S.sending, onclick: () => picker$.click() }, icon('clip')),
      richField({ key: field, text: d.text, label: 'Message', placeholder, onEnter: send, onFiles: (f) => addFiles(key, f) }),
      h(
        'button',
        { class: 'send', title: 'Send (Enter)', 'aria-label': 'Send', disabled: S.sending || (!d.text.trim() && !files.length), onclick: send },
        icon('send', S.sending ? 'spin' : '')
      )
    ),
    h('div', { class: 'hint' }, extra ?? null, h('span', { class: 'grow' }), S.sending && files.length ? 'Uploading…' : 'Shift+Enter: new line')
  )
}

// ---------- screens ----------

function connectScreen() {
  const input = h('input', {
    class: 'field',
    type: 'password',
    placeholder: 'xoxp-…',
    key: 'token',
    keep: true,
    value: S.token,
    'aria-label': 'User OAuth Token',
    oninput: (e) => (S.token = e.target.value),
    onkeydown: (e) => e.key === 'Enter' && connect(S.token)
  })
  const step = (n, ...text) => h('li', {}, h('span', { class: 'n' }, String(n)), h('div', {}, text))
  const link = (url, label) => h('a', { href: '#', onclick: (e) => (e.preventDefault(), open(url)) }, label)
  const back = S.workspaces?.length ? h('button', { class: 'back', onclick: () => go({ screen: 'home', team: S.nav.team ?? S.workspaces[0].teamId }) }, icon('back'), h('span', {}, 'Back')) : null
  return page(
    back,
    h(
      'div',
      { class: 'connect' },
      h('h1', {}, S.workspaces?.length ? 'Add a workspace' : 'Connect Slack'),
      h('p', { class: 'lead' }, 'One token per workspace. The plugin checks it with Slack, then keeps it in your keychain (in the plugin\'s own storage when the computer has none).'),
      input,
      h('button', { class: 'btn primary wide', disabled: busy(), onclick: () => connect(S.token) }, busy() ? 'Checking…' : 'Connect'),
      h(
        'ol',
        { class: 'how' },
        step(1, 'Open ', link('https://api.slack.com/apps?new_app=1', 'api.slack.com/apps'), ', choose ', h('b', {}, 'Paste a manifest'), ' and the workspace.'),
        step(
          2,
          'Delete the example, paste the ',
          h(
            'button',
            { class: 'linkish', 'aria-expanded': String(S.manifestOpen), onclick: () => ((S.manifestOpen = !S.manifestOpen), (S.copied = null), render()) },
            'manifest',
            icon('chevron', S.manifestOpen ? 'up' : '')
          ),
          ' and press ',
          h('b', {}, 'Create'),
          '.',
          S.manifestOpen ? manifestBox() : null
        ),
        step(3, 'In ', h('b', {}, 'OAuth & Permissions'), ': ', h('b', {}, 'Install to Workspace'), ', allow, and copy the ', h('b', {}, 'User OAuth Token'), ' (xoxp-).'),
        step(4, 'Paste it above. Do the same for each workspace: ', h('b', {}, 'one app per workspace'), ', or Slack slows reading to one call a minute.'),
        step(
          5,
          h('b', {}, 'For notifications that open the chat'),
          ' on a Mac, run once in a terminal: ',
          h('code', {}, 'brew install vjeantet/tap/alerter'),
          ' (',
          h('code', {}, 'brew upgrade alerter'),
          ' if you have an old one). Allow alerter when macOS asks. Without it, Orca shows its own notification, with its logo, and a click does not open the chat.'
        )
      )
    )
  )
}

function badge(n, mention) {
  if (!n) return null
  return h('span', { class: `badge${mention ? ' hot' : ''}` }, n > 99 ? '99+' : String(n))
}

/** The manifest, with a copy button: the clipboard API when the frame allows it, else select and copy. */
function manifestBox() {
  // Kept across redraws, so a selection (made here or by hand) survives them.
  const text = h('textarea', { class: 'manifest', key: 'manifest', keep: true, readonly: true, rows: 14, spellcheck: 'false', 'aria-label': 'Manifest', value: MANIFEST_TEXT })
  const field = () => root.querySelector('[data-k="manifest"]')
  const copy = async () => {
    let done = false
    try {
      await navigator.clipboard.writeText(MANIFEST_TEXT)
      done = true
    } catch {
      field()?.focus()
      field()?.select()
      try {
        done = document.execCommand('copy')
      } catch {}
    }
    S.copied = done ? 'copied' : 'select'
    render()
    if (!done) {
      field()?.focus()
      field()?.select()
    }
  }
  return h(
    'div',
    { class: 'manifest-box' },
    text,
    h(
      'div',
      { class: 'manifest-actions' },
      S.copied === 'select' ? h('span', { class: 'muted' }, 'Copying is blocked here: the text is selected, press Cmd+C (Ctrl+C).') : null,
      h('button', { class: 'btn primary', onclick: copy }, S.copied === 'copied' ? 'Copied' : 'Copy')
    )
  )
}

function wsMenu() {
  if (!S.menu) return null
  return h(
    'div',
    { class: 'menu', onclick: (e) => e.stopPropagation() },
    // Each workspace: switch to it, and its own bell (as WhatsApp's accounts).
    (S.workspaces ?? []).map((w) =>
      h(
        'div',
        { class: 'item-row' },
        h(
          'button',
          { class: 'item', onclick: () => switchTeam(w.teamId) },
          wsLogo(w),
          h('span', { class: 'grow' }, w.name),
          badge(S.totals[w.teamId]?.unread ?? 0, (S.totals[w.teamId]?.mentions ?? 0) > 0),
          w.teamId === S.nav.team ? icon('check') : null
        ),
        h(
          'button',
          {
            class: `ws-bell${w.muted ? ' on' : ''}`,
            'aria-label': w.muted ? `Turn on notifications for ${w.name}` : `Mute notifications of ${w.name}`,
            'data-tip': w.muted ? 'Turn notifications on' : 'Mute notifications',
            onclick: () => void toggleWsMute(w.teamId)
          },
          icon(w.muted ? 'mute' : 'bell')
        )
      )
    ),
    S.iconsLoaded && !Object.keys(S.teamIcons).length ? h('div', { class: 'menu-note' }, 'No logos: the workspaces have none, or the Slack app lacks the team:read permission.') : null,
    h('div', { class: 'sep' }),
    h('button', { class: 'item', onclick: () => go({ screen: 'add', team: S.nav.team }) }, icon('plus'), h('span', { class: 'grow' }, 'Add workspace')),
    forwardItems(),
    ws() ? h('button', { class: 'item danger', onclick: () => disconnect(S.nav.team) }, icon('x'), h('span', { class: 'grow' }, `Disconnect ${ws().name}`)) : null
  )
}

/** The workspace menu's real forwarding items: log in (or again), other ways, log out. */
function forwardItems() {
  const w = ws()
  if (!w) return null
  if (w.session === 'on') return h('button', { class: 'item', onclick: () => logoutForward(w.teamId) }, icon('forward'), h('span', { class: 'grow' }, 'Log out of forwarding'))
  return [
    h(
      'button',
      { class: 'item', disabled: Boolean(S.login), onclick: () => startLogin(w.teamId) },
      icon('forward'),
      h('span', { class: 'grow' }, w.session === 'expired' ? 'Log in again for real forwarding' : 'Log in to enable real forwarding')
    ),
    h('button', { class: 'item sub', onclick: () => openPaste(w.teamId) }, h('span', { class: 'grow' }, 'Other ways to log in'))
  ]
}

/** A muted workspace sends no desktop notification and counts nothing in Orca's status bar. */
async function toggleWsMute(teamId) {
  const w = S.workspaces?.find((x) => x.teamId === teamId)
  if (!w) return
  const muted = !w.muted
  // The menu stays open: several workspaces can be muted in a row.
  S.workspaces = S.workspaces.map((x) => (x.teamId === teamId ? { ...x, muted } : x))
  render()
  const answer = await run(() => request('ws.mute', { teamId, muted }))
  if (answer) setWorkspaces(answer.workspaces)
  else {
    // Not saved: show what the worker has, not what was clicked.
    S.workspaces = S.workspaces?.map((x) => (x.teamId === teamId ? { ...x, muted: !muted } : x)) ?? null
    render()
  }
}

/** `toRead`: a row of the To read section; its bookmark takes it out. */
function convRow(c, title, unread, toRead = false) {
  const fav = favoritesOf(S.nav.team).includes(c.id)
  const channel = c.kind === 'channel' || c.kind === 'private'
  const muted = channel && mutedOf(S.nav.team).has(c.id)
  // Sibling buttons, the chat, the bell, the bookmark and the star: each one reachable and pressable on its own.
  return h(
    'div',
    { class: `row-wrap${unread ? ' unread' : ''}${muted ? ' muted' : ''}${channel ? ' can-mute' : ''}${toRead ? ' to-read' : ''}` },
    h(
      'button',
      { class: `row${c.kind === 'dm' || c.kind === 'group' ? ' dm' : ''}${unread ? ' unread' : ''}`, key: `c-${c.id}`, onclick: () => openConv(c.id) },
      convIcon(c),
      h('span', { class: 'name' }, title),
      muted ? h('span', { class: 'muted-mark', 'aria-label': 'Muted' }, icon('mute')) : null,
      unread ? badge(unread.count, unread.mention) : null
    ),
    channel
      ? h(
          'button',
          { class: 'mute-btn', key: `mute-${c.id}`, 'aria-label': `${muted ? 'Unmute' : 'Mute'} ${title}`, 'data-tip': muted ? 'Unmute' : 'Mute', onclick: (e) => toggleMute(e, c.id) },
          icon(muted ? 'bell' : 'mute')
        )
      : null,
    // A To read row has its bookmark where the star is; the others offer it on hover.
    toRead
      ? null
      : h(
          'button',
          { class: 'mark-btn', key: `tomark-${c.id}`, 'aria-label': `Mark to read ${title}`, 'data-tip': 'Mark to read', onclick: (e) => (e.stopPropagation(), markToRead(c.id)) },
          icon('bookmark')
        ),
    toRead
      ? h('button', { class: 'star mark on', key: `mark-${c.id}`, title: 'Remove from To read', 'aria-label': `Remove from To read ${title}`, onclick: (e) => unmarkToRead(e, c.id) }, icon('bookmark'))
      : h(
          'button',
          { class: `star${fav ? ' on' : ''}`, key: `star-${c.id}`, title: fav ? 'Remove from favourites' : 'Add to favourites', 'aria-label': `${fav ? 'Remove from favourites' : 'Add to favourites'} ${title}`, onclick: (e) => toggleFavorite(e, c.id) },
          icon('star')
        )
  )
}

function personRow(u) {
  return h('button', { class: 'row dm', key: `u-${u.id}`, onclick: () => openDm(u.id) }, avatar(u.id, u.label, true), h('span', { class: 'name' }, u.label), u.realName && u.realName !== u.label ? h('span', { class: 'row-sub' }, u.realName) : null)
}

/** A row of "New" or "Thread": who and what, when, how many. */
function activityRow(item) {
  const c = ctx()
  const conv = convOf(item.channel)
  const title = conv ? (conv.kind === 'channel' || conv.kind === 'private' ? '#' + conv.name : convTitle(c, conv)) : item.channel
  const who = item.preview.user ? userLabel(c, item.preview.user) : item.preview.botName ?? ''
  const text = preview(item.preview.text, c) || 'File or attachment'
  return h(
    'button',
    { class: `activity${item.mention ? ' hot' : ''}`, key: `a-${item.channel}-${item.threadTs ?? ''}`, onclick: () => openActivity(item, 'home') },
    item.threadTs ? h('span', { class: 'kind' }, icon('thread')) : conv ? convIcon(conv) : h('span', { class: 'kind' }, icon('hash')),
    h(
      'span',
      { class: 'activity-text' },
      h('span', { class: 'activity-title' }, item.threadTs ? `Thread in ${title}` : title, h('span', { class: 'activity-time' }, clock(item.latestTs))),
      h('span', { class: 'activity-preview' }, who && conv?.kind !== 'dm' ? `${who}: ${text}` : text)
    ),
    badge(item.count, item.mention)
  )
}

// ---------- Threads: every thread you are in, newest reply first (as Slack's Threads view) ----------

let threadsSeq = 0
/** Threads deleted here (`team:channel:ts`): Slack's search can still list them for a while. */
const deletedThreads = new Set()

async function openThreads(fresh = false) {
  const teamId = S.nav.team
  if (!teamId) return
  if (S.nav.screen !== 'threads') go({ screen: 'threads', team: teamId })
  const kept = S.threadList?.teamId === teamId ? S.threadList : null
  S.threadList = { teamId, items: kept?.items ?? null, loading: true, error: null }
  render()
  const seq = ++threadsSeq
  try {
    const answer = await request('threads.mine', { teamId, fresh }, { timeoutMs: 120_000 })
    if (seq !== threadsSeq || S.threadList?.teamId !== teamId) return
    showThreads(teamId, answer)
  } catch (e) {
    if (seq !== threadsSeq || S.threadList?.teamId !== teamId) return
    S.threadList = { teamId, items: kept?.items ?? null, loading: false, error: e?.message || 'Threads did not load.' }
  }
  render()
}

/** A threads.mine answer on the list. `stale`: the list kept from before, a new one is loading
 *  (threads.changed brings it), so the refresh button keeps turning. */
function showThreads(teamId, answer) {
  addUsers(teamId, answer.users)
  // Slack was busy part-way: the list may miss some threads (not kept by the worker).
  const items = answer.threads.filter((t) => !deletedThreads.has(`${teamId}:${t.channel}:${t.threadTs}`))
  S.threadList = { teamId, items, loading: Boolean(answer.stale), error: answer.partial ? 'Slack is busy: some threads may be missing. Refresh in a minute.' : null }
}

function threadRow(t) {
  const c = ctx()
  const conv = convOf(t.channel)
  const where = conv
    ? conv.kind === 'channel' || conv.kind === 'private'
      ? '#' + conv.name
      : convTitle(c, conv)
    : t.kind === 'dm'
      ? userLabel(c, t.channelName)
      : t.kind === 'group'
        ? groupTitle(c, t.channelName)
        : '#' + t.channelName
  // The newest reply, so the row says where the thread is now; a list kept from before has only the root.
  const shown = t.last ?? t.root
  const who = shown.user ? userLabel(c, shown.user) : shown.botName ?? ''
  const text = preview(shown.text, c, 200) || 'File or attachment'
  const started = t.last ? preview(t.root.text, c, 200) : ''
  // New replies since you last looked: the same mark the home's Thread section uses.
  const fresh = (S.activity.get(S.nav.team)?.threads ?? []).find((x) => x.channel === t.channel && x.threadTs === t.threadTs)
  return h(
    'button',
    { class: `activity thread-item${fresh ? ' unread' : ''}`, key: `t-${t.channel}-${t.threadTs}`, onclick: () => openActivity({ channel: t.channel, threadTs: t.threadTs, root: t.root }, 'threads') },
    h('span', { class: 'kind' }, icon('thread')),
    h(
      'span',
      { class: 'activity-text' },
      h('span', { class: 'activity-title' }, where, h('span', { class: 'activity-time' }, `${dayLabel(t.latestReply)} ${clock(t.latestReply)}`)),
      h('span', { class: 'activity-preview', ...(started ? { title: `Thread: ${started}` } : {}) }, who ? `${who}: ${text}` : text),
      h(
        'span',
        { class: 'thread-foot' },
        t.replyUsers.map((u) => avatar(u, userLabel(c, u), true)),
        h('span', {}, `${t.replyCount} ${t.replyCount === 1 ? 'reply' : 'replies'}`)
      )
    ),
    fresh ? badge(fresh.count, fresh.mention) : null
  )
}

function threadsScreen() {
  const l = S.threadList
  const head = [
    h('button', { class: 'back', 'aria-label': 'Back', onclick: () => go({ screen: 'home', team: S.nav.team }) }, icon('back')),
    h('span', { class: 'title' }, 'Threads'),
    h('div', { class: 'spacer' }),
    iconButton('refresh', 'Refresh', () => void openThreads(true), { disabled: !!l?.loading, spin: !!l?.loading })
  ]
  const body = []
  if (l?.error) body.push(h('div', { class: 'empty', role: 'status' }, l.error))
  if (!l?.items) {
    if (l?.loading) body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  } else if (!l.items.length) body.push(h('div', { class: 'empty' }, 'No threads with you lately.'))
  else body.push(l.items.map(threadRow))
  return page(head, body)
}

function sectionHead(key, label, iconName, count) {
  const folded = isFolded(key)
  return h(
    'button',
    { class: `section fold${folded ? ' folded' : ''}`, 'aria-expanded': String(!folded), onclick: () => fold(key) },
    h('span', { class: 'caret' }, icon('right')),
    icon(iconName),
    h('span', { class: 'grow' }, label),
    count ? h('span', { class: 'section-count' }, String(count)) : null
  )
}

function homeScreen() {
  const w = ws()
  const t = team()
  const head = [
    h(
      'button',
      { class: 'ws-btn', 'aria-label': 'Switch workspace', onclick: (e) => (e.stopPropagation(), (S.menu = !S.menu), render()) },
      w && S.teamIcons[w.teamId] ? wsLogo(w) : null,
      h('span', { class: 'ws-name' }, w?.name ?? 'Slack'),
      w?.muted ? h('span', { class: 'muted-mark', 'aria-label': 'Notifications muted' }, icon('mute')) : null,
      othersUnread() ? h('span', { class: 'dot', title: 'News in another workspace' }) : null,
      icon('chevron')
    ),
    h('div', { class: 'spacer' }),
    iconButton('search', `Search messages (${MOD}+F)`, openSearch),
    threadsButton(),
    iconButton('compose', 'New message', () => root.querySelector('[data-k="filter"]')?.focus()),
    iconButton('refresh', 'Refresh', () => (loadTeam(true), loadActivity(S.nav.team)), { disabled: busy(), spin: busy() }),
    wsMenu()
  ]
  const body = [
    h(
      'label',
      { class: 'filter' },
      icon('search'),
      h('input', {
        key: 'filter',
        keep: true,
        value: S.query,
        placeholder: 'Search channels and people',
        'aria-label': 'Search',
        oninput: (e) => ((S.query = e.target.value), render()),
        onkeydown: (e) => e.key === 'Escape' && ((S.query = ''), render())
      })
    )
  ]
  if (!t) {
    body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
    return page(head, body)
  }
  const c = ctx()
  const unread = unreadByChannel()
  const { channels, dms } = sections(c, t.convs, S.query, S.activity.get(S.nav.team)?.recent ?? {})
  if (S.query.trim()) {
    const found = people(c, t.convs, S.query)
    if (channels.length) body.push(h('div', { class: 'section' }, 'Channels'), channels.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
    if (dms.length) body.push(h('div', { class: 'section' }, 'Direct messages'), dms.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
    if (found.length) body.push(h('div', { class: 'section' }, 'People'), found.map(personRow))
    if (!channels.length && !dms.length && !found.length) body.push(h('div', { class: 'empty' }, 'No results.'))
    return page(head, body, homeFoot())
  }
  const a = S.activity.get(S.nav.team)
  const readButton = (part) => h('button', { class: 'read-all', title: 'Mark all as read', onclick: () => readAll(part) }, icon('checks'), 'Mark as read')
  const fresh = newConvs()
  // New and Thread fold away too, as Channels does; folded, the head keeps the count.
  const foldHead = (key, label, count, part, hot) =>
    h(
      'div',
      { class: `section with-action${hot ? ' hot' : ''}` },
      h(
        'button',
        { class: `fold-inline${isFolded(key) ? ' folded' : ''}`, 'aria-expanded': String(!isFolded(key)), onclick: () => fold(key) },
        h('span', { class: 'caret' }, icon('right')),
        h('span', {}, label),
        isFolded(key) ? h('span', { class: 'section-count' }, String(count)) : null
      ),
      readButton(part)
    )
  if (fresh.length) body.push(foldHead('new', 'New', fresh.length, 'convs', true), isFolded('new') ? null : fresh.map(activityRow))
  if (a?.threads.length) body.push(foldHead('thread', 'Thread', a.threads.length, 'threads', false), isFolded('thread') ? null : a.threads.map(activityRow))
  // To read sits above Favourites; its conversations leave Favourites, Channels and DMs until opened.
  const marked = new Set(toReadOf(S.nav.team))
  const toRead = [...channels, ...dms].filter((x) => marked.has(x.conv.id))
  if (toRead.length) {
    body.push(sectionHead('toread', 'To read', 'bookmark', 0))
    if (!S.folded.toread) body.push(toRead.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id), true)))
  }
  // Favourites leave their own section and stay on top, as Slack's starred ones.
  // Marked ones join the favourites set only so Channels and DMs leave them out too.
  const favs = new Set([...favoritesOf(S.nav.team), ...marked])
  const starred = [...channels, ...dms].filter((x) => favs.has(x.conv.id) && !marked.has(x.conv.id))
  if (starred.length) {
    body.push(sectionHead('favs', 'Favourites', 'star', 0))
    if (!S.folded.favs) body.push(starred.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
  }
  // Muted channels leave Channels for their own folded section at the bottom.
  const muted = mutedOf(S.nav.team)
  body.push(sectionHead('channels', 'Channels', 'hash', 0))
  if (!S.folded.channels) body.push(channels.filter((x) => !favs.has(x.conv.id) && !muted.has(x.conv.id)).map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
  body.push(sectionHead('dms', 'Direct messages', 'reply', 0))
  if (!S.folded.dms) {
    // As Slack: the most recent DMs, the rest one click away.
    const list = dms.filter((x) => !favs.has(x.conv.id))
    const shown = S.allDms ? list : list.slice(0, DMS_SHOWN)
    body.push(shown.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
    if (list.length > DMS_SHOWN)
      body.push(
        h('button', { class: 'more-dms', onclick: () => ((S.allDms = !S.allDms), render()) }, S.allDms ? 'Show fewer' : `Show ${list.length - DMS_SHOWN} more`)
      )
  }
  const silenced = channels.filter((x) => !favs.has(x.conv.id) && muted.has(x.conv.id))
  if (silenced.length) {
    body.push(sectionHead('muted', 'Muted channels', 'mute', silenced.length))
    if (!isFolded('muted')) body.push(silenced.map((x) => convRow(x.conv, x.title, unread.get(x.conv.id))))
  }
  return page(head, body, homeFoot())
}

function homeFoot() {
  const a = S.activity.get(S.nav.team)
  let text = 'Looking for new messages…'
  if (a?.error) text = `Notifications stopped: ${a.error}`
  else if (a?.checkedAt)
    text = `Checked at ${clock(String(Math.floor(a.checkedAt / 1000)))} · ${a.scanned ?? 0} recent messages`
  return [h('span', { class: `grow${a?.error ? ' bad' : ''}`, title: text }, text)]
}

async function openMembers() {
  const channel = S.nav.channel
  const key = convKey(channel)
  if (S.members?.key !== key) S.members = { key, ids: [], more: false, loaded: false }
  S.memberQuery = ''
  go({ screen: 'members', team: S.nav.team, channel })
  const members = S.members
  const answer = await run(() => request('conv.members', { teamId: S.nav.team, channel }, { timeoutMs: 60_000 }))
  if (!answer || S.members !== members) return
  addUsers(S.nav.team, answer.users)
  members.ids = answer.ids
  members.more = answer.more
  members.loaded = true
  render()
}

function membersScreen() {
  const c = convOf(S.nav.channel)
  const ctxNow = ctx()
  const where = c ? (c.kind === 'channel' || c.kind === 'private' ? '#' + c.name : convTitle(ctxNow, c)) : ''
  const m = S.members
  const people = (m?.ids ?? [])
    .map((id) => ctxNow.users.get(id) ?? { id, label: id, realName: '', title: '', handle: id, bot: false, deleted: false })
    .filter((u) => !u.deleted)
    .filter((u) => !S.memberQuery.trim() || matches(`${u.label} ${u.realName} ${u.handle} ${u.title ?? ''}`, S.memberQuery))
    .sort((a, b) => (a.id === ctxNow.selfId ? -1 : b.id === ctxNow.selfId ? 1 : a.label.localeCompare(b.label)))
  const head = [
    h('button', { class: 'back', 'aria-label': 'Back', onclick: () => go({ screen: 'conv', team: S.nav.team, channel: S.nav.channel }) }, icon('back')),
    h('span', { class: 'title' }, 'Members', h('span', { class: 'sub' }, `${where}${m?.loaded ? ` · ${m.ids.length}${m.more ? '+' : ''}` : ''}`))
  ]
  const body = [
    h(
      'label',
      { class: 'filter' },
      icon('search'),
      h('input', {
        key: 'member-filter',
        keep: true,
        value: S.memberQuery,
        placeholder: 'Search members',
        'aria-label': 'Search members',
        oninput: (e) => ((S.memberQuery = e.target.value), render())
      })
    )
  ]
  if (!m?.loaded) body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  else {
    body.push(
      people.map((u) =>
        h(
          'button',
          { class: 'member', key: `mem-${u.id}`, title: u.id === ctxNow.selfId ? 'Notes to self' : `Message ${u.label}`, onclick: () => openDm(u.id) },
          avatar(u.id, u.label),
          h(
            'span',
            { class: 'member-text' },
            h('span', { class: 'member-name' }, u.label, u.id === ctxNow.selfId ? h('span', { class: 'muted' }, ' (you)') : null),
            u.title || (u.realName && u.realName !== u.label) ? h('span', { class: 'muted' }, u.title || u.realName) : null
          ),
          u.bot ? h('span', { class: 'tag' }, 'app') : null
        )
      )
    )
    if (!people.length) body.push(h('div', { class: 'empty' }, 'No members found.'))
    if (m.more) body.push(h('div', { class: 'empty' }, 'The channel has more than 1,000 members: these are the first 1,000.'))
  }
  return page(head, body)
}

// ---------- search (Cmd+F) ----------

const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Cmd' : 'Ctrl'
let searchTimer = null
let searchSeq = 0
let jumpSeq = 0

function openSearch() {
  if (!S.workspaces?.length || !S.nav.team || S.nav.screen === 'add' || S.lightbox || S.forward) return
  jumpSeq++
  if (S.nav.screen !== 'search') {
    S.search ??= { query: '', asked: '', inFlight: null, per: new Map(), perFor: '', loading: false, error: null }
    S.search.from = S.nav
    go({ screen: 'search', team: S.nav.team })
    void loadAllTeams()
  }
  const field = root.querySelector('[data-k="search-q"]')
  field?.focus()
  field?.select()
}

/** Every workspace's channels and people, for finding chats by name in all of them. One run at a time. */
let loadingAll = null
function loadAllTeams() {
  loadingAll ??= loadTeamsNow().finally(() => (loadingAll = null))
  return loadingAll
}
async function loadTeamsNow() {
  for (const w of S.workspaces ?? []) {
    if (S.teams.has(w.teamId)) continue
    const answer = await request('team.load', { teamId: w.teamId }, { timeoutMs: 90_000 }).catch(() => null)
    if (answer && !S.teams.has(w.teamId) && S.workspaces?.some((x) => x.teamId === w.teamId)) {
      S.teams.set(w.teamId, answer)
      render()
    }
  }
}

/** A workspace's people and chats as lookups, rebuilt only when its data changes (not per key typed). */
const ctxMemo = new Map()
function ctxOf(teamId) {
  const t = S.teams.get(teamId)
  const x = S.extra.get(teamId)
  const hit = ctxMemo.get(teamId)
  if (hit && hit.t === t && hit.x === x) return hit.ctx
  const c = indexTeam(t, x ?? [])
  ctxMemo.set(teamId, { t, x, ctx: c })
  return c
}
const wsName = (teamId) => S.workspaces?.find((w) => w.teamId === teamId)?.name ?? ''

/** Back to the screen Cmd+F was pressed on. */
function closeSearch() {
  clearTimeout(searchTimer)
  // A jump still on its way (loading the other workspace) stops here.
  jumpSeq++
  const from = S.search?.from
  if (from?.team === S.nav.team && from.screen === 'conv' && S.conv?.channel === from.channel) {
    S.scroll = 'bottom'
    go(from)
    void refreshConv(true)
  } else if (from?.team === S.nav.team && from.screen === 'thread' && S.thread) go(from)
  else if (from?.team === S.nav.team && from.screen === 'threads') go(from)
  else go({ screen: 'home', team: S.nav.team })
}

/**
 * Moves to another workspace for a found chat. Its data loads first, the switch happens only if
 * this jump is still the latest (Esc, Cmd+F or another click cancel it). Answers whether it moved.
 */
async function switchTo(teamId, seq) {
  if (!S.workspaces?.some((w) => w.teamId === teamId)) return false
  if (S.nav.team === teamId) return seq === jumpSeq
  if (!S.teams.has(teamId)) {
    // Through run(): the spinner turns meanwhile, and a failure is shown and stops the jump.
    const answer = await run(() => request('team.load', { teamId }, { timeoutMs: 90_000 }))
    if (!answer) return false
    if (S.workspaces?.some((w) => w.teamId === teamId)) S.teams.set(teamId, answer)
  }
  if (seq !== jumpSeq || !S.workspaces?.some((w) => w.teamId === teamId)) return false
  S.conv = null
  S.thread = null
  S.query = ''
  S.nav = { ...S.nav, team: teamId }
  void loadActivity(teamId)
  return true
}

function searchLater() {
  clearTimeout(searchTimer)
  // search.messages is Slack's slow tier (about 20 a minute), shared with the activity poll.
  searchTimer = setTimeout(() => void runSearch(), 500)
}

/** A workspace still to ask: more pages, or its last ask failed (asked again). */
const pageLeft = (r) => !!r && (!!r.error || r.page < Math.min(r.pages, 100))
const anyError = (s) => [...(s.per?.values() ?? [])].some((r) => r.error)

/** Searches the messages of every workspace at once; each has its own Slack limit. */
async function runSearch(more = false) {
  clearTimeout(searchTimer)
  const s = S.search
  if (!s) return
  // "More" and a retry continue the query on screen, not what is typed since.
  const query = more ? s.asked : s.query.trim()
  if (!query) {
    searchSeq++
    Object.assign(s, { asked: '', inFlight: null, per: new Map(), perFor: '', loading: false, error: null })
    return render()
  }
  if (!more && query === s.inFlight) return
  // `perFor`: the query whose results are on screen (a newer one shows its first results early).
  if (!more && query === s.asked && !s.error && s.perFor === s.asked) {
    // Back to the query on screen while another is on its way: that answer must not replace these.
    if (s.inFlight) {
      searchSeq++
      s.loading = false
      s.inFlight = null
      return render()
    }
    // Enter on the same query asks again only the workspaces that failed.
    if (!anyError(s)) return
    more = true
  }
  if (more && s.loading) return
  const teams = (S.workspaces ?? []).map((w) => w.teamId).filter((id) => !more || pageLeft(s.per.get(id)))
  if (!teams.length) return
  const seq = ++searchSeq
  s.loading = true
  s.inFlight = more ? null : query
  s.error = null
  render()
  const per = more ? s.per : new Map()
  // Each workspace's results show as soon as they come, not when the slowest one answers.
  const take = ({ teamId, answer, error }) => {
    const prev = per.get(teamId)
    if (error) {
      // A failed "More results" keeps what that workspace already gave.
      per.set(teamId, { hits: prev?.hits ?? [], total: prev?.total ?? 0, page: prev?.page ?? 0, pages: prev?.pages ?? 0, error })
      return
    }
    addUsers(teamId, answer.users)
    const seen = new Set((prev?.hits ?? []).map((x) => `${x.channel}:${x.ts}`))
    const fresh = answer.hits.filter((x) => !seen.has(`${x.channel}:${x.ts}`)).map((x) => ({ ...x, team: teamId }))
    per.set(teamId, { hits: [...(prev?.hits ?? []), ...fresh], total: answer.total, page: answer.page, pages: answer.pages, error: null })
  }
  const answers = await Promise.all(
    teams.map(async (teamId) => {
      const prev = more ? s.per.get(teamId) : null
      let out
      try {
        out = { teamId, answer: await request('search.run', { teamId, query, page: prev ? prev.page + 1 : 1 }) }
      } catch (error) {
        out = { teamId, error: error?.message || 'Search failed.' }
      }
      if (seq !== searchSeq || S.search !== s) return out
      take(out)
      Object.assign(s, { per, perFor: query })
      render()
      return out
    })
  )
  if (seq !== searchSeq || S.search !== s) return
  if (!more && answers.every((x) => x.error)) s.error = answers[0].error
  Object.assign(s, { per, perFor: query, asked: query, loading: false, inFlight: null })
  render()
  // "More" or a retry clicked while a new query waited for its pause: that query still runs.
  if (more && s.query.trim() && s.query.trim() !== s.asked) searchLater()
}

/** Channels, DMs and people whose name matches, in every workspace: the fast way to a chat. */
function chatMatches(query) {
  if (!query.trim()) return []
  const out = []
  for (const w of S.workspaces ?? []) {
    const t = S.teams.get(w.teamId)
    if (!t) continue
    const c = ctxOf(w.teamId)
    const { channels, dms } = sections(c, t.convs, query, S.activity.get(w.teamId)?.recent ?? {})
    for (const x of [...dms, ...channels]) out.push({ team: w.teamId, kind: 'conv', id: x.conv.id, conv: x.conv, title: x.title, when: x.when })
    for (const u of people(c, t.convs, query, 4)) out.push({ team: w.teamId, kind: 'user', id: u.id, title: u.label, when: -1 })
  }
  return out.sort((a, b) => b.when - a.when).slice(0, 8)
}

async function openFound(item) {
  const seq = ++jumpSeq
  if (!(await switchTo(item.team, seq))) return
  if (item.kind === 'conv') await openConv(item.id)
  else await openDm(item.id)
}

/** Opens a found message where it is: in its chat, or in its thread for a reply, and marks it. */
async function jumpTo(hit) {
  const seq = ++jumpSeq
  if (!(await switchTo(hit.team, seq))) return
  // Still where this jump led: a newer jump, Cmd+F or a back click cancels it.
  const here = (screen) => seq === jumpSeq && S.nav.team === hit.team && S.nav.channel === hit.channel && S.nav.screen === screen
  const mark = (ts, list) => {
    if (!list.some((m) => m.ts === ts)) {
      S.error = 'That message is not loaded here: open it in Slack.'
      return render()
    }
    S.highlight = { ts, until: Date.now() + 3000 }
    S.scroll = { to: ts }
    render()
    setTimeout(() => S.highlight?.ts === ts && Date.now() >= S.highlight.until && ((S.highlight = null), render()), 3100)
  }
  await openConv(hit.channel)
  if (!here('conv') || S.conv?.channel !== hit.channel) return
  if (hit.threadTs && hit.threadTs !== hit.ts) {
    await openThread(hit.threadTs)
    if (here('thread') && S.thread?.ts === hit.threadTs && S.thread.loaded) mark(hit.ts, S.thread.messages)
    return
  }
  // Older pages until the message is in, as Slack scrolls back to it; far back, it opens alone.
  for (let i = 0; i < 20 && !S.conv.messages.some((m) => m.ts === hit.ts) && S.conv.hasMore; i++) {
    const before = S.conv.messages.length
    await loadOlder()
    if (!here('conv') || S.conv?.channel !== hit.channel || S.conv.messages.length === before) return
  }
  if (S.conv.messages.some((m) => m.ts === hit.ts)) mark(hit.ts, S.conv.messages)
  else {
    await openThread(hit.ts)
    if (here('thread') && S.thread?.ts === hit.ts && S.thread.loaded) mark(hit.ts, S.thread.messages)
  }
}

// ---------- notifications ----------

/** The last notification target opened: a click posts it and a returning panel asks for it too. */
let lastTarget = { key: '', at: 0 }

/** The boxes typed in since this frame started ('compose:<key>' or 'edit'). */
const typedHere = new Set()

/** A message being written (text typed in the open message box since the panel opened, files in
 *  it, or an edit): a notification must not take the person away from it. A draft kept from last
 *  time does not count: it stays kept, and the notification's chat opens. An edit kept from last
 *  time, not typed in here, gives way to the notification: it is closed, and no longer kept. */
function writing() {
  if (S.editing && (!S.editing.kept || typedHere.has('edit'))) return true
  if (S.nav.screen !== 'conv' && S.nav.screen !== 'thread') return false
  const key = draftKey()
  return (typedHere.has('compose:' + key) && hasText(S.drafts.get(key)?.text)) || attached(key).length > 0
}

/** Opens what a notification points to: its chat at the message, its thread for a reply, or
 *  (no channel) the workspace's home. Uses the search's jump, so a newer jump cancels it. */
async function openTarget(target) {
  if (!target || typeof target.teamId !== 'string') return
  if (writing()) return
  const key = `${target.teamId}:${target.channel}:${target.ts}:${target.threadTs}`
  if (key === lastTarget.key && Date.now() - lastTarget.at < 5000) return
  // A click while the panel still starts: its workspaces first.
  if (!S.workspaces) await started
  if (!S.workspaces?.some((w) => w.teamId === target.teamId)) return
  lastTarget = { key, at: Date.now() }
  if (S.lightbox) closeLightbox()
  if (S.forward) closeForward()
  if (!target.channel) {
    const seq = ++jumpSeq
    if (!(await switchTo(target.teamId, seq))) return
    S.conv = null
    S.thread = null
    go({ screen: 'home', team: target.teamId })
    return
  }
  if (!target.ts) {
    const seq = ++jumpSeq
    if (await switchTo(target.teamId, seq)) await openConv(target.channel)
    return
  }
  await jumpTo({ team: target.teamId, channel: target.channel, ts: target.ts, threadTs: target.threadTs ?? null })
}

/** A notification shown while no panel could take a click (Orca's own): open its chat now. */
async function openPending() {
  const answer = await request('notify.pending').catch(() => null)
  if (answer?.target) await openTarget(answer.target)
}

function whereOf(hit) {
  const c = ctxOf(hit.team)
  const conv = S.teams.get(hit.team)?.convs.find((x) => x.id === hit.channel)
  if (conv) return conv.kind === 'channel' || conv.kind === 'private' ? '#' + conv.name : convTitle(c, conv)
  if (hit.kind === 'dm') return userLabel(c, hit.channelName)
  if (hit.kind === 'group') return groupTitle(c, hit.channelName)
  return '#' + hit.channelName
}

const many = () => (S.workspaces?.length ?? 0) > 1

function foundRow(item) {
  const conv = item.conv
  const mark =
    item.kind === 'user'
      ? avatar(item.id, item.title, true, item.team)
      : conv.kind === 'dm'
        ? avatar(conv.userId, item.title, true, item.team)
        : h('span', { class: 'kind' }, icon(conv.kind === 'private' ? 'lock' : conv.kind === 'group' ? 'users' : 'hash'))
  const sub = [item.kind === 'user' ? 'Person' : conv.kind === 'dm' ? 'Direct message' : conv.kind === 'group' ? 'Group DM' : 'Channel', many() ? wsName(item.team) : ''].filter(Boolean).join(' · ')
  return h(
    'button',
    { class: 'hit found-chat', key: `f-${item.team}-${item.id}`, onclick: () => void openFound(item) },
    mark,
    h('span', { class: 'hit-text' }, h('span', { class: 'hit-who' }, item.title), h('span', { class: 'hit-where' }, sub))
  )
}

function searchHit(hit) {
  const c = ctxOf(hit.team)
  const who = hit.botName ?? userLabel(c, hit.user)
  const where = hit.threadTs && hit.threadTs !== hit.ts ? `Thread in ${whereOf(hit)}` : whereOf(hit)
  return h(
    'button',
    { class: 'hit', key: `h-${hit.team}-${hit.channel}-${hit.ts}`, onclick: () => jumpTo(hit) },
    avatar(hit.user ?? hit.botName, who, true, hit.team),
    h(
      'span',
      { class: 'hit-text' },
      h(
        'span',
        { class: 'hit-meta' },
        h('span', { class: 'hit-who' }, who),
        h('span', { class: 'hit-where' }, many() ? `${where} · ${wsName(hit.team)}` : where),
        h('span', { class: 'hit-time' }, `${dayLabel(hit.ts)} ${clock(hit.ts)}`)
      ),
      h('span', { class: 'hit-body' }, preview(hit.text, c, 300) || 'File or attachment')
    )
  )
}

function searchScreen() {
  const s = S.search
  const head = [
    h('button', { class: 'back', 'aria-label': 'Close search', onclick: closeSearch }, icon('back')),
    h('input', {
      class: 'field small search-q',
      key: 'search-q',
      keep: true,
      type: 'search',
      value: s.query,
      placeholder: many() ? 'Search all workspaces' : `Search ${ws()?.name ?? 'Slack'}`,
      'aria-label': 'Search messages',
      oninput: (e) => {
        s.query = e.target.value
        // Chats by name show as you type; messages after a pause.
        render()
        searchLater()
      },
      onkeydown: (e) => {
        if (e.key === 'Enter') void runSearch()
        else if (e.key === 'Escape') (e.preventDefault(), closeSearch())
        else if (e.key === 'ArrowDown') (e.preventDefault(), root.querySelector('.hit')?.focus())
      }
    })
  ]
  const body = []
  const chats = chatMatches(s.query)
  if (chats.length) body.push(h('div', { class: 'hit-section' }, 'Chats'), chats.map(foundRow))
  // Only connected workspaces: one disconnected meanwhile leaves no results behind.
  const live = [...(s.per?.entries() ?? [])].filter(([id]) => S.workspaces?.some((w) => w.teamId === id))
  const per = live.map(([, r]) => r)
  const hits = per.flatMap((r) => r.hits).sort((a, b) => cmpTs(b.ts, a.ts))
  const failed = live.filter(([, r]) => r.error).map(([id, r]) => h('div', { class: 'empty', role: 'status' }, `${many() ? wsName(id) + ': ' : ''}${r.error}`))
  const total = per.reduce((n, r) => n + (r.total || 0), 0)
  if (s.error) body.push(h('div', { class: 'empty', role: 'status' }, s.error))
  else if (!s.asked && !s.loading) {
    if (!chats.length)
      body.push(h('div', { class: 'empty' }, `Find a channel or a person by name${many() ? ' in every workspace' : ''}, and search messages. Slack’s filters work too: from:@name, in:#channel, before:, after:.`))
  } else if (s.loading && !hits.length) body.push(h('div', { class: 'hit-section' }, 'Messages'), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), failed)
  else if (!hits.length) {
    // A workspace that could not search is said, not taken for "no messages".
    body.push(h('div', { class: 'empty', role: 'status' }, failed.length ? 'No messages found where the search worked.' : `No messages match “${s.asked}”.`), failed)
    if (failed.length) body.push(h('button', { class: 'older', disabled: s.loading, onclick: () => runSearch(true) }, s.loading ? 'Searching…' : 'Try again'))
  } else {
    body.push(h('div', { class: 'hit-section' }, 'Messages'), h('div', { class: 'hit-count', role: 'status' }, `${total} ${total === 1 ? 'result' : 'results'}`))
    body.push(hits.map(searchHit), failed)
    if (per.some(pageLeft)) body.push(h('button', { class: 'older', disabled: s.loading, onclick: () => runSearch(true) }, s.loading ? 'Loading…' : failed.length ? 'Try again / more results' : 'More results'))
  }
  return page(head, body, null, 'search-body')
}

function convScreen() {
  const c = convOf(S.nav.channel)
  const title = c ? convTitle(ctx(), c) : 'Conversation'
  const conv = S.conv
  const head = [
    h('button', { class: 'back', onclick: () => go({ screen: 'home', team: S.nav.team }) }, icon('back')),
    c ? convIcon(c) : null,
    h('span', { class: 'title' }, title),
    h('div', { class: 'spacer' }),
    iconButton('refresh', 'Refresh', () => refreshConv(), { disabled: busy(), spin: busy() }),
    c ? iconButton('bookmark', 'Mark to read', () => markToRead(c.id)) : null,
    c && c.kind !== 'dm' ? iconButton('users', 'Members', openMembers) : null,
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.nav.channel)))
  ]
  const body = []
  if (!conv?.loaded) body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  else {
    if (conv.hasMore) body.push(h('button', { class: 'older', disabled: busy(), onclick: loadOlder }, 'Load older messages'))
    else body.push(h('div', { class: 'start' }, `This is the start of ${c?.kind === 'dm' ? 'your conversation with ' : ''}${title}.`))
    body.push(messageList(conv.messages, { newAbove: conv.newAbove }, conv.newFrom))
  }
  const placeholder = c && (c.kind === 'channel' || c.kind === 'private') ? `Message #${c.name}` : `Message ${title}`
  return page(head, body, composer(placeholder), 'messages')
}

function threadScreen() {
  const c = convOf(S.nav.channel)
  const title = c ? convTitle(ctx(), c) : 'conversation'
  const thread = S.thread
  const d = draft(draftKey())
  const where = c && (c.kind === 'channel' || c.kind === 'private') ? `#${c.name}` : title
  const head = [
    h('button', { class: 'back', onclick: backToConv }, icon('back')),
    h('span', { class: 'title' }, 'Thread', h('span', { class: 'sub' }, where)),
    h('div', { class: 'spacer' }),
    iconButton('refresh', 'Refresh', () => refreshThread(), { disabled: busy(), spin: busy() }),
    iconButton('link', 'Copy link to thread', (e) => copyLink(archiveUrl(ws()?.url, S.nav.channel, S.nav.thread), e.currentTarget)),
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.nav.channel, S.nav.thread, S.nav.thread)))
  ]
  const body = []
  if (!thread?.loaded) {
    // The thread's first message is known already: it shows while the replies come.
    if (thread?.messages[0]) body.push(message(thread.messages[0], null, { inThread: true }))
    body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  } else {
    const [parent, ...replies] = thread.messages
    if (parent) body.push(message(parent, null, { inThread: true }))
    if (thread.hasMore) body.push(h('div', { class: 'start' }, 'Earlier replies are left out here: open the thread in Slack for all of them.'))
    body.push(h('div', { class: 'divider' }, h('span', {}, replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet')))
    let prev = null
    for (const m of replies) {
      body.push(message(m, prev, { inThread: true }))
      prev = m
    }
  }
  const broadcast = h(
    'label',
    { class: `also${d.broadcast ? ' on' : ''}` },
    h('input', { type: 'checkbox', class: 'also-box', checked: d.broadcast, onchange: (e) => ((d.broadcast = e.target.checked), keepDrafts(draftKey()), render()) }),
    h('span', { class: 'also-check', 'aria-hidden': 'true' }, icon('check')),
    h('span', {}, `Also send to ${where}`)
  )
  return page(head, body, composer('Reply…', broadcast), 'messages')
}

// ---------- render, keeping focus and scroll ----------

const root = document.getElementById('root')
// Focusable, so the panel can take the keyboard without putting it in a field (see the hover below).
root.tabIndex = -1

function autoGrow(el) {
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 180) + 'px'
}

function screen() {
  if (S.workspaces === null) return page(null, [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })])
  if (S.nav.screen === 'add' || !S.workspaces.length) return connectScreen()
  if (S.nav.screen === 'conv' && S.nav.channel) return convScreen()
  if (S.nav.screen === 'thread' && S.thread) return threadScreen()
  if (S.nav.screen === 'members' && S.nav.channel) return membersScreen()
  if (S.nav.screen === 'search' && S.search) return searchScreen()
  if (S.nav.screen === 'threads') return threadsScreen()
  return homeScreen()
}

let lastScreen = ''
/** How many times the page was drawn: a quiet run() draws again only when someone drew meanwhile. */
let renders = 0

/** The screen and an edit in progress, kept when they change (every draw asks). */
let keptNav = ''
let keptEdit = ''
function keepPlace() {
  if (!booted) return
  const nav = JSON.stringify(S.nav)
  if (nav !== keptNav) keepPart(NAV_KEY, S.nav)
  keptNav = nav
  // An edit kept from last time waits for its chat (reopen): not dropped meanwhile.
  if (pendingEdit) return
  const e = S.editing
  // An edit too long to keep whole is not kept, as a draft (keepDrafts).
  const edit = e && S.conv && e.text.length <= TEXT_KEPT ? { key: S.conv.key, thread: S.nav.screen === 'thread' ? S.nav.thread : null, ts: e.ts, text: e.text } : undefined
  const text = JSON.stringify(edit ?? null)
  if (text !== keptEdit) keepPart(EDIT_KEY, edit)
  keptEdit = text
}

function render() {
  renders += 1
  keepPlace()
  const active = document.activeElement
  const key = active && active.dataset ? active.dataset.k : undefined
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null
  // A rich box keeps its nodes across the redraw: keep its caret range too.
  const docSel = document.getSelection()
  // Plain positions, not a Range: a live Range is moved to the removal point when the box moves.
  const r0 = active?.isContentEditable && docSel?.rangeCount && active.contains(docSel.anchorNode) ? docSel.getRangeAt(0) : null
  const richRange = r0 ? { sc: r0.startContainer, so: r0.startOffset, ec: r0.endContainer, eo: r0.endOffset } : null
  const oldBody = root.querySelector('[data-k="body"]')
  const scroll = oldBody?.scrollTop ?? 0
  const fromBottom = oldBody ? oldBody.scrollHeight - oldBody.scrollTop - oldBody.clientHeight : 0
  const where = JSON.stringify(S.nav)
  const same = where === lastScreen
  // Fields marked `keep` survive the redraw on the same screen: the old element takes the new
  // one's place, with the value updated only when it is not the one being typed in.
  const kept = new Map()
  if (same) for (const el of root.querySelectorAll('[data-keep]')) kept.set(el.dataset.k, el)
  const next = screen()
  // Windows over the page (Forward, the image view) are redrawn with it, their fields kept too.
  const layers = [next, forwardModal(), pasteModal(), lightbox()].filter(Boolean)
  for (const fresh of layers.flatMap((l) => [...l.querySelectorAll('[data-keep]')])) {
    const old = kept.get(fresh.dataset.k)
    if (!old || old.tagName !== fresh.tagName) continue
    if (old !== active && old.value !== fresh.value) old.value = fresh.value
    old.disabled = fresh.disabled
    fresh.replaceWith(old)
  }
  root.replaceChildren(...layers)
  if (layers.length > 1) next.inert = true
  if (tooltip.classList.contains('on')) showTip(root.querySelector('[data-tip]:hover') ?? root.querySelector('[data-tip]:focus-visible'))

  for (const el of root.querySelectorAll('textarea')) autoGrow(el)
  const body = root.querySelector('[data-k="body"]')
  if (body) {
    const chat = S.nav.screen === 'conv' || S.nav.screen === 'thread'
    const target = S.scroll?.to ? body.querySelector(`[data-k="m-${CSS.escape(S.scroll.to)}"]`) : null
    if (target) {
      target.scrollIntoView({ block: 'center' })
      S.scroll = null
    } else if (S.scroll?.to) {
      // Not on screen: only while the list is still coming; once it is in, the ask is dropped.
      const loaded = S.nav.screen === 'thread' ? S.thread?.loaded : S.conv?.loaded
      if (loaded) S.scroll = null
      if (same) body.scrollTop = scroll
    } else if (S.scroll === 'older' && same) body.scrollTop = body.scrollHeight - body.clientHeight - fromBottom
    else if (chat && (S.scroll === 'bottom' || !same || fromBottom < 40)) body.scrollTop = body.scrollHeight
    else if (same) body.scrollTop = scroll
    // Keep asking for the bottom until the messages are in.
    if (S.scroll === 'older' || (S.scroll === 'bottom' && (S.nav.screen === 'thread' ? S.thread?.loaded : S.conv?.loaded))) S.scroll = null
  }
  lastScreen = where
  paintAudio()
  // Moving the kept box resets its caret even when it keeps the focus: put the range back.
  if (richRange && richRange.sc.isConnected && richRange.ec.isConnected) {
    const box = (richRange.sc.nodeType === 1 ? richRange.sc : richRange.sc.parentElement)?.closest('[contenteditable]')
    if (box && document.activeElement !== box) box.focus()
    try {
      const r = document.createRange()
      r.setStart(richRange.sc, richRange.so)
      r.setEnd(richRange.ec, richRange.eo)
      docSel.removeAllRanges()
      docSel.addRange(r)
    } catch {}
  }
  if (key && document.activeElement !== active) {
    const again = root.querySelector(`[data-k="${CSS.escape(key)}"]`)
    if (again && !again.disabled) {
      again.focus()
      if (sel && 'setSelectionRange' in again) {
        try {
          again.setSelectionRange(sel[0], sel[1])
        } catch {}
      }

    }
  }
}

// Drag a screenshot or a file onto a chat: it becomes an attachment, as the paperclip does.
// One fixed overlay outside the redrawn tree, shown by a class: redraws during the drag (polls,
// events) replace the nodes under the pointer and would break any enter/leave counting.
const inChat = () => (S.nav.screen === 'conv' || S.nav.screen === 'thread') && !S.lightbox
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
const dropZone = h('div', { class: 'drop-zone', 'aria-hidden': 'true' }, icon('clip'), h('span', {}, 'Drop to attach'))
document.body.append(dropZone)
let dragTimer = null
const showDrop = (on) => {
  document.body.classList.toggle('dragging', on)
  clearTimeout(dragTimer)
  // dragover comes every ~50 ms while a file is over the panel; when it stops, so does the overlay.
  if (on) dragTimer = setTimeout(() => showDrop(false), 150)
}
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return
  // Always: without it the frame would open the dropped file instead.
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = inChat() ? 'copy' : 'none'
  showDrop(inChat())
})
document.addEventListener('dragend', () => showDrop(false))
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  showDrop(false)
  if (!inChat()) return
  const files = e.dataTransfer?.files
  if (files && files.length) addFiles(draftKey(), files)
  root.querySelector(`[data-k="${CSS.escape('compose:' + draftKey())}"]`)?.focus()
})

// "Who reacted": one tooltip outside the redrawn and scrolling tree, placed over the hovered
// chip from its rect, below it when there is no room above, and kept inside the panel.
const tooltip = h('div', { class: 'tooltip', role: 'tooltip', 'aria-hidden': 'true' }, h('span', { class: 'tip-emoji' }), h('span', { class: 'tip-text' }))
document.body.append(tooltip)

function showTip(chip) {
  if (!chip?.dataset?.tip || !chip.isConnected) return hideTip()
  tooltip.querySelector('.tip-emoji').textContent = chip.dataset.tipEmoji ?? ''
  tooltip.querySelector('.tip-text').textContent = chip.dataset.tip
  tooltip.classList.add('on')
  // Measured at the left edge, so its width is not squeezed by where it was last time.
  tooltip.style.left = '0px'
  const r = chip.getBoundingClientRect()
  const t = tooltip.getBoundingClientRect()
  const gap = 6
  const top = r.top - t.height - gap >= 4 ? r.top - t.height - gap : r.bottom + gap
  const left = Math.min(Math.max(4, r.left), window.innerWidth - t.width - 4)
  tooltip.style.top = `${Math.max(4, top)}px`
  tooltip.style.left = `${Math.max(4, left)}px`
}

function hideTip() {
  tooltip.classList.remove('on')
}

document.addEventListener('mouseover', (e) => {
  const chip = e.target.closest?.('[data-tip]')
  if (chip) showTip(chip)
  else hideTip()
})
document.addEventListener('focusin', (e) => (e.target.closest?.('[data-tip]') ? showTip(e.target.closest('[data-tip]')) : hideTip()))
document.addEventListener('focusout', hideTip)
// The pointer left the panel straight from a chip, or the window lost focus.
document.addEventListener('mouseout', (e) => !e.relatedTarget && hideTip())
window.addEventListener('blur', hideTip)
document.addEventListener('scroll', hideTip, true)

// Esc closes the full-screen image.
document.addEventListener('keydown', (e) => {
  // Cmd+F (Ctrl+F): search the workspace, from any screen; again on the search screen selects the query.
  // On a Mac only Cmd: Ctrl+F there moves the caret one character, as in every text field.
  const mod = MOD === 'Cmd' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (mod && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF')) {
    e.preventDefault()
    return openSearch()
  }
  if (S.nav.screen === 'search' && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.classList?.contains('hit')) {
    e.preventDefault()
    const all = [...root.querySelectorAll('.hit')]
    const next = all[all.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) next.focus()
    else if (e.key === 'ArrowUp') root.querySelector('[data-k="search-q"]')?.focus()
    return
  }
  if (S.nav.screen === 'search' && e.key === 'Escape' && !S.lightbox && !S.forward && e.target?.dataset?.k !== 'search-q') return closeSearch()
  if (e.key === 'Escape' && S.lightbox) closeLightbox()
  else if (e.key === 'Escape' && S.paste) (S.paste = null), render()
  else if (e.key === 'Escape' && S.forward) closeForward()
})

// The panel takes the keyboard when the pointer rests on it, so Cmd+F works without a click first.
// Only when Orca has the keyboard elsewhere: inside the panel, the focus stays where it is.
let hoverTimer = null
document.documentElement.addEventListener('pointerenter', () => {
  clearTimeout(hoverTimer)
  hoverTimer = setTimeout(() => {
    if (document.hasFocus()) return
    window.focus()
    // window.focus() gives the keyboard back to the last focused element: never a message box, or
    // keys typed in Orca's terminal while the pointer sits here would land in it (and Enter sends).
    const a = document.activeElement
    if (a && a !== root && (a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT')) a.blur()
    if (document.activeElement === document.body || document.activeElement === null) root.focus({ preventScroll: true })
  }, 300)
})
document.documentElement.addEventListener('pointerleave', () => clearTimeout(hoverTimer))

// A click anywhere else closes the workspace menu, the profile card and the emoji picker.
document.addEventListener('click', () => {
  if (S.menu || S.profile || S.emojiFor || S.emojiInto) {
    S.menu = false
    S.profile = null
    S.emojiFor = null
    S.emojiInto = null
    render()
  }
})

// ---------- live updates ----------

let polling = false
setInterval(async () => {
  if (polling || document.visibilityState !== 'visible' || S.pending || S.editing || Date.now() < pollPausedUntil) return
  polling = true
  try {
    if (S.nav.screen === 'thread' && S.thread?.loaded) await refreshThread(true, true)
    else if (S.nav.screen === 'conv' && S.conv?.loaded) await refreshConv(true)
  } finally {
    polling = false
  }
}, POLL_MS)

document.addEventListener('visibilitychange', () => {
  sendFocus()
  if (document.visibilityState === 'visible') void openPending()
  // Back in sight: what is on screen now counts as read.
  if (document.visibilityState === 'visible' && S.nav.screen === 'conv' && S.conv?.loaded) markConvRead(S.conv)
})

orca.plugin.on('activity.changed', ({ activity, totals }) => {
  // `recent` comes only when it changed: keep the one we have.
  S.activity.set(activity.teamId, activity.recent ? activity : { ...activity, recent: S.activity.get(activity.teamId)?.recent ?? {} })
  S.totals = totals
  // The open conversation is being read: its new messages are not "new" for you.
  if (S.nav.screen === 'conv' && S.conv?.loaded && activity.teamId === S.nav.team && activity.convs.some((x) => x.channel === S.nav.channel)) {
    void refreshConv(true)
  }
  render()
})

// A fresher channel and people list than the cached one the panel got first.
orca.plugin.on('team.changed', async ({ teamId }) => {
  if (!S.workspaces?.some((w) => w.teamId === teamId)) return
  const team = await request('team.load', { teamId }, { timeoutMs: 90_000 }).catch(() => null)
  if (!team || !S.workspaces?.some((w) => w.teamId === teamId)) return
  forgetChangedAvatars(teamId, S.teams.get(teamId), team)
  S.teams.set(teamId, team)
  render()
})

// The Threads list loaded after an answer from the kept copy: show it, if that list is still open.
orca.plugin.on('threads.changed', async ({ teamId, error }) => {
  if (S.threadList?.teamId !== teamId || !S.threadList.loading) return
  // This answer replaces one still on its way (the kept list may come after this event); a load
  // started meanwhile (Refresh) wins over it.
  const seq = ++threadsSeq
  if (error) {
    S.threadList = { ...S.threadList, loading: false, error }
    return render()
  }
  const answer = await request('threads.mine', { teamId, kept: true }, { timeoutMs: 120_000 }).catch(() => null)
  if (seq !== threadsSeq || S.threadList?.teamId !== teamId) return
  if (answer) showThreads(teamId, answer)
  else S.threadList = { ...S.threadList, loading: false }
  render()
})

// A native notification was clicked: Orca is in front, go to that chat.
orca.plugin.on('notify.open', async ({ target }) => {
  await openTarget(target)
  // The worker also keeps it for a panel that was not open: take it, so the next return to the
  // panel does not open it again.
  void request('notify.pending').catch(() => undefined)
})

// A forwarding login ended (the list with the session follows as ws.changed).
orca.plugin.on('session.state', ({ teamId, state, error }) => {
  if (S.login?.teamId === teamId) S.login = null
  if (state === 'done') showLoginNote(teamId)
  else if (state === 'failed') S.error = error ?? 'The login failed.'
  render()
})

orca.plugin.on('ws.changed', ({ workspaces }) => {
  for (const id of S.teams.keys()) if (!workspaces.some((w) => w.teamId === id)) S.teams.delete(id)
  for (const id of ctxMemo.keys()) if (!workspaces.some((w) => w.teamId === id)) ctxMemo.delete(id)
  for (const key of threadCache.keys()) if (!workspaces.some((w) => key.startsWith(`${w.teamId}:`))) dropCachedThread(key)
  setWorkspaces(workspaces)
  // "Real forwarding is on" goes once the session is not on any more.
  if (S.loginNote && workspaces.find((w) => w.teamId === S.loginNote.teamId)?.session !== 'on') S.loginNote = null
  // A workspace connected now gets its emoji analysis too.
  void seedEmojiUsage()
})

// Another panel wrote in the open conversation: show it now instead of at the next poll.
orca.plugin.on('conv.touched', ({ teamId, channel }) => {
  if (teamId !== S.nav.team || channel !== S.nav.channel) return
  if (S.nav.screen === 'thread') void refreshThread(true)
  else if (S.nav.screen === 'conv') void refreshConv(true)
})

/** The kept state first (the skeleton shows meanwhile), then the workspaces and the kept screen. */
async function start() {
  // Registered first: the stored parts may come in late (slow or failed read; keep.js tries again).
  onKeptLate(mergeLate)
  await loadKept()
  S.nav = loadNav()
  S.speed = loadSpeed()
  S.folded = loadFolded()
  addKeptDrafts()
  const edit = kept(EDIT_KEY)
  if (edit && typeof edit.key === 'string' && typeof edit.ts === 'string' && typeof edit.text === 'string') pendingEdit = edit
  keptNav = JSON.stringify(S.nav)
  keptEdit = JSON.stringify(pendingEdit ?? null)
  booted = true
  // Read in time (or late but before this ran): the reads above had them, nothing to merge.
  if (keptLoaded()) merged = true
  await loadWorkspaces()
  // No workspace list, so no reopen(): the kept edit is not held back for ever.
  if (!S.workspaces) pendingEdit = null
}

/** Kept drafts go in where nothing was typed here (a draft typed, emptied or sent here wins), but
 *  not those of a workspace that was removed. The keys taken. */
function addKeptDrafts() {
  const teams = S.workspaces && new Set(S.workspaces.map((w) => w.teamId))
  const drafts = new Map()
  for (const [key, d] of loadDrafts()) {
    if (typedHere.has('compose:' + key) || (teams && !teams.has(key.split(':')[0]))) continue
    drafts.set(key, d)
  }
  const taken = [...drafts.keys()]
  // Older than what was typed here: first, so they go first past the limits.
  for (const [key, d] of S.drafts) if (!drafts.has(key)) drafts.set(key, d)
  S.drafts = drafts
  return taken
}

/**
 * The stored parts came in after the start went on without them (keep.js calls this once, in the
 * same task, so no key or click comes between): merged with what changed meanwhile, and only then
 * written. Drafts: the stored ones are added. The other parts: changed here, this value wins; else
 * the stored one (speed, folds) is taken.
 */
function mergeLate() {
  // Before start() read the kept state: start() sees them in and has nothing to merge.
  if (merged || !booted) return
  merged = true
  for (const key of addKeptDrafts()) {
    // An open box shows the stored draft: drawn again, not kept as it was.
    fieldEl('compose:' + key)?.removeAttribute('data-keep')
  }
  if (!held.has(SPEED_KEY)) {
    S.speed = loadSpeed()
    audioEl.defaultPlaybackRate = S.speed
    audioEl.playbackRate = S.speed
  }
  if (!held.has(FOLD_KEY)) S.folded = loadFolded()
  held.delete(DRAFTS_KEY)
  for (const [part, value] of held) keep(part, value)
  held.clear()
  keepDrafts()
  render()
}

render()
const started = start()
void started.then(() => {
  void seedEmojiUsage()
  void openPending()
})
void loadFavorites()
void loadToRead()
void loadOffered().then(() => render())
void loadEmojiUsage().then(() => render())
// Favourites, To read or emoji counts changed in another panel.
try {
  orca.storage.onDidChange?.(({ key }) => {
    if (key === FAV_KEY) void loadFavorites()
    if (key === TOREAD_KEY) void loadToRead()
    if (key === OFFER_KEY) void loadOffered().then(() => render())
    if (key === EMOJI_KEY) void loadEmojiUsage().then(() => render())
  })
} catch {}

// Hold a vowel for its Italian accent (à è ì ò ù, then é), in every text box.
installAccents()
