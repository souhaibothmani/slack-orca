// src/worker.ts's activate(orca) over a fake Orca host and a fake Slack behind fetch.
// node --experimental-strip-types --test test/
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import activate, { SCOPES } from '../src/worker.ts'

const ALL_SCOPES = SCOPES.join(',')
let calls
let scopes
let slackState

function fakeSlack() {
  calls = []
  scopes = ALL_SCOPES
  slackState = { posted: [] }
  globalThis.fetch = async (url, init) => {
    const method = String(url).replace('https://slack.com/api/', '')
    const params = Object.fromEntries(new URLSearchParams(String(init.body)))
    const auth = init.headers.Authorization
    calls.push({ method, params, auth })
    const json = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } })
    if (auth === 'Bearer xoxp-revoked') return json({ ok: false, error: 'token_revoked' })
    if (method === 'auth.test') {
      const team = auth.includes('side') ? { team_id: 'T2', team: 'Side' } : { team_id: 'T1', team: 'Acme' }
      return json({ ok: true, ...team, url: 'https://acme.slack.com/', user_id: 'U1', user: 'sam' }, { 'x-oauth-scopes': scopes })
    }
    if (method === 'users.conversations') {
      if (!params.cursor)
        return json({ ok: true, channels: [{ id: 'C1', name: 'general', is_channel: true }, { id: 'D1', is_im: true, user: 'U2' }], response_metadata: { next_cursor: 'p2' } })
      return json({ ok: true, channels: [{ id: 'G1', name: 'web', is_private: true }, { id: 'M1', name: 'mpdm-a--b-1', is_mpim: true }, { id: 'D9', is_im: true, user: 'U9', is_user_deleted: true }], response_metadata: { next_cursor: '' } })
    }
    if (method === 'users.list') {
      if (slackState.bigTeam && params.cursor) return new Response('', { status: 429, headers: { 'Retry-After': '30' } })
      if (slackState.bigTeam) return json({ ok: true, members: [{ id: 'U1', name: 'sam', profile: {} }], response_metadata: { next_cursor: 'more' } })
      return json({ ok: true, members: [{ id: 'U1', name: 'sam', profile: { display_name: '', real_name: 'Sam' } }, { id: 'U2', name: 'robin', profile: { display_name: 'Robin V', real_name: 'Robin Vale' } }] })
    }
    if (method === 'users.info') {
      if (params.user === 'U404') return json({ ok: false, error: 'user_not_found' })
      if (params.user === 'U7' && slackState.infoDown) return json({ ok: false, error: 'ratelimited' })
      return json({ ok: true, user: { id: params.user, name: 'ext', profile: { real_name: 'External Person' } } })
    }
    if (method === 'conversations.history') {
      if (params.channel === 'CRATE') return new Response('', { status: 429, headers: { 'Retry-After': '7' } })
      if (params.channel === 'CSCOPE') return json({ ok: false, error: 'missing_scope', needed: 'groups:history' })
      return json({
        ok: true,
        has_more: true,
        messages: [
          { ts: '3.000003', user: 'U7', text: 'hey <@U404>', reactions: [{ name: '+1', count: 2, users: ['U1', 'U2'] }] },
          { ts: '2.000002', subtype: 'bot_message', username: 'GitHub', text: '', attachments: [{ fallback: 'PR merged' }] },
          { ts: '1.000001', user: 'U2', text: 'parent', thread_ts: '1.000001', reply_count: 2, files: [{ name: 'a.pdf', permalink: 'https://x/f' }, { mode: 'tombstone' }], edited: { ts: '9' } }
        ]
      })
    }
    if (method === 'conversations.replies') return json({ ok: true, messages: [{ ts: '1.000001', user: 'U2', text: 'parent', thread_ts: '1.000001' }, { ts: '1.500000', user: 'U1', text: 'r', thread_ts: '1.000001' }] })
    if (method === 'chat.postMessage') {
      slackState.posted.push(params)
      return json({ ok: true, ts: '5.000005', message: { ts: '5.000005', user: 'U1', text: params.text, thread_ts: params.thread_ts } })
    }
    if (method === 'chat.update') return json({ ok: true, ts: params.ts, text: params.text })
    if (method === 'chat.delete') return json({ ok: true })
    return json({ ok: false, error: 'unknown_method' })
  }
}

function fakeOrca({ keychain = true } = {}) {
  const handlers = {}
  const storage = new Map()
  const secrets = new Map()
  const posts = []
  const orca = {
    host: { call: async (name) => (name === 'secrets.protection' ? { status: keychain ? 'os-keyring' : 'unavailable' } : null) },
    panels: { handle: (name, fn) => ((handlers[name] = fn), { dispose() {} }), post: (event, payload) => posts.push({ event, payload }) },
    storage: {
      get: async (k) => (storage.has(k) ? structuredClone(storage.get(k)) : null),
      set: async (k, v) => void storage.set(k, structuredClone(v)),
      delete: async (k) => void storage.delete(k),
      keys: async () => [...storage.keys()]
    },
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    log: () => {}
  }
  activate(orca)
  const ask = (name, input) => handlers[name](input, { panel: { id: 'p' }, signal: new AbortController().signal })
  return { ask, storage, secrets, posts }
}

beforeEach(fakeSlack)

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
  assert.equal(a, b)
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
  assert.deepEqual(parent.files, [{ name: 'a.pdf', url: 'https://x/f' }, { name: 'Deleted file', url: null }])
  assert.equal(parent.replyCount, 2)
  assert.equal(parent.edited, true)
  assert.equal(bot.botName, 'GitHub')
  assert.equal(bot.text, 'PR merged')
  assert.deepEqual(last.reactions, [{ name: '+1', count: 2, mine: true }])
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
