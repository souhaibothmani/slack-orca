// The Slack panel: plain DOM in Orca's sandboxed frame. It talks only to the plugin's own worker
// (`orca.plugin.request` / `orca.plugin.on`), which is the part that calls Slack.
// Screens: Connect -> Conversations -> Conversation -> Thread, with a back button.
import {
  archiveUrl,
  clock,
  cmpTs,
  convTitle,
  dayLabel,
  decode,
  emoji,
  encode,
  indexTeam,
  isSystem,
  mentionAt,
  mergeLatest,
  parse,
  prependOlder,
  safeUrl,
  sameDay,
  sections,
  startsGroup,
  suggest,
  uniqueLabel,
  userLabel
} from './logic.js'

const orca = window.orca
const NAV_KEY = 'slack.nav'
const recentKey = (team) => `slack.recent.${team}`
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
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'
}

function icon(name, cls) {
  const span = document.createElement('span')
  span.innerHTML = `<svg viewBox="0 0 24 24"${cls ? ` class="${cls}"` : ''}>${ICONS[name]}</svg>`
  return span.firstChild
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

function loadNav() {
  try {
    const nav = JSON.parse(localStorage.getItem(NAV_KEY) || 'null')
    if (nav && typeof nav.team === 'string') {
      // A thread is not restored: reopen on its conversation.
      if (nav.screen === 'thread' || nav.screen === 'conv') return { screen: 'conv', team: nav.team, channel: nav.channel }
      return { screen: 'home', team: nav.team }
    }
  } catch {}
  return { screen: 'home', team: null }
}

const S = {
  /** null until ws.list answers. */
  workspaces: null,
  nav: loadNav(),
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
  menu: false,
  pending: 0,
  error: null,
  sending: false,
  /** Scroll asks for the next render: 'bottom' or 'older' (keep the distance from the bottom). */
  scroll: null
}

const busy = () => S.pending > 0
const team = () => S.teams.get(S.nav.team) ?? null
const ws = () => S.workspaces?.find((w) => w.teamId === S.nav.team) ?? null
const ctx = () => indexTeam(team(), S.extra.get(S.nav.team) ?? [])
const convOf = (id) => team()?.convs.find((c) => c.id === id) ?? null

function go(nav) {
  S.nav = nav
  S.menu = false
  S.pick = null
  S.editing = null
  S.confirmDelete = null
  try {
    localStorage.setItem(NAV_KEY, JSON.stringify(nav))
  } catch {}
  render()
}

// ---------- worker calls ----------

let lastCode
let pollPausedUntil = 0
async function run(work, quiet = false) {
  S.pending += 1
  if (!quiet) S.error = null
  lastCode = undefined
  render()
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
    render()
  }
}

const request = (name, input, options) => orca.plugin.request(name, input, options)

function addUsers(teamId, users) {
  if (!users?.length) return
  const had = S.extra.get(teamId) ?? []
  const ids = new Set(had.map((u) => u.id))
  S.extra.set(teamId, [...had, ...users.filter((u) => !ids.has(u.id))])
}

async function loadTeam(fresh = false, quiet = false) {
  const teamId = S.nav.team
  if (!teamId) return
  const answer = await run(() => request('team.load', { teamId, fresh }, { timeoutMs: 90_000 }), quiet)
  if (answer) S.teams.set(teamId, answer)
  render()
}

async function loadWorkspaces() {
  const answer = await run(() => request('ws.list'))
  if (!answer) return
  setWorkspaces(answer.workspaces, true)
}

