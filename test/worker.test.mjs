// src/worker.ts's activate(orca) over a fake Orca host and a fake Slack behind fetch.
// node --experimental-strip-types --test test/
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import activate, { publicHttps, OPTIONAL_SCOPES, SCOPES, STATE_VERSION, baseline, compute, deactivate, emptyState, fitPage, flushWrites, loadTextLogic, mergeReplies, pruneMarks, sameItems, noteOf, readable, sinceDay, toHit, tsBefore, useClipboard, useLogin, useNotifyOptions } from '../src/worker.ts'

const ALL_SCOPES = SCOPES.join(',')
let calls
let scopes
let slackState

function fakeSlack() {
  calls = []
  scopes = ALL_SCOPES
  slackState = { posted: [] }
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    if (href.startsWith('https://avatars.slack-edge.com/')) {
      calls.push({ method: 'AVATAR', url: href, auth: init.headers?.Authorization })
      if (href.includes('huge')) return new Response(new Uint8Array(100_000), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(new Uint8Array([255, 216, 255]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    if (href.startsWith('https://acme.slack.com/api/')) {
      // The browser session (real forwarding): token in the form, the d cookie in a header.
      const method = href.replace('https://acme.slack.com/api/', '')
      const params = Object.fromEntries(new URLSearchParams(String(init.body)))
      calls.push({ method: 'SESSION ' + method, params, cookie: init.headers.Cookie, ua: init.headers['User-Agent'], auth: init.headers.Authorization, redirect: init.redirect })
      const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (slackState.sessionDown) throw new TypeError('fetch failed')
      if (params.token === 'xoxc-dead') return json({ ok: false, error: 'invalid_auth' })
      if (method === 'auth.test') return json({ ok: true, team_id: slackState.sessionTeam ?? 'T1', user_id: slackState.sessionUser ?? 'U1', url: 'https://acme.slack.com/' })
      if (method === 'chat.shareMessage') {
        if (slackState.onShare) await slackState.onShare()
        if (slackState.shareStatus) return new Response('<html>Bad gateway</html>', { status: slackState.shareStatus })
        if (slackState.shareError) return json({ ok: false, error: slackState.shareError })
        return json({ ok: true, channel: params.share_channel, message: { ts: '6.000006' } })
      }
      return json({ ok: false, error: 'unknown_method' })
    }
    if (href.startsWith('https://files.slack.com/')) {
      calls.push({ method: 'FILE ' + (init.method ?? 'GET'), url: href, auth: init.headers?.Authorization, size: init.body?.length, redirect: init.redirect })
      if (href.includes('/upload/')) return new Response('OK', { status: 200 })
      if (href.includes('huge')) return new Response(new Uint8Array(2_000_000), { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    const method = href.replace('https://slack.com/api/', '')
    const params = Object.fromEntries(new URLSearchParams(String(init.body)))
    const auth = init.headers.Authorization
    calls.push({ method, params, auth, redirect: init.redirect })
    if (method === 'search.messages' && slackState.gate) await slackState.gate
    const json = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } })
    if (auth === 'Bearer xoxp-revoked') return json({ ok: false, error: 'token_revoked' })
    if (method === 'auth.test') {
      const team = auth.includes('side') ? { team_id: 'T2', team: 'Side' } : { team_id: 'T1', team: 'Acme' }
      return json({ ok: true, ...team, url: 'https://acme.slack.com/', user_id: slackState.xoxpUser ?? 'U1', user: 'sam' }, { 'x-oauth-scopes': scopes })
    }
    if (method === 'users.conversations' && slackState.convsDown) return json({ ok: false, error: 'ratelimited' })
    if (method === 'users.conversations') {
      if (!params.cursor)
        return json({ ok: true, channels: [{ id: 'C1', name: 'general', is_channel: true }, { id: 'D1', is_im: true, user: 'U2' }], response_metadata: { next_cursor: 'p2' } })
      return json({ ok: true, channels: [{ id: 'G1', name: 'web', is_private: true }, { id: 'M1', name: 'mpdm-a--b-1', is_mpim: true }, { id: 'D9', is_im: true, user: 'U9', is_user_deleted: true }], response_metadata: { next_cursor: '' } })
    }
    if (method === 'users.list') {
      if (slackState.bigTeam && params.cursor) return new Response('', { status: 429, headers: { 'Retry-After': '30' } })
      if (slackState.bigTeam) return json({ ok: true, members: [{ id: 'U1', name: 'sam', profile: {} }], response_metadata: { next_cursor: 'more' } })
      return json({
        ok: true,
        members: [
          { id: 'U1', name: 'sam', profile: { display_name: '', real_name: 'Sam', image_72: 'https://avatars.slack-edge.com/sam_72.jpg' } },
          { id: 'U2', name: 'robin', profile: { display_name: 'Robin V', real_name: 'Robin Vale', title: 'Designer', image_72: slackState.robinPicture ?? 'https://avatars.slack-edge.com/robin_72.jpg' } },
          { id: 'U3', name: 'big', profile: { real_name: 'Big Picture', image_72: 'https://avatars.slack-edge.com/huge_72.jpg' } },
          { id: 'U4', name: 'odd', profile: { real_name: 'Odd Host', image_72: 'https://evil.example/a.jpg' } }
        ]
      })
    }
    if (method === 'users.info') {
      if (params.user === 'U404') return json({ ok: false, error: 'user_not_found' })
      if (params.user === 'U7' && slackState.infoDown) return json({ ok: false, error: 'ratelimited' })
      return json({ ok: true, user: { id: params.user, name: 'ext', profile: { real_name: 'External Person' } } })
    }
    if (method === 'conversations.history') {
      if (params.channel === 'CRATE') return new Response('', { status: 429, headers: { 'Retry-After': '7' } })
      if (params.channel === 'CSCOPE') return json({ ok: false, error: 'missing_scope', needed: 'groups:history' })
      if (slackState.history) return json({ ok: true, has_more: false, messages: slackState.history })
      return json({
        ok: true,
        has_more: true,
        messages: [
          { ts: '3.000003', user: 'U7', text: 'hey <@U404>', reactions: [{ name: '+1', count: 2, users: ['U1', 'U2'] }] },
          { ts: '2.000002', subtype: 'bot_message', username: 'GitHub', text: '', attachments: [{ fallback: 'PR merged' }] },
          { ts: '1.000001', user: 'U2', text: 'parent', thread_ts: '1.000001', reply_count: 2, files: [{ name: 'a.pdf', permalink: 'https://x/f' }, { mode: 'tombstone' }, { name: 'shot.png', mimetype: 'image/png', thumb_360: 'https://files.slack.com/t/shot_360.png', thumb_360_w: 360, thumb_360_h: 200 }, { name: 'ext.png', mimetype: 'image/png', is_external: true, thumb_360: 'https://files.slack.com/t/x.png' }, { name: 'odd.png', mimetype: 'image/png', thumb_360: 'https://evil.example/x.png' }], edited: { ts: '9' } }
        ]
      })
    }
    if (method === 'conversations.replies' && slackState.replies) return json(slackState.replies(params))
    if (method === 'conversations.replies') return json({ ok: true, messages: [{ ts: '1.000001', user: 'U2', text: 'parent', thread_ts: '1.000001' }, { ts: '1.500000', user: 'U1', text: 'r', thread_ts: '1.000001' }] })
    if (method === 'chat.postMessage' && slackState.postFails) return json({ ok: false, error: 'ratelimited' })
    if (method === 'chat.postMessage') {
      slackState.posted.push(params)
      return json({ ok: true, ts: '5.000005', message: { ts: '5.000005', user: 'U1', text: params.text, thread_ts: params.thread_ts } })
    }
    if (method === 'chat.update') return json({ ok: true, ts: params.ts, text: params.text })
    if (method === 'search.messages') {
      if (slackState.searchNeedsStar && !params.query.startsWith('*')) return json({ ok: true, messages: { matches: [], paging: { pages: 1 } } })
      if (slackState.onlyBare && params.query.startsWith('*')) return json({ ok: true, messages: { matches: [], paging: { pages: 1 } } })
      return json({ ok: true, messages: { matches: slackState.matches ?? [], paging: { pages: 1 } } })
    }
    if (method === 'conversations.info') return json({ ok: true, channel: { id: params.channel, ...(slackState.lastRead?.[params.channel] ? { last_read: slackState.lastRead[params.channel] } : {}) } })
    if (method === 'conversations.mark') return json({ ok: true })
    if (method === 'chat.getPermalink') return json({ ok: true, permalink: `https://acme.slack.com/archives/${params.channel}/p${params.message_ts.replace('.', '')}` })
    if (method === 'team.info') {
      if (!slackState.teamRead) return json({ ok: false, error: 'missing_scope', needed: 'team:read' })
      return json({ ok: true, team: { id: 'T1', icon: { image_88: 'https://avatars.slack-edge.com/team_88.png' } } })
    }
    if (method === 'conversations.members') {
      if (!params.cursor) return json({ ok: true, members: ['U1', 'U2'], response_metadata: { next_cursor: 'm2' } })
      return json({ ok: true, members: ['U8'], response_metadata: { next_cursor: '' } })
    }
    if (method === 'conversations.open') return json({ ok: true, channel: { id: 'D77' } })
    if (method === 'reactions.list') {
      if (!slackState.reactionsRead) return json({ ok: false, error: 'missing_scope', needed: 'reactions:read' })
      const mine = (name, users) => ({ name, users, count: users.length })
      if (!params.cursor)
        return json({ ok: true, items: [
          { type: 'message', channel: 'C1', message: { ts: '1.1', reactions: [mine('+1', ['U1', 'U2']), mine('eyes', ['U2'])] } },
          // A message with two of your reactions comes twice: it counts once.
          { type: 'message', channel: 'C1', message: { ts: '1.2', reactions: [mine('rocket', ['U1']), mine('tada', ['U1'])] } },
          { type: 'message', channel: 'C1', message: { ts: '1.2', reactions: [mine('rocket', ['U1']), mine('tada', ['U1'])] } },
          { type: 'file_comment', file: { id: 'F1', reactions: [mine('x', ['U1'])] }, comment: { id: 'Fc1', reactions: [mine('wave', ['U1'])] } },
          { type: 'file', file: { id: 'F2', reactions: [mine('+1::skin-tone-3', ['U1'])] } }
        ], response_metadata: { next_cursor: 'r2' } })
      if (slackState.reactionsLimited) return new Response('', { status: 429, headers: { 'Retry-After': '30' } })
      return json({ ok: true, items: [{ type: 'message', channel: 'C2', message: { ts: '2.1', reactions: [mine('fire', ['U1']), mine('+1', ['U1'])] } }], response_metadata: { next_cursor: '' } })
    }
    if (method === 'reactions.add') return json(slackState.reacted ? { ok: false, error: 'already_reacted' } : { ok: true })
    if (method === 'reactions.remove') return json({ ok: false, error: 'no_reaction' })
    if (method === 'files.getUploadURLExternal') return json({ ok: true, upload_url: slackState.badUploadHost ? 'https://evil.example/u' : 'https://files.slack.com/upload/v1/abc', file_id: 'F' + params.filename.length })
    if (method === 'files.completeUploadExternal') {
      slackState.completed = params
      return json({ ok: true })
    }
    if (method === 'chat.delete') return json({ ok: true })
    if (method === 'files.info') return json({ ok: true, file: { id: params.file, permalink: `https://acme.slack.com/files/U1/${params.file}/shot.png` } })
    return json({ ok: false, error: 'unknown_method' })
  }
}

let failStatusBar = false
function fakeOrca({ keychain = true, storage: shared, secrets: sharedSecrets } = {}) {
  const handlers = {}
  const shown = []
  // The worker starts its own 20 s search loop: capture it, tests call it by hand.
  const timers = []
  const realInterval = globalThis.setInterval
  const realTimeout = globalThis.setTimeout
  const storage = shared ?? new Map()
  const secrets = sharedSecrets ?? new Map()
  const posts = []
  const logs = []
  const hostCalls = []
  const orca = {
    host: {
      call: async (name, params) => {
        hostCalls.push({ name, params })
        if (name === 'statusBar.update' && failStatusBar) throw new Error('no status bar')
        if (name === 'secrets.protection') return { status: keychain ? 'os-keyring' : 'unavailable' }
        if (name === 'notifications.show') return shown.push(params), { delivered: true }
        return null
      }
    },
    panels: { handle: (name, fn) => ((handlers[name] = fn), { dispose() {} }), post: (event, payload) => posts.push({ event, payload }) },
    storage: {
      get: async (k) => (storage.has(k) ? structuredClone(storage.get(k)) : null),
      set: async (k, v) => void storage.set(k, structuredClone(v)),
      delete: async (k) => void storage.delete(k),
      keys: async () => [...storage.keys()]
    },
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    log: (line) => logs.push(String(line))
  }
  globalThis.setInterval = (fn) => (timers.push(fn), 0)
  globalThis.setTimeout = (fn) => (timers.push(fn), 0)
  try {
    activate(orca)
  } finally {
    globalThis.setInterval = realInterval
    globalThis.setTimeout = realTimeout
  }
  const ask = (name, input, signal = new AbortController().signal) => handlers[name](input, { panel: { id: 'p' }, signal })
  const tick = async () => {
    for (const fn of timers) await fn()
    // pollAll runs in the background of the timer: let it finish.
    for (let i = 0; i < 50; i++) await new Promise((r) => realTimeout(r, 0))
  }
  /** Starts a search round without waiting for it. */
  const start = () => {
    for (const fn of timers) fn()
  }
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => realTimeout(r, 0))
  }
  const callsOf = (name) => hostCalls.filter((c) => c.name === name).map((c) => c.params)
  return { ask, storage, secrets, posts, logs, shown, tick, start, settle, callsOf }
}

// No alerter: a Mac with it installed shows no real notification while the tests run.
useNotifyOptions({ alerter: null })
beforeEach(() => {
  failStatusBar = false
  fakeSlack()
})

test('connect: refuses bot tokens and missing scopes, keeps a good token in the keychain', async () => {
  const { ask, secrets, storage, posts } = fakeOrca()
  await assert.rejects(ask('ws.connect', { token: 'xoxb-1' }), /bot token/)
  await assert.rejects(ask('ws.connect', { token: 'abc' }), (e) => e.code === 'invalid_params')
  scopes = 'channels:read,users:read'
  await assert.rejects(ask('ws.connect', { token: 'xoxp-acme' }), /chat:write/)
  scopes = ALL_SCOPES
  const out = await ask('ws.connect', { token: '  Bearer xoxp-acme ' })
  assert.equal(out.workspace.teamId, 'T1')
  assert.equal(out.workspace.storedIn, 'keychain')
  assert.equal(secrets.get('token.T1'), 'xoxp-acme')
  assert.equal(storage.has('token.T1'), false)
  assert.equal(posts.at(-1).event, 'ws.changed')
  // A second workspace is added; connecting the first again replaces it, not duplicates.
  await ask('ws.connect', { token: 'xoxp-side' })
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.deepEqual((await ask('ws.list')).workspaces.map((w) => w.teamId), ['T2', 'T1'])
})

test('without a keychain the token goes to plugin storage; disconnect forgets it', async () => {
  const { ask, storage } = fakeOrca({ keychain: false })
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal(storage.get('token.T1'), 'xoxp-acme')
  const out = await ask('ws.disconnect', { teamId: 'T1' })
  assert.deepEqual(out.workspaces, [])
  assert.equal(storage.has('token.T1'), false)
  await assert.rejects(ask('team.load', { teamId: 'T1' }), (e) => e.code === 'not_permitted')
})

test('team.load: pages, kinds, deleted DMs out, cached, one call per token', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const [a, b] = await Promise.all([ask('team.load', { teamId: 'T1' }), ask('team.load', { teamId: 'T1' })])
  assert.deepEqual(a, b)
  assert.deepEqual(a.convs.map((c) => [c.id, c.kind]), [['C1', 'channel'], ['D1', 'dm'], ['G1', 'private'], ['M1', 'group']])
  assert.equal(a.convs[1].userId, 'U2')
  assert.equal(a.users.find((u) => u.id === 'U2').label, 'Robin V')
  assert.equal(a.users.find((u) => u.id === 'U1').label, 'Sam')
  assert.equal(a.selfId, 'U1')
  const before = calls.length
  await ask('team.load', { teamId: 'T1' })
  assert.equal(calls.length, before, 'cache reused')
  await ask('team.load', { teamId: 'T1', fresh: true })
  assert.ok(calls.length > before)
  assert.ok(calls.every((c) => c.method === 'auth.test' || c.auth === 'Bearer xoxp-acme'))
})

