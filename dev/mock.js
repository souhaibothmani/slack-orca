// Stand-in for Orca's frame shell and the plugin worker, for dev/check.mjs only (never shipped:
// the manifest's panel entry is panel/index.html). `#connect` starts with no workspace.
const root = document.documentElement
for (const [k, v] of Object.entries({
  '--orca-background': '#1a1d21', '--orca-foreground': '#e8e8e8', '--orca-muted': '#222529',
  '--orca-muted-foreground': '#9a9b9d', '--orca-border': '#35373b', '--orca-accent': '#27292d',
  '--orca-primary': '#1d9bd1', '--orca-primary-foreground': '#ffffff', '--orca-popover': '#222529',
  '--orca-destructive': '#e5484d', '--orca-radius': '8px',
  '--orca-font-sans': 'Inter, -apple-system, system-ui, sans-serif'
})) root.style.setProperty(k, v)

const now = Math.floor(Date.now() / 1000)
const ts = (minsAgo, n = 0) => `${now - minsAgo * 60}.${String(100 + n).padStart(6, '0')}`
const u = (id, handle, label, realName = label, x = {}) => ({ id, handle, label, realName, bot: false, deleted: false, ...x })
const teams = {
  T1: {
    teamId: 'T1', selfId: 'U1', loadedAt: 1,
    users: [u('U1', 'sam', 'Sam', 'Sam Doe'), u('U2', 'robin', 'Robin Vale'), u('U3', 'sofia', 'Sofia'), u('U4', 'pat', 'Pat Smith'), u('U5', 'gone', 'Old Person', 'Old Person', { deleted: true })],
    convs: [
      { id: 'C1', kind: 'channel', name: 'general', userId: null },
      { id: 'C2', kind: 'channel', name: 'web-dev', userId: null },
      { id: 'G1', kind: 'private', name: 'leadership', userId: null },
      { id: 'D1', kind: 'dm', name: '', userId: 'U2' },
      { id: 'D2', kind: 'dm', name: '', userId: 'U3' },
      { id: 'M1', kind: 'group', name: 'mpdm-sam--robin--sofia-1', userId: null }
    ]
  },
  T2: {
    teamId: 'T2', selfId: 'U9', loadedAt: 1,
    users: [u('U9', 'sam', 'Sam'), u('U8', 'robin.k', 'Robin Kay')],
    convs: [{ id: 'C9', kind: 'channel', name: 'side-sales', userId: null }, { id: 'D9', kind: 'dm', name: '', userId: 'U8' }]
  }
}
let workspaces = location.hash === '#connect' ? [] : [
  { teamId: 'T1', name: 'Acme Studio', url: 'https://acme.slack.com/', userId: 'U1', userName: 'sam', storedIn: 'keychain' },
  { teamId: 'T2', name: 'Side Project', url: 'https://side.slack.com/', userId: 'U9', userName: 'sam', storedIn: 'keychain', session: 'on' }
]
/** Real forwarding: sets a workspace's session state and tells the panel, as the worker does. */
const setSession = (teamId, state) => {
  workspaces = workspaces.map((w) => {
    if (w.teamId !== teamId) return w
    const { session, ...rest } = w
    return state ? { ...rest, session: state } : rest
  })
  window.orca.__emit('ws.changed', { workspaces })
  return workspaces
}
/** dev/check.mjs: the person finished logging in, in the browser. */
window.__loginDone = (teamId) => (setSession(teamId, 'on'), window.orca.__emit('session.state', { teamId, state: 'done' }))
/** A conversation no workspace lists (deleted, or left): Slack answers channel_not_found. */
const gone = (channel) => {
  if (!Object.values(teams).some((t) => t.convs.some((c) => c.id === channel))) {
    throw Object.assign(new Error('Slack answered conversations.history: channel_not_found'), { code: 'action_failed' })
  }
}
const m = (t, user, text, x = {}) => ({ ts: t, user, botName: null, text, threadTs: null, replyCount: 0, subtype: null, edited: false, files: [], reactions: [], ...x })
const history = {
  C2: [
    m(ts(60 * 26), 'U2', 'Yesterday we shipped the search sync to *dev*.'),
    m(ts(90), 'U2', 'Morning <@U1>, can you check <#C1|general>? The deploy of `web-backend` failed :sweat_smile:'),
    m(ts(89), 'U2', 'Logs are here: <https://logs.example.com/x|the log viewer>'),
    m(ts(80), 'U1', 'On it. I think it is the cert again.\n&gt; The certificate chain is incomplete', { edited: true }),
    m(ts(70), null, 'Build #412 passed', { botName: 'GitHub', subtype: 'bot_message' }),
    m(ts(40), 'U3', 'Can we move the review to 3pm? <!here>', { threadTs: ts(40), replyCount: 2, reactions: [{ name: '+1', count: 2, mine: true, users: ['U1', 'U2'] }, { name: 'eyes', count: 1, mine: false, users: ['U4'] }] }),
    m(ts(27), 'U3', '', {
      files: [{ name: 'Audio clip', url: 'https://acme.slack.com/files/a', thumb: null, full: null, width: 0, height: 0, audio: true, download: 'https://files.slack.com/files-pri/T1-F9/download/audio.wav', mimetype: 'audio/wav', durationMs: 500, transcript: 'Quick update on the cert, I will call the vendor', transcriptMore: true, vtt: 'https://files.slack.com/files-pri/T1-F9/file.vtt' }]
    }),
    m(ts(26), 'U2', '<https://www.youtube.com/watch?v=abc|https://www.youtube.com/watch?v=abc>', {
      previews: [{ url: 'https://www.youtube.com/watch?v=abc', title: 'How the cert chain works', text: 'A short talk', service: 'YouTube', thumb: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', video: true }]
    }),
    m(ts(20), 'U1', 'Here is the plan:\n```\n1. fix cert\n2. redeploy\n```', {
      files: [
        { name: 'plan.pdf', url: 'https://acme.slack.com/files/x', thumb: null, width: 0, height: 0 },
        { name: 'screen.png', url: 'https://acme.slack.com/files/y', thumb: 'https://files.slack.com/t/screen_360.png', full: 'https://files.slack.com/t/screen_1024.png', width: 360, height: 200 }
      ]
    }),
    m(ts(19), 'U4', 'Thanks! :tada: Safe travels :airplane: :wave::skin-tone-3:'),
    // A thread reply also sent to the channel: Slack shows "replied to a thread: <its start>".
    m(ts(18), 'U2', 'Booked the big room too', { subtype: 'thread_broadcast', threadTs: ts(40), root: { user: 'U3', text: 'Can we move the review to 3pm? <!here>' } })
  ]
}
const threads = { [ts(40)]: [history.C2[5], m(ts(35), 'U2', 'Fine for me'), m(ts(30), 'U1', 'Ok, moved.'), history.C2[10]] }
// general: an app's cards (as Linear posts them) and a GIF from the picker.
history.C1 = [
  m(ts(55), null, '', {
    botName: 'Tracker',
    subtype: 'bot_message',
    text: 'Sam changed issue status to Done',
    ownText: '',
    cards: [
      { color: '#5e6ad2', pretext: '*Sam* changed issue status to *Done* in <https://tracker.example/team|Web> team', title: 'WEB-26 Renew the certificate', titleLink: 'https://tracker.example/WEB-26', text: '', fields: [{ title: 'Priority', value: 'Medium', short: true }, { title: 'Assignee', value: 'Sam', short: true }], footer: '' },
      { color: null, pretext: '*Robin Vale* created an issue in the <https://tracker.example/team|Web> team', title: 'WEB-27 Record the deploy steps', titleLink: 'https://tracker.example/WEB-27', text: '', fields: [{ title: 'State', value: 'Backlog', short: true }, { title: 'Priority', value: 'High', short: true }, { title: 'Assignee', value: 'Pat Smith', short: true }], footer: '<https://tracker.example/team|Web> | Today 13:20' }
    ]
  }),
  // A reply from a thread in web-dev, shared here: a card that opens the thread.
  m(ts(52), 'U4', '', {
    text: 'Found it: the totals match to the cent.',
    ownText: '',
    shares: [{ user: 'U2', author: '', channel: 'C2', channelName: 'web-dev', ts: ts(35), threadTs: ts(40), reply: true, url: null, text: 'Found it: the totals match to the cent.\n\nBooking for Robin Vale, 6 nights:\n• Nights 440.00 + cleaning 40.00 = 480.00\n• 480.00 × 21% = 100.80, the tax held back\n• The host fee is not taken off first\n• The city tax stays out\n\nSo the base is the guest total less the city tax.' }]
  }),
  m(ts(50), 'U2', 'Lunch at 1?', { ownText: 'Lunch at 1?', images: [{ url: 'https://media1.giphy.com/media/abc/giphy.gif', alt: 'hungry', width: 480, height: 270 }] })
]
// The other workspace has its own copy of a word, for the search over every workspace.
history.C9 = [m(ts(12), 'U8', 'The side project cert is renewed.')]
// leadership: 70 GIFs, more than the panel's 60-picture cache (the check counts the image asks).
history.G1 = Array.from({ length: 70 }, (_, i) => m(ts(300 - i), 'U2', `gif ${i}`, { ownText: `gif ${i}`, images: [{ url: `https://media1.giphy.com/media/g${i}/giphy.gif`, alt: `gif ${i}`, width: 200, height: 120 }] }))
// Messages dev/check.mjs points notifications at.
Object.assign(window, { __c9ts: history.C9[0].ts, __rootTs: ts(40), __replyTs: ts(35) })
const item = (channel, count, mention, minsAgo, user, text, threadTs = null) => ({ channel, threadTs, count, mention, latestTs: ts(minsAgo), preview: { user, botName: null, text } })
const activity = {
  T1: {
    teamId: 'T1', checkedAt: Date.now(), error: null, scanned: 143,
    convs: [item('C2', 2, true, 19, 'U4', 'Thanks! :tada:'), item('D2', 1, true, 25, 'U3', 'Can you look at the <https://x.io|budget>?'), item('C1', 4, false, 50, 'U2', 'Lunch at 1?')],
    threads: [item('C2', 1, false, 30, 'U2', 'Fine for me', ts(40))],
    // Newest first in the sidebar: web-dev, then general; Sofia, then Pat, then the rest by name.
    recent: { C2: ts(19), C1: ts(50), D2: ts(25) },
    muted: []
  }
}
const totals = { T1: { unread: 4, mentions: 2 }, T2: { unread: 1, mentions: 0 } }
const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="200"><rect width="360" height="200" fill="#3b5b8c"/><text x="20" y="110" font-size="28" fill="#fff">screen.png</text></svg>')
let n = 0
const answers = {
  'ws.list': () => ({ workspaces }),
  'ws.connect': ({ token }) => {
    if (!token.startsWith('xoxp-')) throw Object.assign(new Error('A user token starts with xoxp-.'), { code: 'invalid_params' })
    const w = { teamId: 'T1', name: 'Acme Studio', url: 'https://acme.slack.com/', userId: 'U1', userName: 'sam', storedIn: 'keychain' }
    workspaces = [...workspaces.filter((x) => x.teamId !== 'T1'), w]
    return { workspace: w, workspaces }
  },
  'ws.disconnect': ({ teamId }) => ((workspaces = workspaces.filter((w) => w.teamId !== teamId)), { workspaces }),
  'team.load': ({ teamId }) => teams[teamId],
  'history.load': ({ channel, before, cached, readMark }) => {
    gone(channel)
    if (cached) return (window.__seenCache ||= new Set()).has(channel) ? { messages: (history[channel] ?? []).slice(), hasMore: false, users: [] } : null
    if (!before) window.__seenCache = (window.__seenCache || new Set()).add(channel)
    // web-dev was read up to Sofia's question: the plan is yours, so the line goes before Pat's thanks.
    const lastRead = readMark ? (channel === 'C2' ? ts(26) : null) : undefined
    return { messages: before ? [] : (history[channel] ?? []).slice(), hasMore: channel === 'C2' && !before, users: [], ...(lastRead !== undefined ? { lastRead } : {}) }
  },
  'conv.members': () => ({ ids: ['U1', 'U2', 'U3', 'U4'], more: false, users: [] }),
  // Robin and Sofia have a picture; the others keep their initials.
  'avatars.get': ({ ids }) => ({
    avatars: Object.fromEntries(
      ids.filter((id) => id === 'U2' || id === 'U3').map((id) => [id, 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="${id === 'U2' ? '#c07a3a' : '#6a4fb0'}"/><circle cx="36" cy="28" r="14" fill="#f3d9c4"/><rect x="14" y="48" width="44" height="30" rx="14" fill="#f3d9c4"/></svg>`)])
    )
  }),
  // As the worker: a thread read before is kept in memory, answered with `cached` without Slack.
  // Copy message: what the worker would answer (a thread: 2 files; a message: none).
  'message.copy': (p) => ((window.__copied = window.__copied || []).push(p), p.whole ? { files: 2, skipped: 0, textOnly: false, reason: null } : { files: 0, skipped: 0, textOnly: false, reason: null }),
  'thread.load': ({ channel, ts: t, cached, poll }) => {
    gone(channel)
    const kept = (window.__keptThreads ||= new Set())
    if (cached) return kept.has(t) ? { messages: (threads[t] ?? []).slice(), hasMore: false, users: [] } : null
    kept.add(t)
    if (poll) window.__threadPolls = (window.__threadPolls || 0) + 1
    return { messages: (threads[t] ?? []).slice(), hasMore: false, users: [] }
  },
  'message.send': (p) => {
    const msg = m(`${now}.${String(900 + ++n).padStart(6, '0')}`, 'U1', p.text, p.threadTs ? { threadTs: p.threadTs } : {})
    window.__sent = (window.__sent || []).concat([p])
    // As Slack: the history lists a new message only after a moment.
    setTimeout(() => {
      if (p.threadTs) threads[p.threadTs] = [...(threads[p.threadTs] ?? []), msg]
      else (history[p.channel] ||= []).push(msg)
    }, 1200)
    return { message: msg }
  },
  'message.edit': (p) => {
    const msg = Object.values(history).flat().find((x) => x.ts === p.ts)
    Object.assign(msg, { text: p.text, edited: true })
    return { message: msg }
  },
  'activity.get': ({ teamId }) => ({ activity: activity[teamId] ?? null, totals }),
  // Acme has a logo (its token has team:read), Side Project does not.
  'ws.icons': () => ({ icons: { T1: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><rect width="88" height="88" rx="18" fill="#e0533a"/><text x="22" y="62" font-size="48" font-weight="700" fill="#fff">A</text></svg>') } }),
  'conv.read': (p) => {
    window.__read = (window.__read || []).concat([p.channel])
    window.__readTs = (window.__readTs || []).concat([p.ts])
    if (activity.T1) activity.T1.convs = activity.T1.convs.filter((x) => x.channel !== p.channel)
    return { ok: true }
  },
  // As the worker: the newest message is unread again, and the worker tells the panels.
  'conv.unread': (p) => {
    window.__unread = (window.__unread || []).concat([p.channel])
    // As the worker when Slack does not tell its read mark: Slack is left as is.
    if (p.channel === 'C1') return { ok: true, unread: false }
    const last = (history[p.channel] ?? []).at(-1)
    const a = activity[p.teamId]
    if (last && a && !a.convs.some((x) => x.channel === p.channel)) {
      a.convs = [...a.convs, { channel: p.channel, threadTs: null, count: 1, mention: false, latestTs: last.ts, preview: { user: last.user, botName: null, text: last.text } }]
      setTimeout(() => window.orca.__emit('activity.changed', { activity: { ...a }, totals }), 0)
    }
    return { ok: true, unread: true }
  },
  'thread.read': () => ({ ok: true }),
  'ws.mute': ({ teamId, muted }) => {
    workspaces = workspaces.map((w) => (w.teamId === teamId ? { ...w, muted } : w))
    window.__muted = (window.__muted || []).concat([`${teamId}:${muted}`])
    return { workspaces }
  },
  // As the worker: threads you are in, newest reply first.
  // Asked again (not `kept`), the list kept from before answers at once (`stale`), and
  // threads.changed follows when the new one is ready.
  'threads.mine': ({ teamId, kept }) => {
    window.__threadsAsked = (window.__threadsAsked || 0) + 1
    if (teamId !== 'T1') return { threads: [], users: [] }
    const root = history.C2[5]
    const list = { threads: [{ channel: 'C2', channelName: 'web-dev', kind: 'channel', threadTs: root.ts, root, last: m(ts(30), 'U1', 'Merged, thanks!', { threadTs: root.ts }), replyCount: 2, latestReply: ts(30), replyUsers: ['U2', 'U1'] }], users: [] }
    if (!kept && (window.__threadsLoaded = (window.__threadsLoaded || 0) + 1) > 1) {
      setTimeout(() => window.orca.__emit('threads.changed', { teamId }), 300)
      return { ...list, stale: true }
    }
    if (kept) window.__threadsKept = (window.__threadsKept || 0) + 1
    return list
  },
  'activity.readAll': ({ part }) => ((activity.T1[part] = []), (window.__readAll = (window.__readAll || []).concat([part])), { ok: true }),
  // As search.messages: every message of T1 with the words, newest first; a reply carries its thread.
  // One workspace each: only that workspace's channels.
  'search.run': ({ teamId, query }) => {
    window.__searches = (window.__searches || []).concat([`${teamId}:${query}`])
    // A test makes one workspace's search fail.
    if (window.__failSearch === teamId) throw Object.assign(new Error('Slack asks to wait a moment.'), { code: 'rate_limited' })
    const q = query.toLowerCase()
    const t = teams[teamId]
    const kindOf = (id) => t.convs.find((c) => c.id === id)?.kind ?? 'channel'
    const hit = (channel, m, threadTs) => ({ channel, channelName: t.convs.find((c) => c.id === channel)?.name ?? '', kind: kindOf(channel), ts: m.ts, threadTs, user: m.user ?? null, botName: m.botName ?? null, text: m.text })
    const hits = []
    const mine = (channel) => t.convs.some((c) => c.id === channel)
    // "from:<@U1>": that person's messages (the emoji analysis asks for your own).
    const from = /^from:<@(\w+)>$/.exec(query)?.[1]
    if (from) {
      for (const [channel, list] of Object.entries(history)) if (mine(channel)) for (const m of list) if (m.user === from) hits.push(hit(channel, m, null))
      return { hits, total: hits.length, page: 1, pages: 1, users: [] }
    }
    for (const [channel, list] of Object.entries(history)) if (mine(channel)) for (const m of list) if (m.text?.toLowerCase().includes(q)) hits.push(hit(channel, m, null))
    for (const list of Object.values(threads)) {
      const channel = Object.keys(history).find((c) => history[c].some((x) => x.ts === list[0].ts)) ?? 'C2'
      if (mine(channel)) for (const m of list.slice(1)) if (m.text?.toLowerCase().includes(q)) hits.push(hit(channel, m, list[0].ts))
    }
    hits.sort((a, b) => Number(b.ts) - Number(a.ts))
    return { hits, total: hits.length, page: 1, pages: 1, users: [] }
  },
  // As the worker: a muted channel leaves New unless it mentions you.
  'conv.mute': (p) => {
    const a = activity[p.teamId]
    a.muted = p.muted ? [...a.muted.filter((x) => x !== p.channel), p.channel] : a.muted.filter((x) => x !== p.channel)
    if (p.muted) a.convs = a.convs.filter((x) => x.channel !== p.channel || x.mention)
    return { muted: a.muted }
  },
  // What a notification left for a returning panel (dev/check.mjs sets window.__pending, or
  // sessionStorage 'mock.pending' to last a reload), once.
  'notify.pending': () => {
    const target = window.__pending ?? JSON.parse(sessionStorage.getItem('mock.pending') ?? 'null')
    window.__pending = null
    sessionStorage.removeItem('mock.pending')
    return { target }
  },
  'conv.focus': (p) => ((window.__focus = (window.__focus || []).concat([p.channel])), { ok: true }),
  'conv.open': ({ userId }) => {
    const conv = { id: 'D9', kind: 'dm', name: '', userId }
    teams.T1.convs.push(conv)
    history.D9 = []
    return { conv }
  },
  'message.forward': (p) => {
    window.__forwards = (window.__forwards || []).concat([p])
    const on = workspaces.find((w) => w.teamId === p.teamId)?.session === 'on'
    // window.__expireNext: Slack refuses the session once (the worker marks it expired, sends a link).
    if (on && window.__expireNext) {
      window.__expireNext = false
      setSession(p.teamId, 'expired')
      return { channel: p.to ?? 'D9', ts: `${now}.777777`, native: false, notice: 'Real forwarding needs a new login: this one went as a link. Log in again from the workspace menu.' }
    }
    return { channel: p.to ?? 'D9', ts: `${now}.777777`, native: on }
  },
  'session.login': ({ teamId }) => {
    window.__logins = (window.__logins || []).concat([teamId])
    if (window.__noBrowser) throw Object.assign(new Error('No Chrome, Brave, Edge, Chromium or Arc was found in Applications, so the login cannot open. Forward keeps sending a link.'), { code: 'unavailable' })
    return { browser: 'Google Chrome' }
  },
  'session.cancel': ({ teamId }) => (setTimeout(() => window.orca.__emit('session.state', { teamId, state: 'cancelled' }), 50), { ok: true }),
  'session.logout': ({ teamId }) => ({ workspaces: setSession(teamId, null) }),
  'session.paste': ({ teamId, token, cookie }) => {
    if (!token.startsWith('xoxc-')) throw Object.assign(new Error('The token starts with xoxc-.'), { code: 'invalid_params' })
    if (!cookie.replace(/^d=/, '').startsWith('xoxd-')) throw Object.assign(new Error('The d cookie starts with xoxd-.'), { code: 'invalid_params' })
    window.__pasted = { teamId, token, cookie }
    return { workspaces: setSession(teamId, 'on') }
  },
  // As an app made before reactions:read: the favourites keep what you typed and picked here.
  'emoji.reactions': () => ({ scope: false, counts: {}, items: 0, truncated: false }),
  'link.orca': ({ url }) => {
    if (window.__orcaFails) throw Object.assign(new Error('No Orca window is open'), { code: 'unavailable' })
    return (window.__inOrca = (window.__inOrca || []).concat([url])), { ok: true }
  },
  'reaction.set': (p) => ((window.__reactions = (window.__reactions || []).concat([p])), { ok: true }),
  'file.fetch': (p) => ((window.__fetched = (window.__fetched || []).concat([p.url])), { id: 'd1', size: 4044, type: 'audio/wav', pieces: 1 }),
  'file.piece': () => ({ data: 'UklGRsQPAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAPAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA' }),
  'file.vtt': () => ({ text: 'Quick update on the cert, I will call the vendor today and tell you after lunch.' }),
  'preview.image': () => ((window.__imageAsks = (window.__imageAsks || 0) + 1), { dataUrl: 'data:image/svg+xml;base64,' + svg }),
  'file.thumb': () => ({ dataUrl: 'data:image/svg+xml;base64,' + svg }),
  'upload.chunk': (p) => ((window.__chunks = (window.__chunks || []).concat([p.uploadId])), { ok: true }),
  'upload.send': (p) => {
    window.__uploads = (window.__uploads || []).concat([p])
    const real = m(`${Math.floor(Date.now() / 1000)}.${String(950 + ++n).padStart(6, '0')}`, 'U1', p.text ?? '', { files: p.files.map((f) => ({ name: f.name, url: null, thumb: null, full: null, width: 0, height: 0 })) })
    // A file message shows up in Slack's history even later.
    setTimeout(() => (history[p.channel] ||= []).push(real), 2500)
    return { ok: true }
  },
  'message.delete': (p) => {
    for (const k of Object.keys(history)) history[k] = history[k].filter((x) => x.ts !== p.ts)
    return { ok: true }
  }
}
const handlers = {}
window.orca = {
  plugin: {
    // Orca's real caps (read from its bundle): 66,560 bytes per panel request, 1 MiB per answer.
    request: async (name, input) => {
      // As Orca: the input must be JSON; an undefined field is refused ("input: Invalid input").
      const hasUndefined = (v) => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined))
      if (input !== undefined && hasUndefined(input)) throw Object.assign(new Error(`input: Invalid input (${name})`), { code: 'invalid_params' })
      const asked = new TextEncoder().encode(JSON.stringify({ name, input })).length
      if (asked > 66_560) throw Object.assign(new Error('message too large'), { code: 'too_large' })
      await new Promise((r) => setTimeout(r, 30))
      const answer = await answers[name](input)
      if (new TextEncoder().encode(JSON.stringify(answer ?? null)).length > 1_048_576) throw Object.assign(new Error('answer too large'), { code: 'too_large' })
      return answer
    },
    on: (e, fn) => ((handlers[e] ||= []).push(fn), { dispose() {} })
  },
  /** The worker posting an event to the panel (dev/check.mjs only). */
  __emit: (e, payload) => (handlers[e] || []).forEach((fn) => fn(payload)),
  // The plugin's storage, kept for the tab like Orca keeps it across panel reloads.
  storage: {
    // sessionStorage 'mock.keptFails' = how many reads of the panel's kept state fail first;
    // 'mock.keptSlow' = ms the next read of it takes (once). window.__keptAnswered: it answered.
    get: async (k) => {
      const slow = Number(sessionStorage.getItem('mock.keptSlow') || 0)
      if (k === 'panel.kept' && slow > 0) {
        sessionStorage.removeItem('mock.keptSlow')
        await new Promise((resolve) => setTimeout(resolve, slow))
        window.__keptAnswered = true
      }
      const fails = Number(sessionStorage.getItem('mock.keptFails') || 0)
      if (k === 'panel.kept' && fails > 0) {
        sessionStorage.setItem('mock.keptFails', String(fails - 1))
        throw new Error('storage not ready')
      }
      return JSON.parse(sessionStorage.getItem('orca.' + k) ?? 'null')
    },
    set: async (k, v) => sessionStorage.setItem('orca.' + k, JSON.stringify(v))
  },
  shell: { openExternal: async (url) => ((window.__opened = (window.__opened || []).concat([url])), { opened: true }) }
}