/** `startup`: reopen the conversation saved in the nav. Later calls (another panel added or removed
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
  render()
  if (S.nav.team && !S.teams.has(S.nav.team)) void loadTeam()
  if (startup && S.nav.screen === 'conv') void openConv(S.nav.channel)
}

async function connect(token) {
  const answer = await run(() => request('ws.connect', { token }))
  if (!answer) return
  S.token = ''
  S.workspaces = answer.workspaces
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
}

// ---------- conversations ----------

const convKey = (channel) => `${S.nav.team}:${channel}`

function remember(channel) {
  try {
    const key = recentKey(S.nav.team)
    const list = JSON.parse(localStorage.getItem(key) || '[]').filter((id) => id !== channel)
    localStorage.setItem(key, JSON.stringify([channel, ...list].slice(0, 6)))
  } catch {}
}

function recent() {
  try {
    return JSON.parse(localStorage.getItem(recentKey(S.nav.team)) || '[]')
  } catch {
    return []
  }
}

async function openConv(channel) {
  remember(channel)
  const key = convKey(channel)
  if (S.conv?.key !== key) S.conv = { key, channel, messages: [], hasMore: false, loaded: false }
  S.thread = null
  S.scroll = 'bottom'
  go({ screen: 'conv', team: S.nav.team, channel })
  await refreshConv()
}

/** The newest page; also the poll. Quiet: a failed poll does not cover the screen with errors. */
/**
 * One refresh at a time: a call while one runs asks for one more run after it, so two answers
 * never land out of order (a send, its `conv.touched` and a poll can all ask at once).
 */
function single(work) {
  let running = null
  /** null: no run asked meanwhile; else whether every caller asked to be quiet. */
  let again = null
  return (quiet = false) => {
    if (running) {
      again = again === null ? quiet : again && quiet
      return running
    }
    running = (async () => {
      try {
        let next = quiet
        do {
          again = null
          await work(next)
          next = again
        } while (next !== null)
      } finally {
        running = null
      }
    })()
    return running
  }
}