test('history.load: oldest first, bots, files, reactions, unknown people resolved once', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1' })
  const page = await ask('history.load', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual(page.messages.map((m) => m.ts), ['1.000001', '2.000002', '3.000003'])
  assert.equal(page.hasMore, true)
  const [parent, bot, last] = page.messages
  assert.deepEqual(parent.files.map(({ name, url, thumb, full, width, height }) => ({ name, url, thumb, full, width, height })), [
    { name: 'a.pdf', url: 'https://x/f', thumb: null, full: null, width: 0, height: 0 },
    { name: 'Deleted file', url: null, thumb: null, full: null, width: 0, height: 0 },
    { name: 'shot.png', url: null, thumb: 'https://files.slack.com/t/shot_360.png', full: 'https://files.slack.com/t/shot_360.png', width: 360, height: 200 },
    // External files and thumbnails off Slack's file host are never fetched with the token.
    { name: 'ext.png', url: null, thumb: null, full: null, width: 0, height: 0 },
    { name: 'odd.png', url: null, thumb: null, full: null, width: 0, height: 0 }
  ])
  assert.equal(parent.replyCount, 2)
  assert.equal(parent.edited, true)
  assert.equal(bot.botName, 'GitHub')
  assert.equal(bot.text, 'PR merged')
  assert.deepEqual(last.reactions, [{ name: '+1', count: 2, mine: true, users: ['U1', 'U2'] }])
  assert.deepEqual(page.users.map((u) => u.id), ['U7'])
  const infos = calls.filter((c) => c.method === 'users.info').length
  await ask('history.load', { teamId: 'T1', channel: 'C1' })
  assert.equal(calls.filter((c) => c.method === 'users.info').length, infos, 'known and unknown ids are not asked again')
  await ask('history.load', { teamId: 'T1', channel: 'C1', before: '1.000001' })
  assert.equal(calls.at(-1).params.latest, '1.000001')
  await assert.rejects(ask('history.load', { teamId: 'T1', channel: 'C1', before: 'x' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('history.load', { teamId: 'T1', channel: '../x' }), (e) => e.code === 'invalid_params')
})

test('errors: rate limit, missing scope, revoked token', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await assert.rejects(ask('history.load', { teamId: 'T1', channel: 'CRATE' }), (e) => e.code === 'rate_limited' && /7 s/.test(e.message))
  await assert.rejects(ask('history.load', { teamId: 'T1', channel: 'CSCOPE' }), (e) => e.code === 'not_permitted' && /groups:history/.test(e.message))
  await assert.rejects(ask('ws.connect', { token: 'xoxp-revoked' }), (e) => e.code === 'not_permitted')
})

test('send, reply in thread with broadcast, edit, delete', async () => {
  const { ask, posts } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await assert.rejects(ask('message.send', { teamId: 'T1', channel: 'C1', text: '   ' }), (e) => e.code === 'invalid_params')
  const sent = await ask('message.send', { teamId: 'T1', channel: 'C1', text: 'hi <@U2>' })
  assert.equal(sent.message.ts, '5.000005')
  assert.deepEqual(slackState.posted.at(-1), { channel: 'C1', text: 'hi <@U2>' })
  assert.deepEqual(posts.at(-1), { event: 'conv.touched', payload: { teamId: 'T1', channel: 'C1', threadTs: null } })
  await ask('message.send', { teamId: 'T1', channel: 'C1', text: 'r', threadTs: '1.000001', broadcast: true })
  assert.deepEqual(slackState.posted.at(-1), { channel: 'C1', text: 'r', thread_ts: '1.000001', reply_broadcast: 'true' })
  await ask('message.send', { teamId: 'T1', channel: 'C1', text: 'r', broadcast: true })
  assert.equal(slackState.posted.at(-1).reply_broadcast, undefined, 'broadcast only applies to thread replies')
  const edited = await ask('message.edit', { teamId: 'T1', channel: 'C1', ts: '5.000005', text: 'fixed' })
  assert.equal(edited.message.text, 'fixed')
  assert.equal(edited.message.edited, true)
  assert.equal(edited.message.user, 'U1')
  assert.deepEqual(await ask('message.delete', { teamId: 'T1', channel: 'C1', ts: '5.000005' }), { ok: true })
  const thread = await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '1.000001' })
  assert.deepEqual(thread.messages.map((m) => m.ts), ['1.000001', '1.500000'])
})

test('a rate limit while reading a big people list keeps the pages already read', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.bigTeam = true
  const team = await ask('team.load', { teamId: 'T1' })
  assert.deepEqual(team.users.map((u) => u.id), ['U1'])
  assert.equal(team.convs.length, 4)
})

test('people lookups: a rate limit retries later; found people come back after a worker restart', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.infoDown = true
  // No team.load first: as after a worker restart, the cache is empty.
  const first = await ask('history.load', { teamId: 'T1', channel: 'C1' })
  assert.ok(!first.users.some((u) => u.id === 'U7'))
  slackState.infoDown = false
  const second = await ask('history.load', { teamId: 'T1', channel: 'C1' })
  assert.ok(second.users.some((u) => u.id === 'U7'), 'retried after the rate limit')
  const asked = calls.filter((c) => c.method === 'users.info' && c.params.user === 'U404').length
  await ask('history.load', { teamId: 'T1', channel: 'C1' })
  assert.equal(calls.filter((c) => c.method === 'users.info' && c.params.user === 'U404').length, asked, 'user_not_found is asked once')
  assert.ok((await ask('history.load', { teamId: 'T1', channel: 'C1' })).users.some((u) => u.id === 'U7'), 'found people are sent again')
})

test('a team load that started before a disconnect does not come back into the cache', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const loading = ask('team.load', { teamId: 'T1' })
  await ask('ws.disconnect', { teamId: 'T1' })
  await assert.rejects(loading, (e) => e.code === 'conflict' || e.code === 'not_permitted')
})

// ---------- v0.2 ----------

const hit = (channel, ts, user, text = 'hi', thread, kind = null) => ({ channel, ts, threadTs: thread ?? null, user, botName: user ? null : 'bot', text, kind })

test('toHit: thread from the permalink, bots, bad rows dropped', () => {
  assert.deepEqual(toHit({ channel: { id: 'C1' }, ts: '2.000002', user: 'U2', text: 'r', permalink: 'https://x.slack.com/archives/C1/p2000002?thread_ts=1.000001&cid=C1' }), hit('C1', '2.000002', 'U2', 'r', '1.000001'))
  assert.equal(toHit({ type: 'im', channel: { id: 'D1' }, ts: '1.000001', user: 'U2' }).kind, 'dm')
  assert.equal(toHit({ type: 'mpim', channel: { id: 'G1', is_mpim: true }, ts: '1.000001', user: 'U2' }).kind, 'group')
  assert.equal(toHit({ channel: { id: 'C1' }, ts: '3.000003', user: '', username: 'GitHub', text: 'x' }).botName, 'GitHub')
  assert.equal(toHit({ channel: {}, ts: '1.0' }), null)
})

test('compute: unread after both marks, threads only when you are in them, mentions alert once', () => {
  const kinds = new Map([['C1', 'channel'], ['D1', 'dm'], ['C2', 'channel']])
  const hits = [
    hit('C1', '10.000001', 'U2', 'old'),
    hit('C1', '12.000001', 'U2', 'new <@U1>'),
    hit('C1', '13.000001', 'U3', 'newer'),
    hit('C1', '9.000001', 'U1', 'mine, older'),
    hit('D1', '11.000001', 'U2', 'dm'),
    hit('C2', '20.000001', 'U2', 'reply to me', '5.000001'),
    hit('C2', '19.000001', 'U1', 'my reply', '5.000001'),
    hit('C2', '21.000001', 'U2', 'other thread', '6.000001'),
    hit('C9', '30.000001', 'U2', 'not a member')
  ]
  const state = { ...emptyState(), seen: { C1: '11.000001' }, baselined: true }
  const out = compute(hits, state, 'U1', kinds, { D1: '10.000001' })
  assert.deepEqual(out.convs.map((x) => [x.channel, x.count, x.mention, x.latestTs]), [['C1', 2, true, '13.000001'], ['D1', 1, true, '11.000001']])
  assert.equal(out.convs[0].preview.text, 'newer')
  assert.deepEqual(out.threads.map((x) => [x.channel, x.threadTs, x.count]), [['C2', '5.000001', 1]])
  assert.deepEqual(out.alerts.map((h) => h.ts).sort(), ['11.000001', '12.000001'])
  // Slack's own read mark also counts.
  assert.deepEqual(compute(hits, state, 'U1', kinds, { D1: '11.000001', C1: '13.000001' }).convs.map((x) => x.channel), [])
  // Shown once: notified marks keep them from alerting again.
  assert.deepEqual(compute(hits, { ...state, notified: ['C1:12.000001', 'D1:11.000001'] }, 'U1', kinds, {}).alerts, [])
  // A muted channel: only a mention counts, and the threads you are in still do.
  const quiet = compute(hits.filter((h) => h.ts !== '12.000001'), state, 'U1', kinds, { D1: '10.000001' }, new Set(['C1', 'C2']))
  assert.deepEqual(quiet.convs.map((x) => x.channel), ['D1'])
  assert.equal(quiet.threads.length, 1)
  assert.deepEqual(compute(hits, state, 'U1', kinds, { D1: '10.000001' }, new Set(['C1'])).convs.map((x) => [x.channel, x.count]), [['C1', 1], ['D1', 1]])
  // @here in a muted channel does not count; only your name does.
  const here = [hit('C1', '14.000001', 'U2', '<!here> standup')]
  assert.deepEqual(compute(here, state, 'U1', kinds, {}, new Set(['C1'])).convs, [])
  assert.deepEqual(compute(here, state, 'U1', kinds, {}, new Set(['C1'])).alerts, [])
})

test('compute: your own message marks what came before as read; a new DM is known from the match', () => {
  const kinds = new Map([['C1', 'channel']])
  const state = { ...emptyState(), baselined: true }
  const hits = [hit('C1', '10.000001', 'U2', 'q'), hit('C1', '11.000001', 'U1', 'my answer'), hit('C1', '12.000001', 'U2', 'after')]
  assert.deepEqual(compute(hits, state, 'U1', kinds, {}).convs.map((x) => [x.channel, x.count]), [['C1', 1]])
  // A DM the cached list does not have yet still counts and alerts; an unknown channel does not.
  const fresh = [hit('D9', '20.000001', 'U5', 'first DM', null, 'dm'), hit('C7', '21.000001', 'U5', 'not my channel')]
  const out = compute(fresh, state, 'U1', kinds, {})
  assert.deepEqual(out.convs.map((x) => x.channel), ['D9'])
  assert.deepEqual(out.alerts.map((h) => h.channel), ['D9'])
})

test('baseline: a first look marks everything read except what Slack says, and alerts nothing', () => {
  const kinds = new Map([['C1', 'channel'], ['D1', 'dm']])
  const hits = [hit('C1', '10.000001', 'U2'), hit('D1', '11.000001', 'U2'), hit('C1', '12.000001', 'U2', 'r', '9.000001')]
  const first = baseline(hits, emptyState(), { D1: '10.000001' })
  assert.equal(first.baselined, true)
  const out = compute(hits, first, 'U1', kinds, { D1: '10.000001' })
  assert.deepEqual(out.convs.map((x) => x.channel), ['D1'], 'the DM Slack calls unread stays unread')
  assert.deepEqual(out.alerts, [], 'no flood of notifications on install')
})

test('plainLine and sinceDay', () => {
  const team = { users: [{ id: 'U2', label: 'Robin' }], convs: [], selfId: 'U1' }
  assert.equal(readable('hi <@U2> in <#C1|general> <!here> <https://x.io|doc> a &amp; b *bold* _it_', team, null), 'hi @Robin in #general @here doc a & b bold it')
  assert.equal(sinceDay(new Date(2026, 11, 1, 10)), '2026-11-29')
})

test('activity loop: searches, finds what is new, notifies mentions, badges per workspace', async () => {
  const { ask, tick, shown, posts } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '100.000001', user: 'U2', text: 'before install' }]
  await tick()
  assert.equal(shown.length, 0, 'the first look sets the marks')
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '100.000001', user: 'U2', text: 'before install' },
    { channel: { id: 'C1' }, ts: '200.000001', user: 'U2', text: 'ping <@U1>' }
  ]
  await tick()
  const { activity, totals } = await ask('activity.get', { teamId: 'T1' })
  assert.deepEqual(activity.convs.map((x) => [x.channel, x.count, x.mention]), [['C1', 1, true]])
  assert.deepEqual(totals.T1, { unread: 1, mentions: 1 })
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, 'Slack')
  assert.equal(shown[0].body, 'Robin V · #general · Acme\nping @Sam')
  assert.ok(posts.some((p) => p.event === 'activity.changed'))
  await tick()
  assert.equal(shown.length, 1, 'not notified twice')
  // Reading it clears it, in the plugin and in Slack.
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '200.000001' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs, [])
  assert.deepEqual(calls.filter((c) => c.method === 'conversations.mark').at(-1).params, { channel: 'C1', ts: '200.000001' })
})

test('To read: the newest message is unread again, in the plugin and in Slack', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '3.000003', user: 'U2', text: 'newest' }]
  await tick()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs, [])
  slackState.lastRead = { C1: '3.000003' }
  await ask('conv.unread', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count]), [['C1', 1]])
  assert.deepEqual(calls.filter((c) => c.method === 'conversations.mark').at(-1).params, { channel: 'C1', ts: '3.000002' })
  // The next search keeps it unread; reading it again clears it.
  await tick()
  assert.equal((await ask('activity.get', { teamId: 'T1' })).activity.convs.length, 1)
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs, [])
  await assert.rejects(ask('conv.unread', { teamId: 'T1', channel: 'c-1' }), (e) => e.code === 'invalid_params')
})

test('To read: older unread messages stay unread (the mark never moves forward)', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '1.000000', user: 'U2', text: 'seen at install' }]
  await tick()
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '2.100000', user: 'U2', text: 'one' },
    { channel: { id: 'C1' }, ts: '2.200000', user: 'U2', text: 'two' },
    { channel: { id: 'C1' }, ts: '3.000003', user: 'U2', text: 'three' }
  ]
  await tick()
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count]), [['C1', 3]])
  const marksBefore = calls.filter((c) => c.method === 'conversations.mark').length
  await ask('conv.unread', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count]), [['C1', 3]])
  assert.equal(calls.filter((c) => c.method === 'conversations.mark').length, marksBefore, 'no mark sent to Slack')
})

test('To read: no known read mark leaves both marks alone', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  // Only C2 is in the first look: C1 gets no plugin mark, and Slack gives no last_read.
  slackState.matches = [{ channel: { id: 'C2' }, ts: '1.000000', user: 'U2', text: 'other channel' }]
  await tick()
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '2.100000', user: 'U2', text: 'one' },
    { channel: { id: 'C1' }, ts: '2.200000', user: 'U2', text: 'two' },
    { channel: { id: 'C1' }, ts: '3.000003', user: 'U2', text: 'three' }
  ]
  await tick()
  const count = async () => (await ask('activity.get', { teamId: 'T1' })).activity.convs.filter((x) => x.channel === 'C1').map((x) => x.count)
  assert.deepEqual(await count(), [3])
  const marksBefore = calls.filter((c) => c.method === 'conversations.mark').length
  assert.deepEqual(await ask('conv.unread', { teamId: 'T1', channel: 'C1' }), { ok: true, unread: false })
  assert.deepEqual(await count(), [3])
  assert.equal(calls.filter((c) => c.method === 'conversations.mark').length, marksBefore, 'no mark sent to Slack')
})

test('To read: skips your own messages and joins; only your own messages: no mark', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '2.500000', user: 'U2', text: 'theirs' }]
  await tick()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  slackState.lastRead = { C1: '3.000003' }
  slackState.history = [
    { ts: '3.000003', user: 'U1', text: 'mine' },
    { ts: '2.900000', user: 'U3', subtype: 'channel_join', text: 'joined' },
    { ts: '2.500000', user: 'U2', text: 'theirs' }
  ]
  await ask('conv.unread', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual(calls.filter((c) => c.method === 'conversations.mark').at(-1).params, { channel: 'C1', ts: '2.499999' })
  const marksBefore = calls.filter((c) => c.method === 'conversations.mark').length
  slackState.history = [{ ts: '4.000000', user: 'U1', text: 'mine again' }]
  await ask('conv.unread', { teamId: 'T1', channel: 'C1' })
  assert.equal(calls.filter((c) => c.method === 'conversations.mark').length, marksBefore, 'nothing to leave unread')
})

test("To read: Slack's own older unread mark wins; the plugin follows it", async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '1.000000', user: 'U2', text: 'seen at install' }]
  await tick()
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '2.100000', user: 'U2', text: 'one' },
    { channel: { id: 'C1' }, ts: '2.200000', user: 'U2', text: 'two' },
    { channel: { id: 'C1' }, ts: '3.000003', user: 'U2', text: 'three' }
  ]
  await tick()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs, [])
  // Then "Mark unread" in Slack itself, on an older message.
  slackState.lastRead = { C1: '2.000000' }
  const marksBefore = calls.filter((c) => c.method === 'conversations.mark').length
  assert.deepEqual(await ask('conv.unread', { teamId: 'T1', channel: 'C1' }), { ok: true, unread: true })
  assert.equal(calls.filter((c) => c.method === 'conversations.mark').length, marksBefore, 'Slack left as it is')
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count]), [['C1', 3]])
})

