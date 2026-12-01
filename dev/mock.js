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
  T2: { teamId: 'T2', selfId: 'U9', loadedAt: 1, users: [u('U9', 'sam', 'Sam')], convs: [{ id: 'C9', kind: 'channel', name: 'side-sales', userId: null }] }
}
let workspaces = location.hash === '#connect' ? [] : [
  { teamId: 'T1', name: 'Acme Studio', url: 'https://acme.slack.com/', userId: 'U1', userName: 'sam', storedIn: 'keychain' },
  { teamId: 'T2', name: 'Side Project', url: 'https://side.slack.com/', userId: 'U9', userName: 'sam', storedIn: 'keychain' }
]
const m = (t, user, text, x = {}) => ({ ts: t, user, botName: null, text, threadTs: null, replyCount: 0, subtype: null, edited: false, files: [], reactions: [], ...x })
const history = {
  C2: [
    m(ts(60 * 26), 'U2', 'Yesterday we shipped the search sync to *dev*.'),
    m(ts(90), 'U2', 'Morning <@U1>, can you check <#C1|general>? The deploy of `web-backend` failed :sweat_smile:'),
    m(ts(89), 'U2', 'Logs are here: <https://logs.example.com/x|the log viewer>'),
    m(ts(80), 'U1', 'On it. I think it is the cert again.\n&gt; The certificate chain is incomplete', { edited: true }),
    m(ts(70), null, 'Build #412 passed', { botName: 'GitHub', subtype: 'bot_message' }),
    m(ts(40), 'U3', 'Can we move the review to 3pm? <!here>', { threadTs: ts(40), replyCount: 2, reactions: [{ name: '+1', count: 2, mine: true }, { name: 'eyes', count: 1, mine: false }] }),
    m(ts(20), 'U1', 'Here is the plan:\n```\n1. fix cert\n2. redeploy\n```', { files: [{ name: 'plan.pdf', url: 'https://acme.slack.com/files/x' }] }),
    m(ts(19), 'U4', 'Thanks! :tada:')
  ]
}
const threads = { [ts(40)]: [history.C2[5], m(ts(35), 'U2', 'Fine for me'), m(ts(30), 'U1', 'Ok, moved.')] }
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
  'history.load': ({ channel, before }) => ({ messages: before ? [] : (history[channel] ?? []).slice(), hasMore: channel === 'C2' && !before, users: [] }),
  'thread.load': ({ ts: t }) => ({ messages: threads[t] ?? [], hasMore: false, users: [] }),
  'message.send': (p) => {
    const msg = m(`${now}.${String(900 + ++n).padStart(6, '0')}`, 'U1', p.text, p.threadTs ? { threadTs: p.threadTs } : {})
    window.__sent = (window.__sent || []).concat([p])
    if (p.threadTs) threads[p.threadTs] = [...(threads[p.threadTs] ?? []), msg]
    else (history[p.channel] ||= []).push(msg)
    return { message: msg }
  },
  'message.edit': (p) => {
    const msg = Object.values(history).flat().find((x) => x.ts === p.ts)
    Object.assign(msg, { text: p.text, edited: true })
    return { message: msg }
  },
  'message.delete': (p) => {
    for (const k of Object.keys(history)) history[k] = history[k].filter((x) => x.ts !== p.ts)
    return { ok: true }
  }
}
const handlers = {}
window.orca = {
  plugin: {
    request: async (name, input) => {
      await new Promise((r) => setTimeout(r, 30))
      return answers[name](input)
    },
    on: (e, fn) => ((handlers[e] ||= []).push(fn), { dispose() {} })
  },
  shell: { openExternal: async (url) => ((window.__opened = (window.__opened || []).concat([url])), { opened: true }) }
}