const refreshConv = single(async (quiet = false) => {
  const conv = S.conv
  if (!conv) return
  const [teamId, channel] = conv.key.split(':')
  const answer = await run(() => request('history.load', { teamId, channel }), quiet)
  if (!answer || S.conv !== conv) return
  addUsers(teamId, answer.users)
  const merged = conv.loaded ? mergeLatest(conv.messages, answer.messages, answer.hasMore) : { messages: answer.messages, reset: true }
  conv.messages = merged.messages
  if (merged.reset) {
    conv.hasMore = answer.hasMore
    // The list was replaced: a scroll position into the old one means nothing.
    if (conv.loaded) S.scroll = 'bottom'
  }
  conv.loaded = true
  render()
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
  S.scroll = 'older'
  render()
}

async function openThread(ts) {
  const conv = S.conv
  if (!conv) return
  S.thread = { key: `${conv.key}:${ts}`, ts, messages: [], loaded: false }
  S.scroll = 'bottom'
  go({ screen: 'thread', team: S.nav.team, channel: conv.channel, thread: ts })
  await refreshThread()
}

const refreshThread = single(async (quiet = false) => {
  const thread = S.thread
  if (!thread) return
  const [teamId, channel, ts] = thread.key.split(':')
  const answer = await run(() => request('thread.load', { teamId, channel, ts }), quiet)
  if (!answer || S.thread !== thread) return
  addUsers(teamId, answer.users)
  thread.messages = answer.messages
  thread.loaded = true
  render()
})

function backToConv() {
  S.thread = null
  S.scroll = 'bottom'
  go({ screen: 'conv', team: S.nav.team, channel: S.nav.channel })
  void refreshConv(true)
}

// ---------- writing ----------

const draftKey = () => (S.nav.screen === 'thread' ? `${S.thread?.key}` : `${S.conv?.key}`)

function draft(key) {
  let d = S.drafts.get(key)
  if (!d) S.drafts.set(key, (d = { text: '', tokens: [], broadcast: false }))
  return d
}

async function send() {
  const key = draftKey()
  const d = draft(key)
  if (!d.text.trim() || S.sending) return
  const [teamId, channel, threadTs] = key.split(':')
  const text = encode(d.text, d.tokens)
  const sent = d.text
  S.sending = true
  try {
    const answer = await run(() =>
      request('message.send', { teamId, channel, text, ...(threadTs ? { threadTs, broadcast: d.broadcast } : {}) })
    )
    if (!answer) return
    // Cleared only now: a failed send keeps what was typed.
    if (d.text === sent) {
      d.text = ''
      d.tokens = []
      // As in Slack, "Also send to" applies to one reply.
      d.broadcast = false
      const field = document.querySelector(`[data-k="${CSS.escape('compose:' + key)}"]`)
      if (field) field.value = ''
    }
    S.scroll = 'bottom'
    if (threadTs) await refreshThread(true)
    else await refreshConv(true)
  } finally {
    S.sending = false
    render()
  }
}

function startEdit(m) {
  const { text, tokens } = decode(m.text, ctx())
  S.editing = { ts: m.ts, text, tokens }
  S.confirmDelete = null
  render()
  const field = document.querySelector('[data-k="edit"]')
  if (field) {
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }
}

async function saveEdit() {
  const e = S.editing
  if (!e || !e.text.trim()) return
  const [teamId, channel] = S.conv.key.split(':')
  const answer = await run(() => request('message.edit', { teamId, channel, ts: e.ts, text: encode(e.text, e.tokens) }))
  if (!answer) return
  S.editing = null
  if (S.nav.screen === 'thread') await refreshThread(true)
  else await refreshConv(true)
}

async function remove(m) {
  const [teamId, channel] = S.conv.key.split(':')
  const answer = await run(() => request('message.delete', { teamId, channel, ts: m.ts }))
  S.confirmDelete = null
  if (!answer) return render()
  if (S.nav.screen === 'thread') {
    if (m.ts === S.thread?.ts) return backToConv()
    await refreshThread(true)
  } else await refreshConv(true)
}

// ---------- the @ / # picker ----------

/** Text field state: the composer draft, or the message being edited. */
function holder(field) {
  return field === 'edit' ? S.editing : draft(field.slice('compose:'.length))
}

function updatePick(el, field) {
  const at = mentionAt(el.value, el.selectionStart ?? el.value.length)
  const t = team()
  if (!at || !t) {
    if (S.pick) {
      S.pick = null
      render()
    }
    return
  }
  const items = suggest(ctx(), t.convs, at.trigger, at.query)
  S.pick = items.length ? { field, items, index: 0, start: at.start } : null
  render()
}

function choose(item) {
  const pick = S.pick
  if (!pick) return
  const el = document.querySelector(`[data-k="${CSS.escape(pick.field)}"]`)
  const state = holder(pick.field)
  if (!el || !state) return
  const label = uniqueLabel(state.tokens, item, ctx())
  const caret = el.selectionStart ?? el.value.length
  const value = el.value.slice(0, pick.start) + label + ' ' + el.value.slice(caret)
  el.value = value
  state.text = value
  if (!state.tokens.some((x) => x.label === label)) state.tokens.push({ label, token: item.token })
  const at = pick.start + label.length + 1
  S.pick = null
  render()
  el.focus()
  el.setSelectionRange(at, at)
  autoGrow(el)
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
    h('button', { class: 'icon-btn', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => ((S.error = null), render()) }, icon('x'))
  )
}

function iconButton(name, label, onclick, opts = {}) {
  return h('button', { class: `icon-btn${opts.cls ? ' ' + opts.cls : ''}`, title: label, 'aria-label': label, disabled: opts.disabled, onclick }, icon(name, opts.spin ? 'spin' : ''))
}

function open(url) {
  if (url && safeUrl(url)) void orca.shell?.openExternal(url)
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

function avatar(id, name, small = false) {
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
    if (n.t === 'link') return h('a', { href: '#', title: n.url, onclick: (e) => (e.preventDefault(), open(n.url)) }, n.label)
    return ''
  })
}