test('To read: Slack does not tell its mark: only the plugin goes back, Slack is left as is', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '3.000003', user: 'U2', text: 'newest' }]
  await tick()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  const marksBefore = calls.filter((c) => c.method === 'conversations.mark').length
  assert.deepEqual(await ask('conv.unread', { teamId: 'T1', channel: 'C1' }), { ok: true, unread: false })
  assert.equal(calls.filter((c) => c.method === 'conversations.mark').length, marksBefore, 'no blind mark sent to Slack')
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count]), [['C1', 1]])
})

test('To read: a thread reply also sent to the channel is not the message left unread', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '2.500000', user: 'U2', text: 'theirs' }]
  await tick()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  slackState.lastRead = { C1: '3.000003' }
  slackState.history = [
    { ts: '3.000003', user: 'U2', text: 'broadcast', subtype: 'thread_broadcast', thread_ts: '1.000000' },
    { ts: '2.500000', user: 'U2', text: 'theirs' }
  ]
  await ask('conv.unread', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual(calls.filter((c) => c.method === 'conversations.mark').at(-1).params, { channel: 'C1', ts: '2.499999' })
})

test('tsBefore: one microsecond earlier, across a second', () => {
  assert.equal(tsBefore('1700000000.000100'), '1700000000.000099')
  assert.equal(tsBefore('1700000000.000000'), '1699999999.999999')
  assert.equal(tsBefore('5.1'), '5.099999')
  assert.equal(tsBefore('0.000000'), '0.000000')
})

test('activity loop: falls back to "* after:" when a date-only query finds nothing', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.searchNeedsStar = true
  slackState.matches = [{ channel: { id: 'C1' }, ts: '100.000001', user: 'U2', text: 'x' }]
  await tick()
  const queries = calls.filter((c) => c.method === 'search.messages').map((c) => c.params.query)
  assert.ok(queries[0].startsWith('after:'))
  assert.ok(queries.at(-1).startsWith('* after:'))
  await tick()
  assert.ok(calls.filter((c) => c.method === 'search.messages').at(-1).params.query.startsWith('* after:'), 'the working form is kept')
})

test('disconnect clears the activity and its badge', async () => {
  const { ask, tick, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  await flushWrites()
  assert.ok(storage.has('activity.T1'))
  await ask('ws.disconnect', { teamId: 'T1' })
  assert.equal(storage.has('activity.T1'), false)
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).totals, {})
})

test('conv.open, reactions, thumbnails', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1' })
  assert.deepEqual((await ask('conv.open', { teamId: 'T1', userId: 'U9' })).conv, { id: 'D77', kind: 'dm', name: '', userId: 'U9' })
  assert.ok((await ask('team.load', { teamId: 'T1' })).convs.some((c) => c.id === 'D77'), 'the new DM is in the cached list')
  slackState.reacted = true
  assert.deepEqual(await ask('reaction.set', { teamId: 'T1', channel: 'C1', ts: '1.000001', name: '+1', on: true }), { ok: true })
  assert.deepEqual(await ask('reaction.set', { teamId: 'T1', channel: 'C1', ts: '1.000001', name: 'thumbsup::skin-tone-3', on: false }), { ok: true })
  await assert.rejects(ask('reaction.set', { teamId: 'T1', channel: 'C1', ts: '1.000001', name: '<script>', on: true }), (e) => e.code === 'invalid_params')
  const thumb = await ask('file.thumb', { teamId: 'T1', url: 'https://files.slack.com/files-tmb/T1-F1/a_360.png' })
  assert.equal(thumb.dataUrl, 'data:image/png;base64,iVBORw==')
  assert.equal(calls.at(-1).auth, 'Bearer xoxp-acme')
  await assert.rejects(ask('file.thumb', { teamId: 'T1', url: 'https://evil.example/a.png' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('file.thumb', { teamId: 'T1', url: 'https://files.slack.com.evil.example/a.png' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('file.thumb', { teamId: 'T1', url: 'https://files.slack.com/huge.png' }), (e) => e.code === 'too_large')
})

test('emoji.reactions: counts only the reactions you gave, over the pages; no reactions:read is not an error', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.deepEqual(await ask('emoji.reactions', { teamId: 'T1' }), { scope: false, counts: {}, items: 0, truncated: false })
  slackState.reactionsRead = true
  const got = await ask('emoji.reactions', { teamId: 'T1' })
  assert.deepEqual(got, { scope: true, counts: { '+1': 2, rocket: 1, tada: 1, wave: 1, '+1::skin-tone-3': 1, fire: 1 }, items: 5, truncated: false })
  const asked = calls.filter((c) => c.method === 'reactions.list')
  assert.deepEqual([asked.at(-1).params.full, asked.at(-1).params.limit, asked.at(-1).params.cursor], ['true', '100', 'r2'])
  // Slack slows down after the first page: what came is marked cut, so the panel reads again later.
  slackState.reactionsLimited = true
  assert.equal((await ask('emoji.reactions', { teamId: 'T1' })).truncated, true)
})

test('upload: pieces join, one complete call with the comment and thread, bad hosts refused', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const bytes = new Uint8Array(1000).map((_, i) => i % 256)
  const b64 = (u) => Buffer.from(u).toString('base64')
  await ask('upload.chunk', { uploadId: 'aaaaaaaa-1', index: 0, data: b64(bytes.subarray(0, 600)) })
  await ask('upload.chunk', { uploadId: 'aaaaaaaa-1', index: 1, data: b64(bytes.subarray(600)) })
  await ask('upload.send', { teamId: 'T1', channel: 'C1', threadTs: '1.000001', text: 'see <@U2>', files: [{ uploadId: 'aaaaaaaa-1', name: '../shot.png', size: 1000 }] })
  const put = calls.find((c) => c.method === 'FILE POST')
  assert.equal(put.size, 1000)
  assert.deepEqual(JSON.parse(slackState.completed.files), [{ id: 'F11', title: '.._shot.png' }])
  assert.equal(slackState.completed.thread_ts, '1.000001')
  assert.equal(slackState.completed.initial_comment, 'see <@U2>')
  await assert.rejects(ask('upload.send', { teamId: 'T1', channel: 'C1', files: [{ uploadId: 'aaaaaaaa-1', name: 'x', size: 1000 }] }), (e) => e.code === 'conflict', 'pieces are gone after a send')
  await ask('upload.chunk', { uploadId: 'bbbbbbbb-2', index: 0, data: b64(bytes) })
  await assert.rejects(ask('upload.send', { teamId: 'T1', channel: 'C1', files: [{ uploadId: 'bbbbbbbb-2', name: 'x', size: 999 }] }), /incomplete/)
  await ask('upload.chunk', { uploadId: 'cccccccc-3', index: 0, data: b64(bytes) })
  slackState.badUploadHost = true
  await assert.rejects(ask('upload.send', { teamId: 'T1', channel: 'C1', files: [{ uploadId: 'cccccccc-3', name: 'x', size: 1000 }] }), /not its file host/)
  assert.ok(!calls.some((c) => String(c.url ?? '').includes('evil')), 'the token never goes to another host')
})

test('a read mark set while a search runs is kept', async () => {
  const { ask, tick, start, settle } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  slackState.matches = [{ channel: { id: 'C1' }, ts: '300.000001', user: 'U2', text: 'new' }]
  let release
  slackState.gate = new Promise((r) => (release = r))
  start()
  await settle()
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '300.000001' })
  slackState.gate = null
  release()
  await settle()
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs, [], 'the search did not bring it back')
})

test('a disconnect during a search leaves no badge and no stored state', async () => {
  const { ask, start, settle, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '300.000001', user: 'U2', text: 'new' }]
  let release
  slackState.gate = new Promise((r) => (release = r))
  start()
  await settle()
  await ask('ws.disconnect', { teamId: 'T1' })
  slackState.gate = null
  release()
  await settle()
  assert.equal(storage.has('activity.T1'), false)
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).totals, {})
})

test('Slack read marks: asked for DMs only, and an answer is kept a minute', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '300.000001', user: 'U2', text: 'channel' },
    { type: 'im', channel: { id: 'D1' }, ts: '301.000001', user: 'U2', text: 'dm' }
  ]
  await tick()
  await tick()
  const asked = calls.filter((c) => c.method === 'conversations.info').map((c) => c.params.channel)
  assert.deepEqual(asked, ['D1'])
})

test('the query form is not fixed while both forms find nothing', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.onlyBare = true
  await tick()
  slackState.matches = [{ channel: { id: 'C1' }, ts: '300.000001', user: 'U2', text: 'x' }]
  await tick()
  assert.ok(calls.filter((c) => c.method === 'search.messages').at(-1).params.query.startsWith('after:'), 'the date-only form is still tried')
})

test('no desktop notification for the chat open in a visible panel', async () => {
  const { ask, tick, shown } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  await ask('conv.focus', { teamId: 'T1', channel: 'D1' })
  slackState.matches = [
    { type: 'im', channel: { id: 'D1' }, ts: '400.000001', user: 'U2', text: 'open chat' },
    { type: 'im', channel: { id: 'D2' }, ts: '401.000001', user: 'U2', text: 'other chat' }
  ]
  await tick()
  assert.deepEqual(shown.map((n) => n.body.split('\n').at(-1)), ['other chat'])
  // The chat that was notified is the one a returning panel opens; the open one is never a target.
  assert.deepEqual((await ask('notify.pending', undefined)).target, { teamId: 'T1', channel: 'D2', ts: '401.000001', threadTs: null })
})

test('a burst: the three newest messages, after one count of the rest; the newest waits for the panel', async () => {
  const { ask, tick, shown } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  // Search answers newest first.
  slackState.matches = [5, 4, 3, 2, 1].map((n) => ({ type: 'im', channel: { id: 'D1' }, ts: `60${n}.000001`, user: 'U2', text: `m${n}` }))
  await tick()
  assert.deepEqual(
    shown.map((n) => n.body.split('\n').at(-1)),
    ['2 more messages for you', 'm3', 'm4', 'm5']
  )
  assert.equal(shown[0].title, 'Slack')
  assert.equal(shown[0].body, 'Acme\n2 more messages for you')
  assert.deepEqual((await ask('notify.pending', undefined)).target, { teamId: 'T1', channel: 'D1', ts: '605.000001', threadTs: null })
})

test('status bar: unread DMs and mentions of every workspace, hidden at none, asked only on a change', async () => {
  const { ask, tick, callsOf } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  assert.deepEqual(callsOf('statusBar.update'), [{ id: 'unread', visible: false }], 'a new worker hides what an earlier one showed')
  slackState.matches = [
    { type: 'im', channel: { id: 'D1' }, ts: '700.000001', user: 'U2', text: 'dm' },
    { channel: { id: 'C1' }, ts: '701.000001', user: 'U2', text: 'ping <@U1>' },
    { channel: { id: 'C1' }, ts: '699.000001', user: 'U2', text: 'no mention' }
  ]
  await tick()
  assert.deepEqual(callsOf('statusBar.update').at(-1), { id: 'unread', text: '# 2', visible: true, tooltip: '2 unread DMs and mentions' })
  await tick()
  assert.equal(callsOf('statusBar.update').length, 2, 'same count: not asked again')
  await ask('conv.read', { teamId: 'T1', channel: 'D1', ts: '700.000001' })
  assert.equal(callsOf('statusBar.update').at(-1).text, '# 1')
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '701.000001' })
  assert.deepEqual(callsOf('statusBar.update').at(-1), { id: 'unread', visible: false })
})

test('status bar: a failed update is logged, never thrown, and asked again on the next change', async () => {
  const { ask, tick, callsOf } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  failStatusBar = true
  slackState.matches = [{ type: 'im', channel: { id: 'D1' }, ts: '800.000001', user: 'U2', text: 'dm' }]
  await tick()
  assert.equal(callsOf('statusBar.update').length, 2)
  failStatusBar = false
  await ask('conv.read', { teamId: 'T1', channel: 'D1', ts: '800.000001' })
  assert.deepEqual(callsOf('statusBar.update').at(-1), { id: 'unread', visible: false })
})

test('the search runs from the worker’s own clock, with no panel open', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  await first.tick()
  // Orca awaits deactivate before it starts a new worker: what waited is written.
  await deactivate()
  // A new worker (Orca started it for the status bar item): no panel ever asks anything.
  const { tick, shown, callsOf } = fakeOrca({ storage: first.storage, secrets: first.secrets })
  const before = calls.filter((c) => c.method === 'search.messages').length
  slackState.matches = [{ type: 'im', channel: { id: 'D1' }, ts: '900.000001', user: 'U2', text: 'while away' }]
  await tick()
  assert.ok(calls.filter((c) => c.method === 'search.messages').length > before, 'searched without a panel')
  assert.deepEqual(shown.map((n) => n.body.split('\n').at(-1)), ['while away'])
  assert.equal(callsOf('statusBar.update').at(-1).text, '# 1')
})

test('notification text: who, where, readable text, and the chat (or thread) it opens', async () => {
  const logic = await loadTextLogic()
  assert.ok(logic, "the panel's text helpers load in the worker")
  const ws = { teamId: 'T1', name: 'Acme' }
  const team = {
    selfId: 'U1',
    users: [
      { id: 'U1', handle: 'sam', label: 'Sam' },
      { id: 'U2', handle: 'robin', label: 'Robin V' }
    ],
    convs: [
      { id: 'C1', kind: 'channel', name: 'general', userId: null },
      { id: 'D1', kind: 'dm', name: '', userId: 'U2' },
      { id: 'M1', kind: 'group', name: 'mpdm-sam--robin-1', userId: null }
    ]
  }
  const hit = (over) => ({ channel: 'C1', ts: '200.000001', threadTs: null, user: 'U2', botName: null, text: '', kind: null, ...over })

  const channel = noteOf(hit({ text: '*Ship* it <@U1> in <#C1> :tada: &amp; `go`' }), ws, team, logic)
  assert.deepEqual(channel, {
    title: 'Robin V',
    subtitle: '#general · Acme',
    body: 'Ship it @Sam in #general 🎉 & go',
    target: { teamId: 'T1', channel: 'C1', ts: '200.000001', threadTs: null },
    group: 'T1:C1'
  })

  const dm = noteOf(hit({ channel: 'D1', text: 'hi _there_' }), ws, team, logic)
  assert.equal(dm.title, 'Robin V')
  assert.equal(dm.subtitle, 'Direct message · Acme')
  assert.equal(dm.body, 'hi there')
  assert.deepEqual(dm.target, { teamId: 'T1', channel: 'D1', ts: '200.000001', threadTs: null })
  assert.equal(dm.group, 'T1:D1')

  // A DM the team list does not know yet: the kind comes from the search match.
  assert.equal(noteOf(hit({ channel: 'D7', kind: 'dm', text: 'x' }), ws, team, logic).subtitle, 'Direct message · Acme')
  assert.equal(noteOf(hit({ channel: 'M1', text: 'x' }), ws, team, logic).subtitle, 'Group DM · Acme')

  const reply = noteOf(hit({ ts: '300.000001', threadTs: '200.000001', text: 'agreed' }), ws, team, logic)
  assert.equal(reply.subtitle, '#general · Acme · thread')
  assert.deepEqual(reply.target, { teamId: 'T1', channel: 'C1', ts: '300.000001', threadTs: '200.000001' })
  // A thread parent (threadTs = ts) is not a reply.
  assert.equal(noteOf(hit({ threadTs: '200.000001', text: 'x' }), ws, team, logic).target.threadTs, null)

  assert.equal(noteOf(hit({ file: 'image' }), ws, team, logic).body, '🖼 image')
  assert.equal(noteOf(hit({ file: 'file' }), ws, team, logic).body, '📎 file')
  assert.equal(noteOf(hit({ user: null, botName: 'GitHub', text: 'PR merged' }), ws, team, logic).title, 'GitHub')
  // Without the panel's helpers the text still reads.
  assert.equal(noteOf(hit({ text: '*Ship* it <@U1>' }), ws, team, null).body, 'Ship it @Sam')

  assert.equal(toHit({ channel: { id: 'C1' }, ts: '1.1', user: 'U2', text: '', files: [{ name: 'a.pdf' }, { name: 'b.png', mimetype: 'image/png' }] }).file, 'image')
  assert.equal(toHit({ channel: { id: 'C1' }, ts: '1.1', user: 'U2', text: '', files: [{ name: 'a.pdf', mimetype: 'application/pdf' }] }).file, 'file')
  assert.equal(toHit({ channel: { id: 'C1' }, ts: '1.1', user: 'U2', text: 'x' }).file, undefined)
})