function textOf(m) {
  const blocks = parse(m.text, ctx())
  return blocks.map((b) => {
    if (b.t === 'pre') return h('pre', {}, b.v)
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
    m.reactions.map((r) => h('span', { class: `reaction${r.mine ? ' mine' : ''}`, title: `:${r.name}:` }, emoji(r.name) ?? `:${r.name}:`, ' ', String(r.count)))
  )
}

function files(m) {
  if (!m.files.length) return null
  return h(
    'div',
    { class: 'files' },
    m.files.map((f) => h('button', { class: 'file', disabled: !f.url, title: f.url ? 'Open in Slack' : '', onclick: () => open(f.url) }, icon('file'), h('span', {}, f.name)))
  )
}

function editor() {
  const e = S.editing
  return h(
    'div',
    { class: 'editing' },
    h('div', { class: 'compose-wrap' }, picker('edit'),
      h('textarea', {
        class: 'compose-field',
        key: 'edit',
        keep: true,
        rows: 1,
        value: e.text,
        'aria-label': 'Edit message',
        oninput: (ev) => {
          e.text = ev.target.value
          autoGrow(ev.target)
          updatePick(ev.target, 'edit')
        },
        onkeydown: (ev) => {
          if (pickKey(ev, 'edit')) return
          if (ev.key === 'Escape') {
            S.editing = null
            render()
          } else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
            ev.preventDefault()
            void saveEdit()
          }
        },
        onblur: () => closePickLater('edit')
      })
    ),
    h(
      'div',
      { class: 'edit-actions' },
      h('button', { class: 'btn ghost', onclick: () => ((S.editing = null), render()) }, 'Cancel'),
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
  const actions = h(
    'div',
    { class: 'actions' },
    !inThread ? iconButton('reply', 'Reply in thread', () => openThread(m.threadTs ?? m.ts)) : null,
    mine ? iconButton('edit', 'Edit', () => startEdit(m)) : null,
    mine ? iconButton('trash', 'Delete', () => ((S.confirmDelete = m.ts), (S.editing = null), render()), { cls: 'danger' }) : null,
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.conv?.channel, m.ts, m.threadTs)))
  )
  return h(
    'div',
    { class: `msg${head ? ' first' : ''}${S.editing?.ts === m.ts ? ' is-editing' : ''}`, key: `m-${m.ts}` },
    h('div', { class: 'gutter' }, head ? avatar(m.user ?? m.botName, authorOf(m)) : h('span', { class: 'hover-time' }, clock(m.ts))),
    h(
      'div',
      { class: 'content' },
      head ? h('div', { class: 'meta' }, h('span', { class: 'author' }, authorOf(m)), h('span', { class: 'time' }, clock(m.ts))) : null,
      S.editing?.ts === m.ts ? editor() : h('div', { class: 'text' }, textOf(m), m.edited ? h('span', { class: 'edited' }, ' (edited)') : null),
      files(m),
      reactions(m),
      !inThread && isParent && m.replyCount
        ? h('button', { class: 'replies', onclick: () => openThread(m.ts) }, `${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}`)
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
    S.editing?.ts === m.ts ? null : actions
  )
}

function messageList(messages, opts) {
  const out = []
  let prev = null
  for (const m of messages) {
    if (!prev || !sameDay(prev.ts, m.ts)) out.push(h('div', { class: 'day' }, h('span', {}, dayLabel(m.ts))))
    out.push(message(m, prev && sameDay(prev.ts, m.ts) ? prev : null, opts))
    prev = m
  }
  return out
}

function composer(placeholder, extra) {
  const key = draftKey()
  const field = 'compose:' + key
  const d = draft(key)
  return h(
    'div',
    { class: 'composer' },
    h(
      'div',
      { class: 'compose-wrap' },
      picker(field),
      h('textarea', {
        class: 'compose-field',
        key: field,
        keep: true,
        rows: 1,
        value: d.text,
        placeholder,
        'aria-label': 'Message',
        oninput: (e) => {
          d.text = e.target.value
          autoGrow(e.target)
          updatePick(e.target, field)
        },
        onkeydown: (e) => {
          if (pickKey(e, field)) return
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            void send()
          }
        },
        onclick: (e) => updatePick(e.target, field),
        onblur: () => closePickLater(field)
      }),
      h('button', { class: 'send', title: 'Send (Enter)', 'aria-label': 'Send', disabled: S.sending || !d.text.trim(), onclick: send }, icon('send'))
    ),
    h('div', { class: 'hint' }, extra ?? null, h('span', { class: 'grow' }), 'Shift+Enter for a new line')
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
      h('p', { class: 'lead' }, 'One token per workspace. The plugin checks it with Slack, then keeps it in your keychain (in the plugin\'s own storage when the machine has none).'),
      input,
      h('button', { class: 'btn primary wide', disabled: busy(), onclick: () => connect(S.token) }, busy() ? 'Checking…' : 'Connect'),
      h(
        'ol',
        { class: 'how' },
        step(1, 'Open ', link('https://api.slack.com/apps?new_app=1', 'api.slack.com/apps'), ', choose ', h('b', {}, 'From a manifest'), ' and the workspace.'),
        step(2, 'Paste slack-app-manifest.json from this plugin, then ', h('b', {}, 'Create'), '.'),
        step(3, h('b', {}, 'Install to Workspace'), ', allow, and copy the ', h('b', {}, 'User OAuth Token'), ' (xoxp-).'),
        step(4, 'Paste it above. Do the same for each workspace: ', h('b', {}, 'one app per workspace'), ', or Slack slows reading to one call a minute.')
      )
    )
  )
}

function wsMenu() {
  if (!S.menu) return null
  return h(
    'div',
    { class: 'menu', onclick: (e) => e.stopPropagation() },
    (S.workspaces ?? []).map((w) =>
      h(
        'button',
        { class: 'item', onclick: () => switchTeam(w.teamId) },
        avatar(w.teamId, w.name, true),
        h('span', { class: 'grow' }, w.name),
        w.teamId === S.nav.team ? icon('check') : null
      )
    ),
    h('div', { class: 'sep' }),
    h('button', { class: 'item', onclick: () => go({ screen: 'add', team: S.nav.team }) }, icon('plus'), h('span', { class: 'grow' }, 'Add workspace')),
    ws() ? h('button', { class: 'item danger', onclick: () => disconnect(S.nav.team) }, icon('x'), h('span', { class: 'grow' }, `Disconnect ${ws().name}`)) : null
  )
}

function convRow(c, title) {
  return h(
    'button',
    { class: `row${c.kind === 'dm' || c.kind === 'group' ? ' dm' : ''}`, key: `c-${c.id}`, onclick: () => openConv(c.id) },
    convIcon(c),
    h('span', { class: 'name' }, title)
  )
}

function homeScreen() {
  const w = ws()
  const t = team()
  const head = [
    h(
      'button',
      { class: 'ws-btn', 'aria-label': 'Switch workspace', onclick: (e) => (e.stopPropagation(), (S.menu = !S.menu), render()) },
      h('span', { class: 'ws-name' }, w?.name ?? 'Slack'),
      icon('chevron')
    ),
    h('div', { class: 'spacer' }),
    iconButton('refresh', 'Refresh', () => loadTeam(true), { disabled: busy(), spin: busy() }),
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
        placeholder: 'Find a channel or person',
        'aria-label': 'Filter',
        oninput: (e) => ((S.query = e.target.value), render())
      })
    )
  ]
  if (!t) {
    body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
    return page(head, body)
  }
  const c = ctx()
  const { channels, dms } = sections(c, t.convs, S.query)
  if (!S.query.trim()) {
    const byId = new Map(t.convs.map((x) => [x.id, x]))
    const rec = recent().map((id) => byId.get(id)).filter(Boolean)
    if (rec.length) body.push(h('div', { class: 'section' }, 'Recent'), rec.map((x) => convRow(x, convTitle(c, x))))
  }
  if (channels.length) body.push(h('div', { class: 'section' }, 'Channels'), channels.map((x) => convRow(x.conv, x.title)))
  if (dms.length) body.push(h('div', { class: 'section' }, 'Direct messages'), dms.map((x) => convRow(x.conv, x.title)))
  if (!channels.length && !dms.length) body.push(h('div', { class: 'empty' }, S.query ? 'Nothing matches.' : 'No conversations.'))
  return page(head, body, [h('span', { class: 'grow' }, w ? `${w.userName} · ${w.storedIn === 'keychain' ? 'token in keychain' : 'token in plugin storage'}` : '')])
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
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.nav.channel)))
  ]
  const body = []
  if (!conv?.loaded) body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  else {
    if (conv.hasMore) body.push(h('button', { class: 'older', disabled: busy(), onclick: loadOlder }, 'Load older messages'))
    else body.push(h('div', { class: 'start' }, `This is the start of ${c?.kind === 'dm' ? 'your conversation with ' : ''}${title}.`))
    body.push(messageList(conv.messages))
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
    iconButton('external', 'Open in Slack', () => open(archiveUrl(ws()?.url, S.nav.channel, S.nav.thread, S.nav.thread)))
  ]
  const body = []
  if (!thread?.loaded) body.push(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))
  else {
    const [parent, ...replies] = thread.messages
    if (parent) body.push(message(parent, null, { inThread: true }))
    body.push(h('div', { class: 'divider' }, h('span', {}, replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet')))
    let prev = null
    for (const m of replies) {
      body.push(message(m, prev, { inThread: true }))
      prev = m
    }
  }
  const broadcast = h(
    'label',
    { class: 'also' },
    h('input', { type: 'checkbox', checked: d.broadcast, onchange: (e) => (d.broadcast = e.target.checked) }),
    `Also send to ${where}`
  )
  return page(head, body, composer('Reply…', broadcast), 'messages')
}

// ---------- render, keeping focus and scroll ----------

const root = document.getElementById('root')

function autoGrow(el) {
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 180) + 'px'
}

function screen() {
  if (S.workspaces === null) return page(null, [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })])
  if (S.nav.screen === 'add' || !S.workspaces.length) return connectScreen()
  if (S.nav.screen === 'conv' && S.nav.channel) return convScreen()
  if (S.nav.screen === 'thread' && S.thread) return threadScreen()
  return homeScreen()
}