test("without alerter (Linux): Orca's notification: the app as title, who and where over the text, and the target waits once", async () => {
  const { ask, tick, shown } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  assert.equal((await ask('notify.pending', undefined)).target, null, 'nothing waits before a notification')
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '500.000001', user: 'U2', text: 'reply for <@U1>', permalink: 'https://acme.slack.com/archives/C1/p500000001?thread_ts=450.000001' },
    { type: 'im', channel: { id: 'D1' }, ts: '490.000001', user: 'U2', text: '', files: [{ name: 'shot.png', mimetype: 'image/png' }] }
  ]
  await tick()
  assert.deepEqual(shown, [
    { title: 'Slack', body: 'Robin V · Direct message · Acme\n🖼 image' },
    { title: 'Slack', body: 'Robin V · #general · Acme · thread\nreply for @Sam' }
  ])
  // The newest one is the target a returning panel opens, and only once.
  assert.deepEqual((await ask('notify.pending', undefined)).target, { teamId: 'T1', channel: 'C1', ts: '500.000001', threadTs: '450.000001' })
  assert.equal((await ask('notify.pending', undefined)).target, null)
})

test('file fetches refuse redirects; deactivate stops the loop', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('file.thumb', { teamId: 'T1', url: 'https://files.slack.com/t/a.png' })
  assert.equal(calls.at(-1).redirect, 'error')
  assert.ok(calls.filter((c) => c.method === 'auth.test').every((c) => c.redirect === 'error'))
  let cleared = 0
  const realClear = globalThis.clearInterval
  globalThis.clearInterval = () => void cleared++
  try {
    deactivate()
  } finally {
    globalThis.clearInterval = realClear
  }
  assert.equal(cleared, 1)
})

test('an upload whose panel gave up does not post the message', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('upload.chunk', { uploadId: 'dddddddd-4', index: 0, data: Buffer.from('abc').toString('base64') })
  const gaveUp = new AbortController()
  gaveUp.abort()
  slackState.completed = null
  await assert.rejects(
    ask('upload.send', { teamId: 'T1', channel: 'C1', files: [{ uploadId: 'dddddddd-4', name: 'a', size: 3 }] }, gaveUp.signal),
    (e) => e.code === 'timeout'
  )
  assert.equal(slackState.completed, null)
})

test('a failed refresh of an old channel list does not stop the notifications', async () => {
  const { ask, tick, shown } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  slackState.convsDown = true
  slackState.matches = [{ type: 'im', channel: { id: 'D1', is_im: true }, ts: '500.000001', user: 'U2', text: 'still here' }]
  const realNow = Date.now
  Date.now = () => realNow() + 30 * 60_000
  try {
    await tick()
  } finally {
    Date.now = realNow
  }
  assert.ok(calls.some((c) => c.method === 'users.conversations' && slackState.convsDown), 'the old list was refreshed')
  const { activity } = await ask('activity.get', { teamId: 'T1' })
  assert.equal(activity.error, null)
  assert.deepEqual(shown.map((n) => n.body.split('\n').at(-1)), ['still here'])
})

test('the scopes the worker checks are exactly the manifest scopes', async () => {
  const { readFile } = await import('node:fs/promises')
  const file = JSON.parse(await readFile(new URL('../slack-app-manifest.json', import.meta.url), 'utf8'))
  assert.deepEqual([...SCOPES, ...OPTIONAL_SCOPES].sort(), [...file.oauth_config.scopes.user].sort())
})

test('first look v2: recent replies in your threads stay new; Slack channel marks count; nothing alerts', () => {
  const now = 1_000_000 * 1000
  const recent = `${1_000_000 - 3600}.000001`
  const old = `${1_000_000 - 3 * 86400}.000001`
  const kinds = new Map([['C1', 'channel'], ['C2', 'channel']])
  const hits = [
    hit('C1', recent, 'U2', 'reply in my thread', '5.000001'),
    hit('C1', '5.000002', 'U1', 'my reply', '5.000001'),
    hit('C1', old, 'U2', 'old reply in my thread', '6.000001'),
    hit('C1', '6.000002', 'U1', 'my other reply', '6.000001'),
    hit('C1', recent.replace('.000001', '.000009'), 'U3', 'someone else\'s thread', '7.000001'),
    hit('C2', '50.000001', 'U2', 'unread in Slack'),
    hit('C1', '40.000001', 'U2', 'read in Slack')
  ]
  const state = baseline(hits, emptyState(), { C2: '10.000001' }, 'U1', now)
  assert.equal(state.v, STATE_VERSION)
  const out = compute(hits, state, 'U1', kinds, { C2: '10.000001' })
  assert.deepEqual(out.threads.map((x) => x.threadTs), ['5.000001'])
  assert.deepEqual(out.convs.map((x) => x.channel), ['C2'])
  assert.deepEqual(out.alerts, [])
})

test('a state saved by an older version looks again, without alerting twice', async () => {
  const { ask, tick, storage, shown } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  storage.set('activity.T1', { seen: { C1: '999.000001' }, threadSeen: {}, notified: ['D1:401.000001'], baselined: true })
  slackState.matches = [{ type: 'im', channel: { id: 'D1', is_im: true }, ts: '401.000001', user: 'U2', text: 'old dm' }]
  slackState.lastRead = { D1: '400.000001' }
  await tick()
  await flushWrites()
  const saved = storage.get('activity.T1')
  assert.equal(saved.v, STATE_VERSION)
  assert.equal(saved.seen.C1, undefined, 'old marks are gone')
  const { activity } = await ask('activity.get', { teamId: 'T1' })
  assert.deepEqual(activity.convs.map((x) => x.channel), ['D1'], 'the DM unread in Slack shows')
  assert.equal(shown.length, 0, 'already notified before: no second alert')
  assert.equal(activity.scanned, 1)
})

test('Mark as read: New read here and in Slack, Thread read here', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  slackState.matches = [
    { type: 'im', channel: { id: 'D1', is_im: true }, ts: '600.000001', user: 'U2', text: 'a' },
    { channel: { id: 'C1' }, ts: '601.000001', user: 'U2', text: 'mention <@U1>', permalink: 'https://x/archives/C1/p601000001?thread_ts=590.000001&cid=C1' }
  ]
  await tick()
  let { activity } = await ask('activity.get', { teamId: 'T1' })
  assert.equal(activity.convs.length, 1)
  assert.equal(activity.threads.length, 1)
  await ask('activity.readAll', { teamId: 'T1', part: 'convs' })
  await ask('activity.readAll', { teamId: 'T1', part: 'threads' })
  activity = (await ask('activity.get', { teamId: 'T1' })).activity
  assert.deepEqual([activity.convs, activity.threads], [[], []])
  assert.deepEqual(calls.filter((c) => c.method === 'conversations.mark').map((c) => c.params), [{ channel: 'D1', ts: '600.000001' }])
  await assert.rejects(ask('activity.readAll', { teamId: 'T1', part: 'all' }), (e) => e.code === 'invalid_params')
})

test('Mute: a muted channel leaves New and the badges, is kept in storage, and comes back unmuted', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  slackState.matches = [{ channel: { id: 'C1' }, ts: '800.000001', user: 'U2', text: 'deploy failed' }]
  await tick()
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => x.channel), ['C1'])
  assert.deepEqual((await ask('conv.mute', { teamId: 'T1', channel: 'C1', muted: true })).muted, ['C1'])
  let answer = await ask('activity.get', { teamId: 'T1' })
  assert.deepEqual([answer.activity.convs, answer.activity.muted, answer.totals.T1.unread], [[], ['C1'], 0])
  // Two quick clicks: both land.
  await Promise.all([ask('conv.mute', { teamId: 'T1', channel: 'C2', muted: true }), ask('conv.mute', { teamId: 'T1', channel: 'C1', muted: false })])
  answer = await ask('activity.get', { teamId: 'T1' })
  assert.deepEqual([answer.activity.muted, answer.activity.convs.map((x) => x.channel)], [['C2'], ['C1']])
  await assert.rejects(ask('conv.mute', { teamId: 'T1', channel: 'C1', muted: 'yes' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('conv.mute', { teamId: 'T9', channel: 'C1', muted: true }), (e) => e.code === 'invalid_params')
})

test('search.run finds messages in the whole workspace, newest first, with the people in them', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [
    { channel: { id: 'C7', name: 'design' }, ts: '900.000001', user: 'U8', text: 'budget is <@U2>' },
    { channel: { id: 'G1', name: 'web', is_private: true }, ts: '800.000001', user: 'U2', text: 'reply', permalink: 'https://acme.slack.com/archives/G1/p800000001?thread_ts=700.000001&cid=G1' },
    { channel: { id: 'D1', name: 'U2', is_im: true }, ts: '600.000001', user: 'U2', text: '', files: [{ name: 'budget.pdf' }] },
    { channel: {}, ts: '500.000001', text: 'no channel' }
  ]
  const page = await ask('search.run', { teamId: 'T1', query: '  budget ' })
  const call = calls.findLast((c) => c.method === 'search.messages')
  assert.deepEqual([call.params.query, call.params.sort, call.params.sort_dir, call.params.page], ['budget', 'timestamp', 'desc', '1'])
  assert.deepEqual(
    page.hits.map((x) => [x.channel, x.kind, x.threadTs, x.text]),
    [
      ['C7', 'channel', null, 'budget is <@U2>'],
      ['G1', 'private', '700.000001', 'reply'],
      ['D1', 'dm', null, 'budget.pdf']
    ]
  )
  assert.equal(page.hits[0].channelName, 'design')
  assert.ok(page.users.some((u) => u.id === 'U8'), 'someone outside the team list comes with the page')
  // A DM found by your own words: the other person (here from another org) is named by the channel.
  slackState.matches = [{ channel: { id: 'D7', name: 'U7', is_im: true }, ts: '950.000001', user: 'U1', text: 'see you' }]
  const dm = await ask('search.run', { teamId: 'T1', query: 'see' })
  assert.ok(dm.users.some((u) => u.id === 'U7'), 'the other person of a DM comes with the page')
  await assert.rejects(ask('search.run', { teamId: 'T1', query: '   ' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('search.run', { teamId: 'T1', query: 'x', page: 0 }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('search.run', { teamId: 'T1', query: 'x'.repeat(501) }), (e) => e.code === 'invalid_params')
})

test('Slack channel read marks found on the first look survive a worker restart', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  // Recent times: marks older than 14 days are dropped when the state is saved.
  const at = (minsAgo) => `${Math.floor(Date.now() / 1000) - minsAgo * 60}.000001`
  slackState.lastRead = { C1: at(20) }
  slackState.matches = [
    { channel: { id: 'C1' }, ts: at(30), user: 'U2', text: 'read in Slack' },
    { channel: { id: 'C1' }, ts: at(10), user: 'U2', text: 'unread in Slack' }
  ]
  await first.tick()
  const before = (await first.ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count])
  assert.deepEqual(before, [['C1', 1]])
  // A new worker: Slack's marks are gone from memory, and channels are not asked again.
  await deactivate()
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  await again.tick()
  const after = (await again.ask('activity.get', { teamId: 'T1' })).activity.convs.map((x) => [x.channel, x.count])
  assert.deepEqual(after, before)
})

test('the channel and people list survives a restart; an old copy answers at once and a fresh one follows', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  await first.ask('team.load', { teamId: 'T1' })
  assert.ok(first.storage.has('team.T1'))
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  const before = calls.length
  const fromCache = await again.ask('team.load', { teamId: 'T1' })
  assert.equal(calls.length, before, 'a fresh copy is answered from storage without Slack')
  assert.equal(fromCache.users.find((u) => u.id === 'U2').title, 'Designer')
  // Older than 5 minutes: answered at once, refreshed in the background, told as team.changed.
  again.storage.set('team.T1', { ...fromCache, loadedAt: 1 })
  const third = fakeOrca({ storage: again.storage, secrets: again.secrets })
  const stale = await third.ask('team.load', { teamId: 'T1' })
  assert.equal(stale.loadedAt, 1)
  await third.settle()
  assert.ok(third.posts.some((p) => p.event === 'team.changed' && p.payload.teamId === 'T1'))
  assert.ok((await third.ask('team.load', { teamId: 'T1' })).loadedAt > 1, 'the fresh copy is answered from memory')
  const forPanel = (await third.ask('team.load', { teamId: 'T1' })).users
  assert.ok(forPanel.every((u) => u.avatar === null || !u.avatar.includes('http')), 'no picture URLs to the panel')
  assert.ok(forPanel.find((u) => u.id === 'U2').avatar, 'a short hash tells the panel when a picture changes')
})

test('a chat\'s newest page is kept for an instant open; older pages are not', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal(await ask('history.load', { teamId: 'T1', channel: 'C1', cached: true }), null)
  await ask('history.load', { teamId: 'T1', channel: 'C1' })
  const before = calls.length
  const kept = await ask('history.load', { teamId: 'T1', channel: 'C1', cached: true })
  assert.equal(calls.length, before, 'no call to Slack')
  assert.deepEqual(kept.messages.map((m) => m.ts), ['1.000001', '2.000002', '3.000003'])
  await ask('history.load', { teamId: 'T1', channel: 'C1', before: '1.000001' })
  assert.deepEqual((await ask('history.load', { teamId: 'T1', channel: 'C1', cached: true })).messages.map((m) => m.ts), ['1.000001', '2.000002', '3.000003'])
})

test('members: all pages, unknown people looked up', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1' })
  const out = await ask('conv.members', { teamId: 'T1', channel: 'C1' })
  assert.deepEqual(out.ids, ['U1', 'U2', 'U8'])
  assert.equal(out.more, false)
  assert.deepEqual(out.users.map((u) => u.id), ['U8'])
})

test('profile pictures: public CDN without the token, size capped, other hosts ignored, kept across restarts', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  await first.ask('team.load', { teamId: 'T1' })
  const out = await first.ask('avatars.get', { teamId: 'T1', ids: ['U1', 'U2', 'U3', 'U4', 'U9'] })
  assert.deepEqual(Object.keys(out.avatars).sort(), ['U1', 'U2'])
  assert.equal(out.avatars.U2, 'data:image/jpeg;base64,/9j/')
  const fetched = calls.filter((c) => c.method === 'AVATAR')
  assert.ok(fetched.every((c) => c.auth === undefined), 'the token never goes to the CDN')
  assert.ok(!fetched.some((c) => c.url.includes('evil')))
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  const before = calls.length
  assert.deepEqual(Object.keys((await again.ask('avatars.get', { teamId: 'T1', ids: ['U2'] })).avatars), ['U2'])
  assert.equal(calls.length, before, 'from storage, no download')
  // A new picture on the profile: the fresh list brings its address, and it is fetched again.
  slackState.robinPicture = 'https://avatars.slack-edge.com/robin_new_72.jpg'
  const hashBefore = (await again.ask('team.load', { teamId: 'T1' })).users.find((u) => u.id === 'U2').avatar
  const hashAfter = (await again.ask('team.load', { teamId: 'T1', fresh: true })).users.find((u) => u.id === 'U2').avatar
  assert.notEqual(hashAfter, hashBefore)
  assert.deepEqual(Object.keys((await again.ask('avatars.get', { teamId: 'T1', ids: ['U2'] })).avatars), ['U2'])
  assert.ok(calls.slice(before).some((c) => c.method === 'AVATAR' && c.url.includes('robin_new')), 'the new picture is downloaded')
  const after = calls.length
  await again.ask('avatars.get', { teamId: 'T1', ids: ['U2'] })
  assert.equal(calls.length, after, 'then kept again')
  // Pictures kept by an older version (no address): shown, and fetched again once.
  const old = fakeOrca({ storage: again.storage, secrets: again.secrets })
  old.storage.delete('avatars2.T1')
  old.storage.set('avatars.T1', { U2: 'data:image/jpeg;base64,OLD' })
  await old.ask('team.load', { teamId: 'T1' })
  await old.ask('avatars.get', { teamId: 'T1', ids: ['U9'] })
  assert.equal(old.storage.get('avatars2.T1').U2.d, 'data:image/jpeg;base64,OLD', 'moved before any fetch')
  const n = calls.length
  assert.equal((await old.ask('avatars.get', { teamId: 'T1', ids: ['U2'] })).avatars.U2, 'data:image/jpeg;base64,/9j/')
  assert.equal(calls.slice(n).filter((c) => c.method === 'AVATAR').length, 1)
  await old.settle()
  assert.ok(old.storage.has('avatars2.T1') && !old.storage.has('avatars.T1'), 'moved to the new key: an older version never reads the new entries')
})

test('the background refresh tells the panel when the people list changed (a new picture), once', async () => {
  const { ask, tick, posts } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await tick()
  const realNow = Date.now
  try {
    slackState.robinPicture = 'https://avatars.slack-edge.com/robin_new_72.jpg'
    Date.now = () => realNow() + 21 * 60_000
    const before = posts.length
    await tick()
    assert.equal(posts.slice(before).filter((p) => p.event === 'team.changed').length, 1)
    Date.now = () => realNow() + 42 * 60_000
    const again = posts.length
    await tick()
    assert.equal(posts.slice(again).filter((p) => p.event === 'team.changed').length, 0, 'the same list: nothing to tell')
  } finally {
    Date.now = realNow
  }
})