let lastScreen = ''

function render() {
  const active = document.activeElement
  const key = active && active.dataset ? active.dataset.k : undefined
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null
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
  for (const fresh of next.querySelectorAll('[data-keep]')) {
    const old = kept.get(fresh.dataset.k)
    if (!old || old.tagName !== fresh.tagName) continue
    if (old !== active && old.value !== fresh.value) old.value = fresh.value
    old.disabled = fresh.disabled
    fresh.replaceWith(old)
  }
  root.replaceChildren(next)
  for (const el of root.querySelectorAll('textarea')) autoGrow(el)
  const body = root.querySelector('[data-k="body"]')
  if (body) {
    const chat = S.nav.screen === 'conv' || S.nav.screen === 'thread'
    if (S.scroll === 'older' && same) body.scrollTop = body.scrollHeight - body.clientHeight - fromBottom
    else if (chat && (S.scroll === 'bottom' || !same || fromBottom < 40)) body.scrollTop = body.scrollHeight
    else if (same) body.scrollTop = scroll
    // Keep asking for the bottom until the messages are in.
    if (S.scroll === 'older' || (S.scroll === 'bottom' && (S.nav.screen === 'thread' ? S.thread?.loaded : S.conv?.loaded))) S.scroll = null
  }
  lastScreen = where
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

// A click anywhere else closes the workspace menu.
document.addEventListener('click', () => {
  if (S.menu) {
    S.menu = false
    render()
  }
})

// ---------- live updates ----------

let polling = false
setInterval(async () => {
  if (polling || document.visibilityState !== 'visible' || S.pending || S.editing || Date.now() < pollPausedUntil) return
  polling = true
  try {
    if (S.nav.screen === 'thread' && S.thread?.loaded) await refreshThread(true)
    else if (S.nav.screen === 'conv' && S.conv?.loaded) await refreshConv(true)
  } finally {
    polling = false
  }
}, POLL_MS)

orca.plugin.on('ws.changed', ({ workspaces }) => {
  for (const id of S.teams.keys()) if (!workspaces.some((w) => w.teamId === id)) S.teams.delete(id)
  setWorkspaces(workspaces)
})

// Another panel wrote in the open conversation: show it now instead of at the next poll.
orca.plugin.on('conv.touched', ({ teamId, channel }) => {
  if (teamId !== S.nav.team || channel !== S.nav.channel) return
  if (S.nav.screen === 'thread') void refreshThread(true)
  else if (S.nav.screen === 'conv') void refreshConv(true)
})

render()
void loadWorkspaces()