test('disconnect removes every cache of the workspace', async () => {
  const { ask, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1' })
  await ask('history.load', { teamId: 'T1', channel: 'C1' })
  await ask('avatars.get', { teamId: 'T1', ids: ['U2'] })
  await ask('ws.disconnect', { teamId: 'T1' })
  assert.deepEqual([...storage.keys()].filter((k) => k.endsWith('.T1')), [])
})

test('a big file in many small pieces arrives whole', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const piece = 45 * 1024
  const size = piece * 70 + 5
  const bytes = new Uint8Array(size).map((_, i) => (i * 7) % 256)
  for (let i = 0, n = 0; i < size; i += piece, n++) {
    const data = Buffer.from(bytes.subarray(i, i + piece)).toString('base64')
    // Each request stays under Orca's 66,560-byte cap.
    assert.ok(Buffer.byteLength(JSON.stringify({ name: 'upload.chunk', input: { uploadId: 'eeeeeeee-5', index: n, data } })) < 66_560)
    await ask('upload.chunk', { uploadId: 'eeeeeeee-5', index: n, data })
  }
  await ask('upload.send', { teamId: 'T1', channel: 'C1', files: [{ uploadId: 'eeeeeeee-5', name: 'big.bin', size }] })
  assert.equal(calls.find((c) => c.method === 'FILE POST').size, size)
  await assert.rejects(ask('upload.chunk', { uploadId: 'ffffffff-6', index: 512, data: 'AAAA' }), (e) => e.code === 'invalid_params')
  await assert.rejects(ask('upload.chunk', { uploadId: 'ffffffff-6', index: 0, data: 'A'.repeat(64_001) }), (e) => e.code === 'invalid_params')
})

test('opening a chat says where it was read up to: the plugin mark or Slack\'s, the newer one', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal((await ask('history.load', { teamId: 'T1', channel: 'C1', readMark: true })).lastRead, null)
  slackState.lastRead = { C1: '2.000002' }
  assert.equal((await ask('history.load', { teamId: 'T1', channel: 'C1', readMark: true })).lastRead, '2.000002')
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  assert.equal((await ask('history.load', { teamId: 'T1', channel: 'C1', readMark: true })).lastRead, '3.000003')
  assert.equal((await ask('history.load', { teamId: 'T1', channel: 'C1' })).lastRead, undefined, 'only asked on open')
})

test('fitPage: a page too big for one answer cuts the longest texts and marks them', () => {
  const m = (ts, text) => ({ ts, user: 'U2', botName: null, text, threadTs: null, replyCount: 0, subtype: null, edited: false, files: [], reactions: [] })
  const small = [m('1.0', 'hi')]
  assert.equal(fitPage(small), small)
  const page = Array.from({ length: 30 }, (_, i) => m(`${i}.0`, 'é'.repeat(20_000)))
  const fit = fitPage(page)
  assert.ok(Buffer.byteLength(JSON.stringify(fit)) <= 900_000)
  assert.ok(fit.some((x) => x.truncated && x.text.endsWith('…')))
  assert.equal(page[0].truncated, undefined, 'the input is not changed')
  // Apps' messages: what the panel draws (ownText, cards) is cut too, and the loop always ends.
  const card = { color: null, pretext: '', title: 't', titleLink: null, text: 'c'.repeat(30_000), fields: [], footer: '' }
  const apps = Array.from({ length: 30 }, (_, i) => ({ ...m(`${i}.0`, 'w'.repeat(3_000)), ownText: 'o'.repeat(3_000), cards: [card] }))
  const fitApps = fitPage(apps)
  assert.ok(Buffer.byteLength(JSON.stringify(fitApps)) <= 900_000)
  assert.ok(fitApps.some((x) => x.truncated && !x.cards && x.ownText === x.text))
})

test('fitPage: many medium messages leave out the oldest; a thread keeps its parent', () => {
  const m = (ts, text) => ({ ts, user: 'U2', botName: null, text, threadTs: null, replyCount: 0, subtype: null, edited: false, files: [], reactions: [] })
  const many = Array.from({ length: 1000 }, (_, i) => m(`${1000 + i}.0`, 'x'.repeat(1500)))
  const fit = fitPage(many)
  assert.ok(Buffer.byteLength(JSON.stringify(fit)) <= 900_000)
  assert.equal(fit.at(-1).ts, '1999.0', 'the newest stay')
  const thread = fitPage(many, true)
  assert.equal(thread[0].ts, '1000.0', 'the parent stays')
  assert.ok(Buffer.byteLength(JSON.stringify(thread)) <= 900_000)
})

test('workspace logo: only with team:read, fetched without the token, asked again after a reconnect', async () => {
  const { ask, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.deepEqual((await ask('ws.icons')).icons, {}, 'no team:read: letters stay, no error')
  slackState.teamRead = true
  assert.deepEqual((await ask('ws.icons')).icons, {}, 'the answer is kept a day')
  await ask('ws.connect', { token: 'xoxp-acme' })
  const { icons } = await ask('ws.icons')
  assert.equal(icons.T1, 'data:image/jpeg;base64,/9j/')
  assert.ok(calls.filter((c) => c.method === 'AVATAR' && c.url.includes('team_88')).every((c) => c.auth === undefined))
  await ask('ws.disconnect', { teamId: 'T1' })
  assert.equal(storage.has('teamicon.T1'), false)
})

test('recent: the newest message seen per conversation, from the search and from opened chats, kept', async () => {
  const { ask, tick, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '900.000001', user: 'U2', text: 'x' }, { channel: { id: 'C1' }, ts: '800.000001', user: 'U2', text: 'y' }]
  await tick()
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.recent, { C1: '900.000001' })
  await ask('history.load', { teamId: 'T1', channel: 'G1' })
  await flushWrites()
  assert.equal(storage.get('recent.T1').G1, '3.000003', 'an opened chat counts too')
  await ask('ws.disconnect', { teamId: 'T1' })
  assert.equal(storage.has('recent.T1'), false)
})

test('recent: only your conversations, and channels you left are dropped', async () => {
  const { ask, tick } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1' })
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '900.000001', user: 'U2', text: 'mine' },
    { channel: { id: 'C77' }, ts: '901.000001', user: 'U2', text: 'a public channel I never joined' }
  ]
  await tick()
  assert.deepEqual(Object.keys((await ask('activity.get', { teamId: 'T1' })).activity.recent), ['C1'])
})

test('forward: the permalink goes to the chosen conversation, the comment above; a person gets a DM', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const out = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1', comment: 'look at this &amp; that' })
  assert.deepEqual(out, { channel: 'G1', ts: '5.000005', native: false })
  assert.deepEqual(slackState.posted.at(-1), { channel: 'G1', text: 'look at this &amp; that\nhttps://acme.slack.com/archives/C1/p1000001', unfurl_links: 'true' })
  await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', toUser: 'U9' })
  assert.equal(slackState.posted.at(-1).channel, 'D77')
  assert.equal(slackState.posted.at(-1).text, 'https://acme.slack.com/archives/C1/p1000001')
  await assert.rejects(ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001' }), (e) => e.code === 'invalid_params')
})

test('audio clips: download address, transcript preview; previews as cards; vtt to text', async () => {
  const { toMessage, vttText } = await import('../src/worker.ts')
  const m = toMessage(
    {
      ts: '1.000001',
      user: 'U2',
      text: 'listen <https://www.youtube.com/watch?v=abc>',
      files: [
        {
          name: 'Clip audio.m4a',
          mimetype: 'audio/mp4',
          subtype: 'slack_audio',
          url_private_download: 'https://files.slack.com/files-pri/T1-F1/download/clip.m4a',
          duration_ms: 12000,
          transcription: { status: 'complete', preview: { content: 'ne hai 11 in nuovo lead', has_more: true } },
          vtt: 'https://files.slack.com/files-tmb/T1-F1/clip.vtt'
        },
        { name: 'evil.m4a', mimetype: 'audio/mp4', url_private_download: 'https://evil.example/x.m4a' }
      ],
      attachments: [
        { from_url: 'https://www.youtube.com/watch?v=abc', title: 'You Can See Everything', service_name: 'YouTube', thumb_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', video_html: '<iframe>' },
        { fallback: 'a bot card', text: 'a bot card' }
      ]
    },
    'U1'
  )
  const [clip, evil] = m.files
  assert.equal(clip.audio, true)
  assert.equal(clip.download, 'https://files.slack.com/files-pri/T1-F1/download/clip.m4a')
  assert.equal(clip.transcript, 'ne hai 11 in nuovo lead')
  assert.equal(clip.transcriptMore, true)
  assert.equal(evil.audio, false, 'never a download from another host')
  assert.deepEqual(m.previews, [{ url: 'https://www.youtube.com/watch?v=abc', title: 'You Can See Everything', text: '', service: 'YouTube', thumb: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', video: true }])
  assert.ok(m.text.includes('a bot card') && !m.text.includes('You Can See Everything'), 'an unfurl is a card, a bot attachment stays text')
  // A shared message with no chat to open stays text, whole.
  const shared = toMessage({ ts: '2.000001', user: 'U2', text: '', attachments: [{ from_url: 'https://acme.slack.com/archives/C1/p1', is_msg_unfurl: true, text: 'the forwarded words' }] }, 'U1')
  assert.deepEqual([shared.previews, shared.text], [[], 'the forwarded words'])
  // A shared reply from a thread: a card that knows its chat and thread, from the fields or the address.
  const fwd = toMessage({ ts: '2.000003', user: 'U2', text: 'look', attachments: [{ is_share: true, is_msg_unfurl: true, author_id: 'U3', author_name: 'Robin Vale', channel_id: 'C07OPS', channel_name: 'ops', ts: '1733000000.000200', from_url: 'https://acme.slack.com/archives/C07OPS/p1733000000000200?thread_ts=1733000000.000100&cid=C07OPS', text: 'the words' }] }, 'U1')
  assert.deepEqual(fwd.shares, [{ user: 'U3', author: 'Robin Vale', channel: 'C07OPS', channelName: 'ops', ts: '1733000000.000200', threadTs: '1733000000.000100', reply: true, text: 'the words', url: 'https://acme.slack.com/archives/C07OPS/p1733000000000200?thread_ts=1733000000.000100&cid=C07OPS' }])
  assert.deepEqual([fwd.ownText, fwd.text], ['look', 'look\nthe words'], 'the card is drawn once; copy and search keep its words')
  const byUrl = toMessage({ ts: '2.000004', user: 'U2', text: '', attachments: [{ is_share: true, from_url: 'https://acme.slack.com/archives/C07OPS/p1733000000000100', text: 'root' }] }, 'U1')
  assert.deepEqual([byUrl.shares[0].channel, byUrl.shares[0].ts, byUrl.shares[0].threadTs, byUrl.shares[0].reply, byUrl.ownText], ['C07OPS', '1733000000.000100', null, false, ''])
  // A reply whose thread Slack leaves out is still a reply; the fallback is never the card's words.
  const lone = toMessage({ ts: '2.000005', user: 'U2', text: '', attachments: [{ is_share: true, is_reply_unfurl: true, channel_id: 'C07OPS', ts: '1733000000.000300', fallback: '[Dec 7th] Robin: hi' }] }, 'U1')
  assert.deepEqual([lone.shares[0].reply, lone.shares[0].threadTs, lone.shares[0].text], [true, null, ''])
  // A thread reply also sent to the channel keeps the start of its thread; other messages carry no root.
  const bc = toMessage({ ts: '3.000001', user: 'U2', text: 'done', subtype: 'thread_broadcast', thread_ts: '1.000001', root: { user: 'U3', text: 'x'.repeat(900) } }, 'U1')
  assert.deepEqual([bc.threadTs, bc.root.user, bc.root.text.length], ['1.000001', 'U3', 500])
  assert.equal(toMessage({ ts: '3.000002', user: 'U2', text: 'done', subtype: 'thread_broadcast', thread_ts: '1.000001' }, 'U1').root, null)
  assert.equal('root' in shared, false)
  // An app's attachment with blocks (as Linear sends it): a card with bar, title link, fields, footer;
  // the message keeps all the words in `text` and draws only its own above the card.
  const lin = toMessage({ ts: '2.000002', bot_id: 'B1', text: '', attachments: [{
    color: '5e6ad2', fallback: 'WEB-26 Renew', title: 'WEB-26 Renew', title_link: 'https://tracker.example/WEB-26',
    pretext: '*Sam* changed status to *Done*',
    blocks: [
      { type: 'section', fields: [{ type: 'mrkdwn', text: '*Priority*\nMedium' }, { type: 'mrkdwn', text: '*Assignee*\nSam' }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Web | Today 13:20' }] },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Subscribe' } }] }
    ]
  }, { color: 'good', text: 'plain', title_link: 'javascript:alert(1)', title: 'x' }] }, 'U1')
  assert.deepEqual(lin.cards[0], { color: '#5e6ad2', pretext: '*Sam* changed status to *Done*', title: 'WEB-26 Renew', titleLink: 'https://tracker.example/WEB-26', text: '', fields: [{ title: 'Priority', value: 'Medium', short: true }, { title: 'Assignee', value: 'Sam', short: true }], footer: 'Web | Today 13:20' })
  assert.deepEqual([lin.cards[1].color, lin.cards[1].titleLink], ['#2eb67d', null], 'named colours; only http(s) title links')
  assert.ok(lin.text.includes('WEB-26 Renew') && lin.ownText === '', 'text keeps the words for copy and search; nothing drawn twice')
  // A GIF from the picker (an image block) is a picture; a picture-only attachment adds no card.
  const gif = toMessage({ ts: '2.000003', user: 'U2', text: 'lunch?', blocks: [{ type: 'rich_text' }, { type: 'image', image_url: 'https://media1.giphy.com/media/abc/giphy.gif', alt_text: 'hungry', image_width: 480, image_height: 270 }], attachments: [{ image_url: 'https://media2.giphy.com/media/def/giphy.gif', fallback: 'shared a GIF' }, { image_url: 'http://insecure.example/x.gif' }] }, 'U1')
  assert.deepEqual(gif.images.map((i) => i.url), ['https://media1.giphy.com/media/abc/giphy.gif', 'https://media2.giphy.com/media/def/giphy.gif'])
  assert.deepEqual([gif.cards, gif.ownText], [undefined, 'lunch?'])
  // Malformed lists never break a page; short hex colours; the author shows as a bold line.
  const odd = toMessage({ ts: '2.5', bot_id: 'B', text: '', attachments: [{ color: 'fff', author_name: 'octo', title: 't', fields: 'nope', blocks: [null, { type: 'section', fields: {} }] }] }, 'U1')
  assert.deepEqual([odd.cards[0].color, odd.cards[0].pretext, odd.cards[0].fields], ['#ffffff', '*octo*', []])
  // Past 6 cards, the rest stay text.
  const many = toMessage({ ts: '2.6', bot_id: 'B', text: '', attachments: Array.from({ length: 8 }, (_, i) => ({ title: `card ${i}` })) }, 'U1')
  assert.deepEqual([many.cards.length, many.ownText], [6, 'card 6\ncard 7'])
  // A plain message has none of these fields.
  assert.equal('cards' in toMessage({ ts: '2.4', user: 'U2', text: 'hi' }, 'U1'), false)
  // A cue whose text is a number is kept.
  assert.equal(vttText('WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n11\n\n2\n00:00:01.000 --> 00:00:02.000\nleads'), '11 leads')
  assert.equal(vttText('WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nciao a tutti\n\n2\n00:00:02.000 --> 00:00:04.000\n<v Speaker>come va</v>'), 'ciao a tutti come va')
})

test('file.fetch then file.piece: a downloaded clip comes back whole, in pieces', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const meta = await ask('file.fetch', { teamId: 'T1', url: 'https://files.slack.com/t/clip.m4a' })
  assert.equal(meta.pieces, 1)
  assert.equal(calls.at(-1).auth, 'Bearer xoxp-acme')
  const piece = await ask('file.piece', { id: meta.id, index: 0 })
  assert.equal(Buffer.from(piece.data, 'base64').length, meta.size)
  await assert.rejects(ask('file.piece', { id: meta.id, index: 0 }), (e) => e.code === 'conflict', 'read once, then dropped')
  await assert.rejects(ask('file.fetch', { teamId: 'T1', url: 'https://evil.example/clip.m4a' }), (e) => e.code === 'invalid_params')
})

test('publicHttps: only https on a public host name', () => {
  for (const ok of ['https://i.ytimg.com/vi/a/hq.jpg', 'https://cdn.example.com/x.png']) assert.equal(publicHttps(ok), true, ok)
  for (const bad of ['http://i.ytimg.com/x', 'https://127.0.0.1/x', 'https://192.168.1.4/x', 'https://[::1]/x', 'https://localhost/x', 'https://printer.local/x', 'https://intranet/x', 'https://a:b@cdn.example.com/x', 'nope'])
    assert.equal(publicHttps(bad), false, bad)
})

test('threads.mine lists the threads you are in, newest reply first, and keeps the answer a minute', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  // My reply in C1's thread 100, my plain message 200 in C2 (it got replies), my message 300 with none,
  // and a mention of me in the thread 400 of G1.
  slackState.matches = [
    { channel: { id: 'C1', name: 'general' }, ts: '150.000001', user: 'U1', text: 'mine', permalink: 'https://acme.slack.com/archives/C1/p150000001?thread_ts=100.000001&cid=C1' },
    { channel: { id: 'C2', name: 'web' }, ts: '200.000001', user: 'U1', text: 'question' },
    { channel: { id: 'C2', name: 'web' }, ts: '300.000001', user: 'U1', text: 'alone' },
    { channel: { id: 'G1', name: 'leads', is_private: true }, ts: '450.000001', user: 'U2', text: '<@U1> look', permalink: 'https://acme.slack.com/archives/G1/p450000001?thread_ts=400.000001&cid=G1' }
  ]
  const latest = { '100.000001': '160.000001', '200.000001': '500.000001', '400.000001': '450.000001' }
  slackState.replies = (p) => {
    const reply = latest[p.ts]
    const root = { ts: p.ts, user: 'U2', text: `root ${p.ts}`, thread_ts: p.ts, ...(reply ? { reply_count: 2, latest_reply: reply, reply_users: ['U2', 'U1'] } : {}) }
    // The newest reply, asked by its ts (Slack sends the parent first); G1's is not there any more.
    if (p.oldest && p.ts !== '400.000001') return { ok: true, messages: [root, { ts: p.oldest, user: 'U3', text: `last of ${p.ts}`, thread_ts: p.ts }] }
    return { ok: true, messages: [root] }
  }
  const before = calls.length
  const a = await ask('threads.mine', { teamId: 'T1' })
  assert.deepEqual(a.threads.map((t) => [t.channel, t.threadTs, t.latestReply]), [
    ['C2', '200.000001', '500.000001'],
    ['G1', '400.000001', '450.000001'],
    ['C1', '100.000001', '160.000001']
  ])
  assert.equal(a.threads[1].kind, 'private')
  assert.deepEqual(a.threads[0].replyUsers, ['U2', 'U1'])
  // The row shows the newest reply; without it (G1), the root.
  assert.deepEqual(a.threads.map((t) => t.last?.text ?? null), ['last of 200.000001', null, 'last of 100.000001'])
  assert.equal(a.threads[0].last.user, 'U3')
  assert.equal(a.threads[0].root.text, 'root 200.000001')
  const searches = calls.slice(before).filter((c) => c.method === 'search.messages').map((c) => c.params.query)
  assert.deepEqual(searches, ['from:<@U1>', '<@U1>'])
  // Asked again within the minute: no new call to Slack.
  const n = calls.length
  await ask('threads.mine', { teamId: 'T1' })
  assert.equal(calls.length, n)
  slackState.replies = null
})

test('threads.mine: Slack slowing down is said, not kept as "no threads"; recent starts beat old replies', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  // 25 old replies of mine, then my newest message (a thread I started, with replies).
  slackState.matches = [
    { channel: { id: 'C2', name: 'web' }, ts: '9000.000001', user: 'U1', text: 'my question' },
    ...Array.from({ length: 25 }, (_, i) => ({ channel: { id: 'C1', name: 'general' }, ts: `${100 + i}.000001`, user: 'U1', text: 'old reply', permalink: `https://acme.slack.com/archives/C1/p${100 + i}000001?thread_ts=${50 + i}.000001&cid=C1` }))
  ]
  slackState.replies = () => ({ ok: false, error: 'ratelimited' })
  await assert.rejects(ask('threads.mine', { teamId: 'T1' }), (e) => e.code === 'rate_limited')
  // Not cached: once Slack answers again, the list comes.
  slackState.replies = (p) => ({ ok: true, messages: [{ ts: p.ts, user: 'U1', text: 'root', thread_ts: p.ts, reply_count: 1, latest_reply: p.ts === '9000.000001' ? '9500.000001' : '200.000001', reply_users: ['U2'] }] })
  const a = await ask('threads.mine', { teamId: 'T1' })
  assert.equal(a.threads[0].threadTs, '9000.000001', 'the thread I started today is in, first')
  slackState.replies = null
})

test('ws.mute keeps the flag, also across a new token for the same workspace', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const a = await ask('ws.mute', { teamId: 'T1', muted: true })
  assert.equal(a.workspaces.find((w) => w.teamId === 'T1').muted, true)
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal((await ask('ws.list')).workspaces.find((w) => w.teamId === 'T1').muted, true)
  await ask('ws.mute', { teamId: 'T1', muted: false })
  assert.equal((await ask('ws.list')).workspaces.find((w) => w.teamId === 'T1').muted, false)
  await assert.rejects(ask('ws.mute', { teamId: 'T1', muted: 'yes' }), (e) => e.code === 'invalid_params')
})

test('a muted workspace shows no notification and counts nothing in the status bar; unmuted, it does again', async () => {
  const { ask, tick, shown, callsOf } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '100.000001', user: 'U2', text: 'before install' }]
  await tick()
  await ask('ws.mute', { teamId: 'T1', muted: true })
  slackState.matches = [
    { channel: { id: 'C1' }, ts: '100.000001', user: 'U2', text: 'before install' },
    { channel: { id: 'C1' }, ts: '200.000001', user: 'U2', text: 'ping <@U1>' }
  ]
  await tick()
  assert.equal(shown.length, 0, 'no notification while muted')
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).totals.T1, { unread: 1, mentions: 1 }, 'the panel still counts it')
  assert.notEqual(callsOf('statusBar.update').at(-1)?.visible, true, 'the status bar counts nothing')
  await ask('ws.mute', { teamId: 'T1', muted: false })
  await tick()
  assert.equal(callsOf('statusBar.update').at(-1).text, '# 1', 'unmuted: counted again')
  assert.equal(shown.length, 0, 'a mention seen while muted is not shown later')
  await assert.rejects(ask('ws.mute', { teamId: 'T9', muted: true }), (e) => e.code === 'not_found')
})

test('upload with "Also send to": files go to the thread, then text and file links go to the channel too', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const b64 = (u) => Buffer.from(u).toString('base64')
  await ask('upload.chunk', { uploadId: 'ffffffff-6', index: 0, data: b64(new Uint8Array(10)) })
  const before = calls.length
  await ask('upload.send', { teamId: 'T1', channel: 'C1', threadTs: '1.000001', text: 'the plan', broadcast: true, files: [{ uploadId: 'ffffffff-6', name: 'plan.png', size: 10 }] })
  assert.equal(slackState.completed.thread_ts, '1.000001')
  assert.equal(slackState.completed.initial_comment, undefined, 'the text goes with the broadcast, not twice')
  const post = calls.slice(before).find((c) => c.method === 'chat.postMessage')
  assert.equal(post.params.reply_broadcast, 'true')
  assert.equal(post.params.thread_ts, '1.000001')
  assert.equal(post.params.text, 'the plan\n<https://acme.slack.com/files/U1/F8/shot.png|plan.png>')
  // Without "Also send to": no extra message.
  await ask('upload.chunk', { uploadId: 'ffffffff-7', index: 0, data: b64(new Uint8Array(10)) })
  const mid = calls.length
  await ask('upload.send', { teamId: 'T1', channel: 'C1', threadTs: '1.000001', text: 'just here', files: [{ uploadId: 'ffffffff-7', name: 'plan.png', size: 10 }] })
  assert.equal(calls.slice(mid).filter((c) => c.method === 'chat.postMessage').length, 0)
  assert.equal(slackState.completed.initial_comment, 'just here')
})

test('upload with "Also send to": a failure after the files are in the thread is a warning, not an error', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('upload.chunk', { uploadId: 'abababab-8', index: 0, data: Buffer.from(new Uint8Array(10)).toString('base64') })
  slackState.postFails = true
  const a = await ask('upload.send', { teamId: 'T1', channel: 'C1', threadTs: '1.000001', text: 'the plan', broadcast: true, files: [{ uploadId: 'abababab-8', name: 'plan.png', size: 10 }] })
  slackState.postFails = false
  assert.equal(a.ok, true)
  assert.match(a.warning, /files are in the thread/)
  assert.equal(JSON.parse(slackState.completed.files)[0].title, 'plan.png', 'the files were sent once')
})

test('openInOrca: only web addresses; the next place when the command is missing; Orca’s own reason', async () => {
  const { openInOrca, cliError, orcaCliPaths, focusedWorktree } = await import('../src/notify.ts')
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  for (const bad of ['javascript:alert(1)', '-x', 'https://a b', 'file:///etc/passwd']) await assert.rejects(openInOrca(bad, []), /Not a web address/)
  await assert.rejects(openInOrca('https://example.com', ['/nope/orca', '/nope/orca2']), /not installed/)
  const dir = mkdtempSync(`${tmpdir()}/orca-cli-`)
  const fail = `${dir}/fail`
  writeFileSync(fail, '#!/bin/sh\necho \'{"ok":false,"error":{"message":"No Orca window is open"}}\'\nexit 1\n')
  const ok = `${dir}/ok`
  // Records what it was given: the address arrives as one argument, after --url.
  writeFileSync(ok, `#!/bin/sh\nprintf '%s\\n' "$@" > ${dir}/args\nexit 0\n`)
  chmodSync(fail, 0o755)
  chmodSync(ok, 0o755)
  await assert.rejects(openInOrca('https://example.com', ['/nope/orca', fail]), /No Orca window is open/)
  await openInOrca('https://example.com/a?b=1&c=2', ['/nope/orca', ok])
  const { readFileSync } = await import('node:fs')
  assert.deepEqual(readFileSync(`${dir}/args`, 'utf8').trim().split('\n'), ['open-url', '--url', 'https://example.com/a?b=1&c=2', '--json'])
  // Newer Orcas need the workspace: the focused one, as the command line names it.
  await openInOrca('https://example.com/w', ['/nope/orca', ok], 'identity:abc')
  assert.deepEqual(readFileSync(`${dir}/args`, 'utf8').trim().split('\n'), ['open-url', '--url', 'https://example.com/w', '--worktree', 'identity:abc', '--json'])
  const ctx = (v) => async () => v
  assert.equal(await focusedWorktree(ctx({ workspaceId: 'identity:abc', branch: '', displayName: '', terminals: [] })), 'identity:abc')
  assert.equal(await focusedWorktree(ctx({ workspaceId: 'folder:f1' })), 'id:folder:f1')
  assert.equal(await focusedWorktree(ctx({ workspaceId: 'repo1::/home/x/app' })), 'id:repo1::/home/x/app')
  for (const v of [null, {}, { workspaceId: '' }, { workspaceId: '--json' }, { workspaceId: 'a\nb' }]) assert.equal(await focusedWorktree(ctx(v)), undefined)
  assert.equal(await focusedWorktree(async () => { throw new Error('not allowed') }), undefined, 'an Orca without the call: no workspace, as before')
  // A newer Orca with no workspace focused: words the person can act on.
  const picky = `${dir}/picky`
  writeFileSync(picky, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${dir}/picky-args\ncase "$*" in *--worktree*) echo '{"ok":false,"error":{"message":"selector_not_found"}}'; exit 1;; esac\necho '{"ok":false,"error":{"message":"Invalid input: expected string, received undefined"}}'\nexit 1\n`)
  chmodSync(picky, 0o755)
  await assert.rejects(openInOrca('https://example.com', [picky]), /Open a workspace in Orca/)
  // A workspace this Orca does not know: once more without it, and Orca's first reason.
  writeFileSync(`${dir}/picky-args`, '')
  await assert.rejects(openInOrca('https://example.com', [picky], 'identity:gone'), /selector_not_found/)
  const tries = readFileSync(`${dir}/picky-args`, 'utf8').split('\n')
  assert.deepEqual([tries.filter((l) => l === 'open-url').length, tries.filter((l) => l === '--worktree').length], [2, 1], 'tried with it, then without')
  const lenient = `${dir}/lenient`
  writeFileSync(lenient, `#!/bin/sh\ncase "$*" in *--worktree*) echo '{"ok":false,"error":{"message":"selector_not_found"}}'; exit 1;; esac\nexit 0\n`)
  chmodSync(lenient, 0o755)
  await openInOrca('https://example.com', [lenient], 'identity:gone')
  assert.equal(cliError('not json', 'line 1\nthe reason\n'), 'the reason')
  assert.ok(orcaCliPaths('/home/x').includes('/home/x/.config/orca/linux-orca-cli-shim/orca'))
})

// ---------- speed: kept copies, fewer calls, fewer writes ----------

test('thread.load: a thread read once is kept in memory and answered with `cached`, without Slack', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal(await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '1.000001', cached: true }), null, 'nothing kept yet')
  const fresh = await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '1.000001' })
  const n = calls.length
  const kept = await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '1.000001', cached: true })
  assert.equal(calls.length, n, 'no call to Slack')
  assert.deepEqual(kept.messages.map((m) => m.ts), fresh.messages.map((m) => m.ts))
  // At most 20 threads: the oldest goes first.
  for (let i = 0; i < 20; i++) await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: `${10 + i}.000001` })
  assert.equal(await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '1.000001', cached: true }), null)
  assert.ok(await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '29.000001', cached: true }))
  // A disconnect forgets them.
  await ask('ws.disconnect', { teamId: 'T1' })
  await ask('ws.connect', { token: 'xoxp-acme' })
  assert.equal(await ask('thread.load', { teamId: 'T1', channel: 'C1', ts: '29.000001', cached: true }), null)
})

test('thread polls ask only for new replies, with or without the parent; the whole thread each minute and after a write', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  const parent = { ts: '1.000001', user: 'U2', text: 'parent', thread_ts: '1.000001', reply_count: 1 }
  let replies = [{ ts: '1.500000', user: 'U1', text: 'r', thread_ts: '1.000001' }]
  let withParent = true
  slackState.replies = (p) => {
    const newer = replies.filter((m) => !p.oldest || Number(m.ts) > Number(p.oldest))
    return { ok: true, messages: [...(withParent || !p.oldest ? [parent] : []), ...newer] }
  }
  const ask1 = { teamId: 'T1', channel: 'C1', ts: '1.000001' }
  await ask('thread.load', ask1)
  // A new reply: the poll asks from the last one on, and the parent sent again is not added twice.
  replies = [...replies, { ts: '2.000002', user: 'U2', text: 'new', thread_ts: '1.000001' }]
  let page = await ask('thread.load', { ...ask1, poll: true })
  assert.equal(calls.findLast((c) => c.method === 'conversations.replies').params.oldest, '1.500000')
  assert.deepEqual(page.messages.map((m) => m.ts), ['1.000001', '1.500000', '2.000002'])
  // Slack without the parent: the same list.
  withParent = false
  replies = [...replies, { ts: '3.000003', user: 'U2', text: 'newer', thread_ts: '1.000001' }]
  page = await ask('thread.load', { ...ask1, poll: true })
  assert.deepEqual(page.messages.map((m) => m.ts), ['1.000001', '1.500000', '2.000002', '3.000003'])
  // Nothing new: the kept list as it is.
  page = await ask('thread.load', { ...ask1, poll: true })
  assert.equal(page.messages.length, 4)
  // An edit made elsewhere shows on the whole read: after a write in the chat, or a minute later.
  replies[0] = { ...replies[0], text: 'r (edited)', edited: { ts: '9' } }
  await ask('message.send', { teamId: 'T1', channel: 'C1', text: 'hi' })
  page = await ask('thread.load', { ...ask1, poll: true })
  assert.equal(calls.findLast((c) => c.method === 'conversations.replies').params.oldest, undefined, 'read whole after a write')
  assert.equal(page.messages[1].text, 'r (edited)')
  replies[1] = { ...replies[1], text: 'new (edited)', edited: { ts: '9' } }
  const realNow = Date.now
  Date.now = () => realNow() + 61_000
  try {
    page = await ask('thread.load', { ...ask1, poll: true })
  } finally {
    Date.now = realNow
  }
  assert.equal(calls.findLast((c) => c.method === 'conversations.replies').params.oldest, undefined, 'read whole after a minute')
  assert.equal(page.messages[2].text, 'new (edited)')
  slackState.replies = null
})

test('mergeReplies: only replies after the last one kept, never the parent again', () => {
  const m = (ts) => ({ ts })
  const kept = [m('1.000001'), m('2.000002')]
  assert.equal(mergeReplies(kept, [m('1.000001')], '1.000001'), kept, 'nothing new: the same list')
  assert.deepEqual(mergeReplies(kept, [m('1.000001'), m('2.000002'), m('3.000003')], '1.000001').map((x) => x.ts), ['1.000001', '2.000002', '3.000003'])
  assert.deepEqual(mergeReplies(kept, [m('3.000003')], '1.000001').map((x) => x.ts), ['1.000001', '2.000002', '3.000003'])
})

test('threads.mine: the list kept from before answers at once, a new one follows (threads.changed)', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [
    { channel: { id: 'C1', name: 'general' }, ts: '150.000001', user: 'U1', text: 'mine', permalink: 'https://acme.slack.com/archives/C1/p150000001?thread_ts=100.000001&cid=C1' },
    { channel: { id: 'C2', name: 'web' }, ts: '200.000001', user: 'U1', text: 'question' }
  ]
  const latest = { '100.000001': '160.000001', '200.000001': '500.000001' }
  slackState.replies = (p) => ({ ok: true, messages: [{ ts: p.ts, user: 'U2', text: `root ${p.ts}`, thread_ts: p.ts, reply_count: 2, latest_reply: latest[p.ts], reply_users: ['U2'] }] })
  const a = await first.ask('threads.mine', { teamId: 'T1' })
  assert.equal(a.stale, undefined)
  assert.equal(a.threads.length, 2)
  await deactivate()
  assert.equal(first.storage.get('threads.T1').threads.length, 2, 'the list is kept for the next start')
  // A new worker: the kept list at once, marked stale; the new one is told by threads.changed.
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  latest['200.000001'] = '600.000001'
  const b = await again.ask('threads.mine', { teamId: 'T1' })
  assert.equal(b.stale, true)
  assert.deepEqual(b.threads.map((t) => t.latestReply), ['500.000001', '160.000001'])
  await again.settle()
  assert.ok(again.posts.some((p) => p.event === 'threads.changed' && p.payload.teamId === 'T1' && !p.payload.error))
  const n = calls.length
  const c = await again.ask('threads.mine', { teamId: 'T1', kept: true })
  assert.equal(calls.length, n, 'kept: no call to Slack')
  assert.equal(c.stale, undefined)
  assert.deepEqual(c.threads.map((t) => t.latestReply), ['600.000001', '160.000001'])
  // A failed new load is told too, so the panel stops waiting.
  const third = fakeOrca({ storage: first.storage, secrets: first.secrets })
  slackState.replies = () => ({ ok: false, error: 'ratelimited' })
  assert.equal((await third.ask('threads.mine', { teamId: 'T1' })).stale, true)
  await third.settle()
  assert.ok(third.posts.some((p) => p.event === 'threads.changed' && p.payload.error))
  slackState.replies = null
})

test('threads.mine: up to 4 threads are asked at a time', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = Array.from({ length: 12 }, (_, i) => ({ channel: { id: 'C1', name: 'general' }, ts: `${100 + i}.000001`, user: 'U1', text: 'q' }))
  slackState.replies = (p) => ({ ok: true, messages: [{ ts: p.ts, user: 'U1', text: 'q', thread_ts: p.ts, reply_count: 1, latest_reply: p.ts, reply_users: ['U2'] }] })
  const realFetch = globalThis.fetch
  let now = 0
  let most = 0
  globalThis.fetch = async (url, init) => {
    const replies = String(url).endsWith('conversations.replies')
    if (replies) most = Math.max(most, ++now)
    try {
      if (replies) await new Promise((r) => setTimeout(r, 5))
      return await realFetch(url, init)
    } finally {
      if (replies) now--
    }
  }
  try {
    const a = await ask('threads.mine', { teamId: 'T1' })
    assert.equal(a.threads.length, 12)
  } finally {
    globalThis.fetch = realFetch
  }
  assert.equal(most, 4)
  slackState.replies = null
})

test('threads.mine: a thread the activity search shows no new reply for is not asked again', async (t) => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [
    { channel: { id: 'C1', name: 'general' }, ts: '150.000001', user: 'U1', text: 'mine', permalink: 'https://acme.slack.com/archives/C1/p150000001?thread_ts=100.000001&cid=C1' },
    { channel: { id: 'C2', name: 'web' }, ts: '200.000001', user: 'U1', text: 'question' }
  ]
  const latest = { '100.000001': '160.000001', '200.000001': '500.000001' }
  slackState.replies = (p) => {
    const root = { ts: p.ts, user: 'U2', text: `root ${p.ts}`, thread_ts: p.ts, reply_count: 2, latest_reply: latest[p.ts], reply_users: ['U2'] }
    return { ok: true, messages: p.oldest ? [root, { ts: p.oldest, user: 'U2', text: `reply ${p.oldest}`, thread_ts: p.ts }] : [root] }
  }
  await first.ask('threads.mine', { teamId: 'T1' })
  await deactivate()
  // Two minutes later (the search index lags, so a search a minute after the copy counts).
  const realNow = Date.now
  Date.now = () => realNow() + 120_000
  t.after(() => (Date.now = realNow))
  // The next start: the activity search sees a new reply in C2's thread only.
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  slackState.matches = [...slackState.matches, { channel: { id: 'C2', name: 'web' }, ts: '600.000001', user: 'U2', text: 'answer', permalink: 'https://acme.slack.com/archives/C2/p600000001?thread_ts=200.000001&cid=C2' }]
  latest['200.000001'] = '600.000001'
  await again.tick()
  const n = calls.length
  await again.ask('threads.mine', { teamId: 'T1' })
  await again.settle()
  // Its root, then its newest reply: two calls for the one thread asked.
  assert.deepEqual(calls.slice(n).filter((c) => c.method === 'conversations.replies').map((c) => [c.params.ts, c.params.oldest ?? null]), [['200.000001', null], ['200.000001', '600.000001']])
  const c = await again.ask('threads.mine', { teamId: 'T1', kept: true })
  assert.deepEqual(c.threads.map((t) => [t.threadTs, t.latestReply]), [['200.000001', '600.000001'], ['100.000001', '160.000001']])
  // Refresh (past its 15 s) asks every thread again.
  const m = calls.length
  Date.now = () => realNow() + 140_000
  await again.ask('threads.mine', { teamId: 'T1', fresh: true })
  Date.now = realNow
  const refreshed = calls.slice(m).filter((c) => c.method === 'conversations.replies')
  assert.deepEqual(refreshed.map((c) => c.params.ts).sort(), ['100.000001', '200.000001'])
  assert.ok(refreshed.every((c) => !c.params.oldest), 'newest replies already fetched are not asked again')
  slackState.replies = null
})

test('threads.mine: the newest reply failing shows the root; Slack slowing down makes the list partial', async () => {
  const { ask, storage, secrets } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C2', name: 'web' }, ts: '200.000001', user: 'U1', text: 'question' }]
  let error = 'thread_not_found'
  slackState.replies = (p) =>
    p.oldest ? { ok: false, error } : { ok: true, messages: [{ ts: p.ts, user: 'U2', text: 'root', thread_ts: p.ts, reply_count: 1, latest_reply: '500.000001', reply_users: ['U2'] }] }
  const a = await ask('threads.mine', { teamId: 'T1' })
  assert.equal(a.threads[0].last, null)
  assert.equal(a.threads[0].root.text, 'root')
  assert.equal(a.partial, undefined, 'a reply gone is not a partial list')
  await deactivate()
  const kept = structuredClone(storage.get('threads.T1'))
  assert.equal(kept.threads.length, 1)
  error = 'ratelimited'
  const again = fakeOrca({ storage, secrets })
  const b = await again.ask('threads.mine', { teamId: 'T1', fresh: true })
  assert.equal(b.partial, true)
  assert.equal(b.threads[0].last, null, 'the row still shows the root')
  await deactivate()
  assert.deepEqual(storage.get('threads.T1'), kept, 'a partial list is not stored')
  slackState.replies = null
})

test('threads.mine: a thread kept without its newest reply (a list from before) is asked again', async (t) => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C2', name: 'web' }, ts: '200.000001', user: 'U1', text: 'question' }]
  slackState.replies = (p) => {
    const root = { ts: p.ts, user: 'U2', text: 'root', thread_ts: p.ts, reply_count: 1, latest_reply: '500.000001', reply_users: ['U2'] }
    return { ok: true, messages: p.oldest ? [root, { ts: p.oldest, user: 'U3', text: 'newest', thread_ts: p.ts }] : [root] }
  }
  await first.ask('threads.mine', { teamId: 'T1' })
  await deactivate()
  // As an older version stored it: no `last`.
  const old = first.storage.get('threads.T1')
  delete old.threads[0].last
  first.storage.set('threads.T1', old)
  const realNow = Date.now
  Date.now = () => realNow() + 120_000
  t.after(() => (Date.now = realNow))
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  await again.tick()
  await again.ask('threads.mine', { teamId: 'T1' })
  await again.settle()
  const c = await again.ask('threads.mine', { teamId: 'T1', kept: true })
  assert.equal(c.threads[0].last?.text, 'newest')
  slackState.replies = null
})

test('storage writes wait and go once per key; deactivate writes what waits', async () => {
  const { ask, storage } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('history.load', { teamId: 'T1', channel: 'C1' })
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '3.000003' })
  await ask('thread.read', { teamId: 'T1', channel: 'C1', threadTs: '1.000001', ts: '1.500000' })
  assert.equal(storage.has('history.T1'), false, 'answered before the write')
  await deactivate()
  assert.deepEqual(storage.get('history.T1').C1.messages.map((m) => m.ts), ['1.000001', '2.000002', '3.000003'])
  assert.equal(storage.get('activity.T1').seen.C1, undefined, 'marks older than 14 days are dropped')
  // A disconnect drops what waits for that workspace.
  const again = fakeOrca({ storage, secrets: new Map([['token.T1', 'xoxp-acme']]) })
  await again.ask('history.load', { teamId: 'T1', channel: 'G1' })
  await again.ask('ws.disconnect', { teamId: 'T1' })
  await deactivate()
  assert.equal(storage.has('history.T1'), false)
  assert.equal(storage.has('recent.T1'), false)
})

test('pruneMarks: read marks older than 14 days go, newer stay', () => {
  const now = 2_000_000_000_000
  const s = { ...emptyState(), seen: { C1: `${now / 1000 - 60}.000001`, C2: `${now / 1000 - 15 * 86400}.000001` }, threadSeen: { 'C1:1.1': '1.000001' } }
  pruneMarks(s, now)
  assert.deepEqual(Object.keys(s.seen), ['C1'])
  assert.deepEqual(s.threadSeen, {})
})

test('a team reload that changed nothing writes nothing and tells no panel', async () => {
  const first = fakeOrca()
  await first.ask('ws.connect', { token: 'xoxp-acme' })
  await first.ask('team.load', { teamId: 'T1' })
  const stored = first.storage.get('team.T1')
  const again = fakeOrca({ storage: first.storage, secrets: first.secrets })
  again.storage.set('team.T1', { ...stored, loadedAt: 1 })
  assert.equal((await again.ask('team.load', { teamId: 'T1' })).loadedAt, 1)
  await again.settle()
  assert.ok(!again.posts.some((p) => p.event === 'team.changed'), 'no event for the same list')
  assert.equal(again.storage.get('team.T1').loadedAt, 1, 'not written again')
})

test('activity.changed carries `recent` only when it changed', async () => {
  const { ask, tick, posts } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  slackState.matches = [{ channel: { id: 'C1' }, ts: '900.000001', user: 'U2', text: 'x' }]
  await tick()
  slackState.matches = [{ channel: { id: 'C1' }, ts: '900.000001', user: 'U2', text: 'x' }, { channel: { id: 'C1' }, ts: '950.000001', user: 'U2', text: 'y' }]
  await tick()
  const withRecent = posts.filter((p) => p.event === 'activity.changed').at(-1)
  assert.deepEqual(withRecent.payload.activity.recent, { C1: '950.000001' })
  await ask('conv.read', { teamId: 'T1', channel: 'C1', ts: '950.000001' })
  const after = posts.filter((p) => p.event === 'activity.changed').at(-1)
  assert.notEqual(after, withRecent)
  assert.equal('recent' in after.payload.activity, false)
  assert.deepEqual(after.payload.activity.convs, [])
  assert.deepEqual((await ask('activity.get', { teamId: 'T1' })).activity.recent, { C1: '950.000001' }, 'activity.get always has it')
})

test('sameItems compares activity items field by field', () => {
  const item = { channel: 'C1', threadTs: null, count: 1, mention: false, latestTs: '1.1', preview: { user: 'U2', botName: null, text: 'a' } }
  assert.equal(sameItems([item], [{ ...item, preview: { ...item.preview } }]), true)
  assert.equal(sameItems([item], [{ ...item, count: 2 }]), false)
  assert.equal(sameItems([item], [{ ...item, preview: { ...item.preview, text: 'b' } }]), false)
  assert.equal(sameItems([item], []), false)
})

test('copy message: a thread whole (names, dates, its files once), a reply alone, refused files named', async () => {
  const { ask } = fakeOrca()
  await ask('ws.connect', { token: 'xoxp-acme' })
  await ask('team.load', { teamId: 'T1', fresh: true })
  const file = (id, name, size = 3) => ({ id, name, size, url_private_download: `https://files.slack.com/files-pri/T1-${id}/download/${name}`, mimetype: 'application/pdf' })
  const parent = { ts: '1.000001', user: 'U2', text: 'Plan for <#C1|general>, see <https://a.example|the doc>', thread_ts: '1.000001', reply_count: 2, files: [file('F1', 'plan.pdf')] }
  const replies = [
    { ts: '1.500000', user: 'U1', text: 'ok <@U2>\nsecond line', thread_ts: '1.000001', files: [file('F1', 'plan.pdf')] },
    { ts: '2.000000', user: 'U2', text: 'done', thread_ts: '1.000001', files: [file('F2', 'secret.pdf')] },
    { ts: '3.000000', user: 'U1', text: 'code:\n```def f():\n    return 1```', thread_ts: '1.000001', files: [{ ...file('F3', 'report.html'), mimetype: 'text/html' }, { id: 'F4', name: 'Notes', filetype: 'quip', url_private: 'https://files.slack.com/files-pri/T1-F4/notes' }] }
  ]
  slackState.replies = (p) => ({ ok: true, messages: [parent, ...replies].filter((m) => (!p.oldest || Number(m.ts) >= Number(p.oldest)) && (!p.latest || Number(m.ts) <= Number(p.latest))) })
  const slackFetch = globalThis.fetch
  const downloads = []
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    if (href.startsWith('https://files.slack.com/')) {
      downloads.push({ href, auth: init.headers?.Authorization })
      // F2: as Slack answers without files:read, its sign-in page.
      if (href.includes('F2')) return new Response('<html>sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      // F3 is an HTML file of its own: copied as it is.
      if (href.includes('F3')) return new Response('<html>report</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      return new Response(new Uint8Array([37, 80, 68]), { status: 200, headers: { 'content-type': 'application/pdf' } })
    }
    return slackFetch(url, init)
  }
  const copies = []
  useClipboard({ files: true, copy: async (text, files, dir, options) => (copies.push({ text, files: files.map((f) => f.name), textFile: options?.textFile }), { files: files.length > 0 }) })
  try {
    const whole = await ask('message.copy', { teamId: 'T1', channel: 'C1', ts: '1.000001', threadTs: '1.000001', whole: true })
    assert.deepEqual(whole, { files: 2, skipped: 1, textOnly: false, reason: 'Slack did not give some files (signed out, or the app lacks access to them)' })
    const t = copies[0].text
    assert.match(t, /^Thread in #general · Acme \(4 messages\)\n\nRobin V\n/)
    // Code keeps its indentation; a canvas is named, not downloaded.
    assert.match(t, /def f\(\):\n    return 1/)
    assert.match(t, /Files: report\.html, Notes/)
    assert.ok(!downloads.some((d) => d.href.includes('F4')))
    assert.match(t, /Plan for #general, see the doc \(https:\/\/a\.example\)/)
    // A reply's own lines stay; mentions are names.
    assert.match(t, /ok @Robin V\nsecond line/)
    assert.equal(t.split('----------').length, 4)
    // plan.pdf once (shared again in a reply), with the workspace's token.
    assert.deepEqual(copies[0].files, ['plan.pdf', 'report.html'])
    assert.equal(downloads.filter((d) => d.href.includes('F1')).length, 1)
    assert.equal(downloads[0].auth, 'Bearer xoxp-acme')
    assert.match(copies[0].textFile, /^general \d{4}-\d\d-\d\d \d\d\.\d\d thread\.txt$/)
    // A reply in the thread: that one only.
    await ask('message.copy', { teamId: 'T1', channel: 'C1', ts: '1.500000', threadTs: '1.000001' })
    assert.match(copies[1].text, /^Sam in #general · Acme\n[^\n]+\n\nok @Robin V\nsecond line\nFiles: plan\.pdf\n$/)
    assert.match(copies[1].textFile, /message\.txt$/)
    await assert.rejects(ask('message.copy', { teamId: 'T1', channel: 'C1', ts: '9.000000', threadTs: '1.000001' }), /no longer in Slack/)
  } finally {
    useClipboard(null)
    globalThis.fetch = slackFetch
  }
})

test('notification lines: the app, then who and where (no leading app name twice), then the text', async () => {
  const { alerterArgs, noteLines } = await import('../src/notify.ts')
  const note = { title: 'Pieri', subtitle: '#tech-brevita · Finikos', body: 'perchè\nnella struttura', target: {} }
  assert.deepEqual(noteLines(note, 'Slack'), { app: 'Slack', who: 'Pieri · #tech-brevita · Finikos', text: 'perchè nella struttura' })
  assert.equal(noteLines({ title: 'Slack', subtitle: 'Acme', body: 'x', target: {} }, 'Slack').who, 'Acme')
  // Only a leading app name goes: a channel or person named like the app stays.
  assert.equal(noteLines({ title: 'Robin', subtitle: 'Slack · Acme', body: 'x', target: {} }, 'Slack').who, 'Robin · Slack · Acme')
  const args = alerterArgs(note, null, 'slack-orca', 'Slack')
  assert.deepEqual(args.slice(0, 2), ['--title=Slack', '--message=perchè nella struttura'])
  assert.ok(args.includes('--subtitle=Pieri · #tech-brevita · Finikos'))
  assert.ok(args.includes('--sound=default'))
  assert.ok(alerterArgs(note, null, 'slack-orca', 'Slack', 'Pop').includes('--sound=Pop'))
})

// ---------- real forwarding (browser session) ----------

const ACME_SESSION = { token: 'xoxc-1111-2222-3333-abcdef', cookie: 'xoxd-abc%2Fdef%3D', ua: 'Mozilla/5.0 Fake' }
/** A fake login: no browser; `run` gets the options and answers like browserLogin. */
function fakeLogin(run, browser = { name: 'Google Chrome', path: '/x' }) {
  const seen = []
  useLogin({ find: async () => browser, login: (o) => (seen.push(o), run(o)) })
  return seen
}
const sessionCalls = () => calls.filter((c) => c.method.startsWith('SESSION '))
const loginEnd = (posts) => posts.filter((p) => p.event === 'session.state').map((p) => p.payload)

async function loggedIn(extra = {}) {
  const orca = fakeOrca(extra)
  await orca.ask('ws.connect', { token: 'xoxp-acme' })
  fakeLogin(async (o) => ((await o.check(ACME_SESSION)) ? ACME_SESSION : Promise.reject(new Error('not ready'))))
  await orca.ask('session.login', { teamId: 'T1' })
  await orca.settle()
  return orca
}

test('forwarding login: the session is checked with auth.test, kept in the secrets only, the list says on', async () => {
  try {
    const { ask, secrets, storage, posts, logs } = await loggedIn()
    assert.deepEqual(loginEnd(posts), [{ teamId: 'T1', state: 'done' }])
    assert.deepEqual(JSON.parse(secrets.get('session.T1')), ACME_SESSION)
    assert.equal(storage.get('workspaces')[0].session, 'on')
    assert.ok(![...storage.values()].some((v) => JSON.stringify(v).includes('xoxc-')), 'never in storage')
    const check = sessionCalls()[0]
    assert.equal(check.method, 'SESSION auth.test')
    assert.equal(check.params.token, ACME_SESSION.token)
    assert.match(check.cookie, /^d=xoxd-abc%2Fdef%3D; d-s=\d+$/)
    assert.equal(check.auth, undefined)
    assert.equal(check.redirect, 'manual')
    assert.ok(!logs.some((l) => /xox[cdp]-/.test(l)), 'no token or cookie in the logs')
    assert.equal((await ask('ws.list')).workspaces[0].session, 'on')
  } finally {
    useLogin(null)
  }
})

test('forwarding login: another account is refused, nothing is kept', async () => {
  try {
    const { ask, secrets, posts } = fakeOrca()
    await ask('ws.connect', { token: 'xoxp-acme' })
    fakeLogin(async (o) => ((await o.check(ACME_SESSION)) ? ACME_SESSION : null))
    slackState.sessionUser = 'U5'
    await ask('session.login', { teamId: 'T1' })
    await new Promise((r) => setImmediate(r))
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    const [end] = loginEnd(posts)
    assert.equal(end.state, 'failed')
    assert.match(end.error, /another account/)
    assert.equal(secrets.has('session.T1'), false)
    slackState.sessionUser = undefined
    slackState.sessionTeam = 'T2'
    await assert.rejects(ask('session.paste', { teamId: 'T1', token: 'xoxc-1-2-abc', cookie: 'xoxd-a' }), (e) => e.code === 'conflict' && /another workspace/.test(e.message))
    assert.equal(secrets.has('session.T1'), false)
  } finally {
    useLogin(null)
  }
})

test('forwarding login: no browser, no keychain, one at a time, cancel', async () => {
  try {
    const plain = fakeOrca({ keychain: false })
    await plain.ask('ws.connect', { token: 'xoxp-acme' })
    fakeLogin(async () => ACME_SESSION)
    await assert.rejects(plain.ask('session.login', { teamId: 'T1' }), (e) => e.code === 'not_permitted' && /keychain/.test(e.message))
    await assert.rejects(plain.ask('session.paste', { teamId: 'T1', token: 'xoxc-1-2-abc', cookie: 'xoxd-a' }), (e) => e.code === 'not_permitted')

    const { ask, posts } = fakeOrca()
    await ask('ws.connect', { token: 'xoxp-acme' })
    useLogin({ find: async () => null, login: async () => ACME_SESSION })
    await assert.rejects(ask('session.login', { teamId: 'T1' }), (e) => e.code === 'unavailable' && /No Chrome/.test(e.message))

    // A login that waits until it is cancelled, as the real one does.
    const seen = fakeLogin((o) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('The login was cancelled.'), { code: 'cancelled' })))))
    assert.deepEqual(await ask('session.login', { teamId: 'T1' }), { browser: 'Google Chrome' })
    assert.equal(seen[0].url, 'https://acme.slack.com/')
    assert.equal(seen[0].timeoutMs, 5 * 60_000)
    await assert.rejects(ask('session.login', { teamId: 'T1' }), (e) => e.code === 'conflict')
    await ask('session.cancel', { teamId: 'T1' })
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    assert.deepEqual(loginEnd(posts), [{ teamId: 'T1', state: 'cancelled' }])
    // The worker going away cancels a login under way too.
    fakeLogin((o) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { code: 'cancelled' })))))
    await ask('session.login', { teamId: 'T1' })
    await deactivate()
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    assert.equal(loginEnd(posts).at(-1).state, 'cancelled')
  } finally {
    useLogin(null)
  }
})

test('real forward: chat.shareMessage on the workspace host with the session; a person gets a DM first (xoxp)', async () => {
  try {
    const { ask } = await loggedIn()
    calls.length = 0
    const out = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1', comment: 'look &amp; see' })
    assert.deepEqual(out, { channel: 'G1', ts: '6.000006', native: true })
    const share = calls.find((c) => c.method === 'SESSION chat.shareMessage')
    assert.equal(share.params.token, ACME_SESSION.token)
    assert.deepEqual([share.params.channel, share.params.timestamp, share.params.share_channel], ['C1', '1.000001', 'G1'])
    assert.equal(JSON.parse(share.params.blocks)[0].elements[0].elements[0].text, 'look & see')
    assert.equal(share.ua, 'Mozilla/5.0 Fake')
    assert.equal(slackState.posted.length, 0, 'no link posted')
    assert.ok(!calls.some((c) => c.method === 'chat.getPermalink'))

    calls.length = 0
    await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', toUser: 'U9' })
    assert.deepEqual(calls.map((c) => c.method), ['conversations.open', 'SESSION chat.shareMessage'])
    assert.equal(calls[0].auth, 'Bearer xoxp-acme')
    assert.equal(calls[1].params.share_channel, 'D77')
    assert.equal(calls[1].params.blocks, undefined)
  } finally {
    useLogin(null)
  }
})

test('real forward refused as a session: a link goes, the user is told once, the session is marked expired', async () => {
  try {
    const { ask, secrets, posts } = await loggedIn()
    slackState.shareError = 'invalid_auth'
    const out = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    assert.equal(out.native, false)
    assert.match(out.notice, /needs a new login/)
    assert.equal(slackState.posted.at(-1).text, 'https://acme.slack.com/archives/C1/p1000001')
    assert.equal(secrets.has('session.T1'), false)
    assert.equal(posts.filter((p) => p.event === 'ws.changed').at(-1).payload.workspaces[0].session, 'expired')
    // Next time: no session call, a link, no notice again.
    calls.length = 0
    const again = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    assert.deepEqual(again, { channel: 'G1', ts: '5.000005', native: false })
    assert.equal(sessionCalls().length, 0)
    // A new login turns it on again.
    slackState.shareError = undefined
    await ask('session.login', { teamId: 'T1' })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal((await ask('ws.list')).workspaces[0].session, 'on')
  } finally {
    useLogin(null)
  }
})

test('real forward: unknown_method also expires; another refusal sends a link and keeps the session; no network, no second send', async () => {
  try {
    const { ask, secrets } = await loggedIn()
    slackState.shareError = 'channel_not_found'
    const out = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    assert.deepEqual([out.native, /channel_not_found/.test(out.notice)], [false, true])
    assert.ok(secrets.has('session.T1'))
    slackState.shareError = undefined
    slackState.sessionDown = true
    const before = slackState.posted.length
    await assert.rejects(ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' }), (e) => e.code === 'unavailable' && /Check the chat/.test(e.message))
    assert.equal(slackState.posted.length, before)
    slackState.sessionDown = false
    slackState.shareError = 'unknown_method'
    const gone = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    assert.match(gone.notice, /needs a new login/)
    assert.equal(secrets.has('session.T1'), false)
  } finally {
    useLogin(null)
  }
})

test('forwarding session: log out, disconnect and another person delete it; a new token for the same person keeps it', async () => {
  try {
    const { ask, secrets } = await loggedIn()
    await ask('ws.connect', { token: 'xoxp-acme' })
    assert.ok(secrets.has('session.T1'))
    assert.equal((await ask('ws.list')).workspaces[0].session, 'on')
    const out = await ask('session.logout', { teamId: 'T1' })
    assert.equal(out.workspaces[0].session, undefined)
    assert.equal(secrets.has('session.T1'), false)

    await ask('session.paste', { teamId: 'T1', token: 'xoxc-1-2-abc', cookie: 'd=xoxd-a%2Fb' })
    assert.deepEqual(JSON.parse(secrets.get('session.T1')), { token: 'xoxc-1-2-abc', cookie: 'xoxd-a%2Fb', ua: '' })
    await ask('ws.disconnect', { teamId: 'T1' })
    assert.equal(secrets.has('session.T1'), false)

    // Another person connects the same workspace: the first one's session goes.
    await ask('ws.connect', { token: 'xoxp-acme' })
    await ask('session.paste', { teamId: 'T1', token: 'xoxc-1-2-abc', cookie: 'xoxd-a' })
    slackState.xoxpUser = 'U5'
    const other = await ask('ws.connect', { token: 'xoxp-acme' })
    assert.equal(other.workspace.session, undefined)
    assert.equal(secrets.has('session.T1'), false)
  } finally {
    useLogin(null)
  }
})

test('real forward: a 502 or an unreadable answer is not a refusal: no link goes (no double send)', async () => {
  try {
    const { ask, secrets } = await loggedIn()
    slackState.shareStatus = 502
    await assert.rejects(ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' }), (e) => e.code === 'unavailable')
    assert.equal(slackState.posted.length, 0)
    slackState.shareStatus = 200
    await assert.rejects(ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' }), (e) => e.code === 'unavailable')
    assert.equal(slackState.posted.length, 0)
    assert.ok(secrets.has('session.T1'))
  } finally {
    useLogin(null)
  }
})

test('forwarding login: two at once, only one browser; a network hiccup while waiting is "not yet"', async () => {
  try {
    const { ask } = fakeOrca()
    await ask('ws.connect', { token: 'xoxp-acme' })
    let finds = 0
    let release
    const gate = new Promise((r) => (release = r))
    const runs = []
    useLogin({
      find: async () => (finds++, await gate, { name: 'Google Chrome', path: '/x' }),
      login: (o) => (runs.push(o), new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { code: 'cancelled' })))))
    })
    const first = ask('session.login', { teamId: 'T1' })
    await assert.rejects(ask('session.login', { teamId: 'T1' }), (e) => e.code === 'conflict')
    release()
    await first
    assert.equal(finds, 1)
    // auth.test cannot reach Slack: the login keeps waiting instead of failing.
    slackState.sessionDown = true
    assert.equal(await runs[0].check(ACME_SESSION), false)
    slackState.sessionDown = false
    assert.equal(await runs[0].check(ACME_SESSION), true)
    await ask('session.cancel', { teamId: 'T1' })
  } finally {
    useLogin(null)
  }
})

test('real forward: a session refused after a newer login replaced it does not delete the new one', async () => {
  try {
    const { ask, secrets } = await loggedIn()
    // Warm the session in memory, then a new login (paste) replaces it while the forward is under way.
    await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    slackState.onShare = async () => {
      slackState.onShare = null
      await ask('session.paste', { teamId: 'T1', token: 'xoxc-9-9-new', cookie: 'xoxd-new' })
    }
    slackState.shareError = 'invalid_auth'
    const out = await ask('message.forward', { teamId: 'T1', channel: 'C1', ts: '1.000001', to: 'G1' })
    assert.equal(out.native, false)
    assert.equal(JSON.parse(secrets.get('session.T1')).token, 'xoxc-9-9-new')
    assert.equal((await ask('ws.list')).workspaces[0].session, 'on')
  } finally {
    useLogin(null)
  }
})

test('forwarding login: a cancel during auth.test ends as cancelled, not as an error', async () => {
  try {
    const { ask, posts } = fakeOrca()
    await ask('ws.connect', { token: 'xoxp-acme' })
    fakeLogin(async (o) => {
      await ask('session.cancel', { teamId: 'T1' })
      slackState.sessionDown = true
      return (await o.check(ACME_SESSION)) ? ACME_SESSION : null
    })
    await ask('session.login', { teamId: 'T1' })
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    slackState.sessionDown = false
    assert.deepEqual(loginEnd(posts), [{ teamId: 'T1', state: 'cancelled' }])
  } finally {
    useLogin(null)
  }
})

test('rich_text lists become marked lines for the panel; Slack text stays for copy and search', async () => {
  const { toMessage, richListText } = await import('../src/worker.ts')
  const blocks = [{ type: 'rich_text', elements: [
    { type: 'rich_text_section', elements: [{ type: 'text', text: 'Plan for ' }, { type: 'text', text: 'Monday ', style: { bold: true } }, { type: 'user', user_id: 'U1' }, { type: 'text', text: ':\n' }] },
    { type: 'rich_text_list', style: 'bullet', elements: [
      { type: 'rich_text_section', elements: [{ type: 'text', text: 'first ' }, { type: 'link', url: 'https://ex.com/a?b=1&c=2', text: 'doc' }] },
      { type: 'rich_text_section', elements: [{ type: 'text', text: 'two\nlines' }, { type: 'emoji', name: 'wave', skin_tone: 3 }] }] },
    { type: 'rich_text_list', style: 'ordered', indent: 1, offset: 2, elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'sub <x>', style: { italic: true, code: false } }] }] },
    { type: 'rich_text_preformatted', elements: [{ type: 'text', text: 'a ``` b', style: { bold: true } }] },
    { type: 'rich_text_quote', elements: [{ type: 'text', text: 'q' }] }] }]
  const text = 'Plan for *Monday* <@U1>:\n• first <https://ex.com/a?b=1&amp;c=2|doc>\n• two\n   lines:wave::skin-tone-3:\n    3. _sub &lt;x&gt;_\n```\na `\u200b`` b\n```\n&gt; q'
  assert.equal(richListText(blocks), text)
  const m = toMessage({ ts: '1.000001', user: 'U2', text: 'Plan for Monday', blocks }, 'U1')
  assert.equal(m.ownText, text)
  assert.equal(m.text, 'Plan for Monday')
  // No list: Slack's own text, no ownText.
  const plain = toMessage({ ts: '1.000002', user: 'U2', text: 'hi', blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'hi' }] }] }] }, 'U1')
  assert.equal(plain.ownText, undefined)
  assert.equal(richListText(null), null)
  // A bot's header and sections live only in Slack's text: that text stays.
  const bot = toMessage({ ts: '1.000003', user: 'U2', text: 'Deploy done: header, summary and steps', blocks: [{ type: 'header', text: { type: 'plain_text', text: 'Deploy' } }, ...blocks] }, 'U1')
  assert.equal(bot.ownText, undefined)
  // Marks on each line, so a style over a line break still shows.
  const two = richListText([{ type: 'rich_text', elements: [{ type: 'rich_text_list', style: 'bullet', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'a\nb ', style: { bold: true } }] }] }] }])
  assert.equal(two, '• *a*\n   *b* ')
})
