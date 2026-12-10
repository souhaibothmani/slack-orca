// src/session.ts: the chat.shareMessage request, the session read from a browser (over a fake
// DevTools server: a hand-made WebSocket server, no real browser), and its checks.
// node --experimental-strip-types --test test/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  SESSION_GONE,
  browserCandidates,
  browserLogin,
  commentBlocks,
  cookieHeader,
  dCookie,
  devtoolsAddress,
  pastedSession,
  sameAccount,
  sessionApi,
  sessionCall,
  sessionRequest,
  clearOldProfiles,
  shareParams,
  teamsInLocalConfig,
  tokenFromLocalConfig
} from '../src/session.ts'

// A localConfig_v2 as the Slack web client keeps it, written by hand (invented teams and tokens).
const LOCAL_CONFIG = JSON.stringify({
  lastActiveTeamId: 'T1',
  teams: {
    T1: { id: 'T1', name: 'Acme Studio', url: 'https://acme.slack.com/', domain: 'acme', token: 'xoxc-1111-2222-3333-abcdef', user_id: 'U1' },
    T2: { id: 'T2', name: 'Side Project', url: 'https://side.slack.com/', domain: 'side', token: 'xoxc-4444-5555-6666-fedcba', user_id: 'U9' }
  }
})
const SESSION = { token: 'xoxc-1111-2222-3333-abcdef', cookie: 'xoxd-abc%2Fdef%3D', ua: 'Mozilla/5.0 Fake' }

test('sessionApi: only https slack.com workspaces', () => {
  assert.equal(sessionApi('https://acme.slack.com/'), 'https://acme.slack.com/api/')
  assert.equal(sessionApi('https://Acme.Enterprise.slack.com/x'), 'https://acme.enterprise.slack.com/api/')
  for (const bad of ['http://acme.slack.com/', 'https://acme.slack.com.evil.com/', 'https://slack.com/', 'https://evilslack.com/', 'https://acme.slack.com:8443/', 'https://u:p@acme.slack.com/', 'https://files.slack.com/', 'https://app.slack.com/', 'nonsense', ''])
    assert.equal(sessionApi(bad), null, bad)
})

test('cookieHeader: d as kept (escaped when not URL-safe), d-s ten seconds back', () => {
  assert.equal(cookieHeader('xoxd-abc%2Fdef%3D', 1_700_000_000_000), 'd=xoxd-abc%2Fdef%3D; d-s=1699999990')
  assert.equal(cookieHeader('xoxd-abc/def=', 1_700_000_000_000), 'd=xoxd-abc%2Fdef%3D; d-s=1699999990')
})

test('chat.shareMessage request: form fields, cookie, user agent, no redirects followed', () => {
  const { url, init } = sessionRequest('https://acme.slack.com/api/', SESSION, 'chat.shareMessage', shareParams('C1', '1.000001', 'G1', 'look at this &amp; <@U2>'), 1_700_000_000_000)
  assert.equal(url, 'https://acme.slack.com/api/chat.shareMessage')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'manual')
  assert.deepEqual(init.headers, { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: 'd=xoxd-abc%2Fdef%3D; d-s=1699999990', 'User-Agent': 'Mozilla/5.0 Fake' })
  const form = Object.fromEntries(new URLSearchParams(init.body))
  assert.deepEqual(Object.keys(form), ['token', 'channel', 'timestamp', 'share_channel', 'blocks'])
  assert.equal(form.token, SESSION.token)
  assert.deepEqual([form.channel, form.timestamp, form.share_channel], ['C1', '1.000001', 'G1'])
  assert.deepEqual(JSON.parse(form.blocks), [
    { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'look at this & ' }, { type: 'user', user_id: 'U2' }] }] }
  ])
  // No comment: no blocks field (as c3-oss's test asserts).
  assert.deepEqual(shareParams('C1', '1.000001', 'D2', ''), { channel: 'C1', timestamp: '1.000001', share_channel: 'D2' })
  // A pasted session has no user agent: Node's own is sent.
  assert.equal(sessionRequest('https://acme.slack.com/api/', { ...SESSION, ua: '' }, 'auth.test', {}).init.headers['User-Agent'], undefined)
})

test('the session is used for auth.test and chat.shareMessage only, on the workspace host only', () => {
  for (const method of ['chat.postMessage', 'conversations.history', 'users.list'])
    assert.throws(() => sessionRequest('https://acme.slack.com/api/', SESSION, method, {}), (e) => e.code === 'not_permitted')
  assert.throws(() => sessionRequest('https://evil.example/api/', SESSION, 'auth.test', {}), (e) => e.code === 'not_permitted')
  assert.throws(() => sessionRequest('https://slack.com/api/', SESSION, 'auth.test', {}), (e) => e.code === 'not_permitted')
})

test('comment blocks: mentions, channels, groups, broadcasts and links; unknown tokens stay text', () => {
  const [block] = commentBlocks('hi <@U2|robin> in <#C1|general>, <!subteam^S9|team> <!here> see <https://example.com/a?b=1&amp;c=2|the doc> &lt;x&gt; <mailto:a@b.c> <tel:123>\nbye')
  assert.deepEqual(block.elements[0].elements, [
    { type: 'text', text: 'hi ' },
    { type: 'user', user_id: 'U2' },
    { type: 'text', text: ' in ' },
    { type: 'channel', channel_id: 'C1' },
    { type: 'text', text: ', ' },
    { type: 'usergroup', usergroup_id: 'S9' },
    { type: 'text', text: ' ' },
    { type: 'broadcast', range: 'here' },
    { type: 'text', text: ' see ' },
    { type: 'link', url: 'https://example.com/a?b=1&c=2', text: 'the doc' },
    { type: 'text', text: ' <x> ' },
    { type: 'link', url: 'mailto:a@b.c' },
    { type: 'text', text: ' <tel:123>\nbye' }
  ])
  assert.equal(commentBlocks('   '), null)
})

test('localConfig_v2: the token of the wanted team only', () => {
  assert.equal(tokenFromLocalConfig(LOCAL_CONFIG, 'T1'), 'xoxc-1111-2222-3333-abcdef')
  assert.equal(tokenFromLocalConfig(LOCAL_CONFIG, 'T2'), 'xoxc-4444-5555-6666-fedcba')
  assert.equal(tokenFromLocalConfig(LOCAL_CONFIG, 'T3'), null)
  assert.equal(tokenFromLocalConfig(JSON.stringify({ teams: { T1: { token: 'xoxp-not-a-session' } } }), 'T1'), null)
  for (const bad of [null, '', 'not json', '[]', '{"teams":null}']) assert.equal(tokenFromLocalConfig(bad, 'T1'), null)
  assert.deepEqual(teamsInLocalConfig(LOCAL_CONFIG), ['T1', 'T2'])
  assert.deepEqual(teamsInLocalConfig('nope'), [])
})

test('the d cookie: slack.com only, an xoxd- value', () => {
  const cookies = [
    { name: 'd', domain: '.evil.com', value: 'xoxd-stolen' },
    { name: 'b', domain: '.slack.com', value: 'x' },
    { name: 'd', domain: '.slack.com', value: 'xoxd-abc%2Fdef%3D' }
  ]
  assert.equal(dCookie(cookies), 'xoxd-abc%2Fdef%3D')
  assert.equal(dCookie([{ name: 'd', domain: '.slack.com', value: 'other' }]), null)
  assert.equal(dCookie(null), null)
})

test('sameAccount: another workspace or another person is refused', () => {
  const want = { teamId: 'T1', userId: 'U1', name: 'Acme Studio' }
  assert.doesNotThrow(() => sameAccount({ team_id: 'T1', user_id: 'U1' }, want))
  assert.throws(() => sameAccount({ team_id: 'T2', user_id: 'U1' }, want), (e) => e.code === 'conflict' && /another workspace/.test(e.message))
  assert.throws(() => sameAccount({ team_id: 'T1', user_id: 'U5' }, want), (e) => e.code === 'conflict' && /another account/.test(e.message))
})

test('a pasted session: xoxc- token and the d value, "d=" and attributes trimmed', () => {
  assert.deepEqual(pastedSession(' xoxc-1-2-abc ', 'd=xoxd-a%2Fb; Path=/'), { token: 'xoxc-1-2-abc', cookie: 'xoxd-a%2Fb', ua: '' })
  assert.throws(() => pastedSession('xoxp-1', 'xoxd-a'), (e) => e.code === 'invalid_params')
  assert.throws(() => pastedSession('xoxc-1', 'abc'), (e) => e.code === 'invalid_params')
})

test('session errors that mean "log in again"', () => {
  for (const e of ['invalid_auth', 'not_authed', 'unknown_method', 'session_gone']) assert.ok(SESSION_GONE.has(e))
  for (const e of ['channel_not_found', 'message_not_found', 'ratelimited']) assert.ok(!SESSION_GONE.has(e))
})

test('DevToolsActivePort: 127.0.0.1 and a browser path only', () => {
  assert.equal(devtoolsAddress('53817\n/devtools/browser/0a1b-2c\n'), 'ws://127.0.0.1:53817/devtools/browser/0a1b-2c')
  for (const bad of ['', '0\n/devtools/browser/a', '99999\n/devtools/browser/a', '9222\n/devtools/page/a', '9222\n/devtools/browser/a?x=1']) assert.equal(devtoolsAddress(bad), null, bad)
})

test('browsers: Chrome first, then Brave, Edge, Chromium, Arc, in /Applications and ~/Applications', () => {
  const mac = browserCandidates('darwin', '/Users/sam')
  assert.deepEqual([...new Set(mac.map((b) => b.name))], ['Google Chrome', 'Brave', 'Microsoft Edge', 'Chromium', 'Arc'])
  assert.equal(mac[0].path, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.equal(mac[1].path, '/Users/sam/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.deepEqual(browserCandidates('win32', 'C:\\'), [])
})

// ---------- the login, over a fake browser ----------

/** A WebSocket server, by hand (text frames only): enough for the DevTools JSON messages. */
function wsServer(onMessage) {
  const server = http.createServer()
  const sockets = new Set()
  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
    socket.on('close', () => sockets.delete(socket))
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const send = (obj) => {
      const data = Buffer.from(JSON.stringify(obj))
      let head
      if (data.length < 126) head = Buffer.from([0x81, data.length])
      else {
        head = Buffer.alloc(4)
        head[0] = 0x81
        head[1] = 126
        head.writeUInt16BE(data.length, 2)
      }
      if (!socket.destroyed) socket.write(Buffer.concat([head, data]))
    }
    let buf = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (buf.length < 2) return
        const op = buf[0] & 0x0f
        let len = buf[1] & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          off = 4
        }
        const masked = buf[1] & 0x80
        if (buf.length < off + (masked ? 4 : 0) + len) return
        const mask = masked ? buf.subarray(off, off + 4) : null
        if (masked) off += 4
        const payload = Buffer.from(buf.subarray(off, off + len))
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
        buf = buf.subarray(off + len)
        if (op === 8) return void socket.end(Buffer.from([0x88, 0]))
        if (op === 1) onMessage(JSON.parse(payload.toString()), send)
      }
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        close: () => {
          for (const s of sockets) s.destroy()
          return new Promise((r) => server.close(r))
        }
      })
    )
  )
}

/** A fake Chromium: a DevTools server, and a launch that writes DevToolsActivePort as Chrome does. */
async function fakeBrowser(state) {
  const seen = []
  let exit
  const exited = new Promise((r) => (exit = r))
  let gone = false
  const quit = () => {
    if (!gone) (gone = true), exit()
  }
  const server = await wsServer((msg, send) => {
    seen.push(msg.method)
    const reply = (result) => send({ id: msg.id, result, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) })
    if (msg.method === 'Browser.getVersion') return reply({ userAgent: 'Mozilla/5.0 Fake' })
    if (msg.method === 'Target.getTargets')
      return reply({ targetInfos: [{ targetId: 'P0', type: 'page', url: 'https://evil.example/' }, { targetId: 'P1', type: 'page', url: state.url ?? 'https://app.slack.com/client/T1/C1' }] })
    if (msg.method === 'Target.attachToTarget') return reply({ sessionId: 'S-' + msg.params.targetId })
    if (msg.method === 'Runtime.evaluate') {
      state.evaluatedOn = (state.evaluatedOn ?? []).concat(msg.sessionId)
      return reply({ result: { type: 'string', value: state.localConfig ?? null } })
    }
    if (msg.method === 'Storage.getCookies') return reply({ cookies: state.cookies ?? [] })
    if (msg.method === 'Browser.close') {
      reply({})
      if (!state.ignoreClose) quit()
      return
    }
    send({ id: msg.id, error: { message: 'unknown' } })
  })
  const launched = []
  const launch = async (file, args) => {
    const dir = args.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    launched.push({ file, args, dir, dirMode: fs.statSync(dir).mode & 0o777, prefs: fs.readFileSync(path.join(dir, 'Default', 'Preferences'), 'utf8'), prefsMode: fs.statSync(path.join(dir, 'Default', 'Preferences')).mode & 0o777 })
    fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), `${server.port}\n/devtools/browser/fake-1\n`)
    if (state.windowClosesAfter) setTimeout(quit, state.windowClosesAfter)
    return { kill: (signal) => ((state.killed = (state.killed ?? []).concat(signal)), quit()), exited, gone: () => gone }
  }
  return { seen, launched, launch, close: server.close }
}

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'slack-orca-test-'))
const leftovers = (root) => fs.readdirSync(root)
const CHROME = { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
const options = (fake, root, extra = {}) => ({
  browser: CHROME,
  url: 'https://acme.slack.com/',
  teamId: 'T1',
  timeoutMs: 5000,
  signal: new AbortController().signal,
  check: async () => true,
  launch: fake.launch,
  pollMs: 20,
  tmp: root,
  ...extra
})

test('login: a private profile, the token of this team and the d cookie, then the browser closes and the profile goes', async () => {
  const state = {
    localConfig: LOCAL_CONFIG,
    cookies: [
      { name: 'd', domain: '.evil.com', value: 'xoxd-no' },
      { name: 'd', domain: '.slack.com', value: 'xoxd-abc%2Fdef%3D' }
    ]
  }
  const fake = await fakeBrowser(state)
  const root = tmpRoot()
  const checked = []
  let first = true
  try {
    const session = await browserLogin(
      options(fake, root, {
        // The first check finds Slack not ready yet: the login keeps waiting.
        check: async (s) => (checked.push(s), first ? ((first = false), false) : true)
      })
    )
    assert.deepEqual(session, SESSION)
    assert.equal(checked.length, 2)
    const [run] = fake.launched
    assert.equal(run.file, CHROME.path)
    assert.ok(run.args.includes('--remote-debugging-port=0'))
    assert.ok(run.args.includes('--remote-debugging-address=127.0.0.1'))
    assert.equal(run.args.at(-1), 'https://acme.slack.com/')
    assert.equal(run.dirMode, 0o700)
    assert.equal(run.prefsMode, 0o600)
    assert.deepEqual(JSON.parse(run.prefs), { policy: { url_blocklist: ['slack:*'] } })
    // Only the Slack tab is read; the browser is asked to close; the profile is deleted.
    assert.deepEqual([...new Set(state.evaluatedOn)], ['S-P1'])
    assert.ok(fake.seen.includes('Browser.close'))
    assert.equal(state.killed, undefined)
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: another account stops it at once; the browser closes and the profile goes', async () => {
  const fake = await fakeBrowser({ localConfig: LOCAL_CONFIG, cookies: [{ name: 'd', domain: '.slack.com', value: 'xoxd-abc' }] })
  const root = tmpRoot()
  try {
    const refuse = async () => {
      throw Object.assign(new Error('This session is another account.'), { code: 'conflict' })
    }
    await assert.rejects(browserLogin(options(fake, root, { check: refuse })), (e) => e.code === 'conflict')
    assert.ok(fake.seen.includes('Browser.close'))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: logged in to another workspace only, the time runs out with that said', async () => {
  const other = JSON.stringify({ teams: { T2: { token: 'xoxc-4444-5555' } } })
  const fake = await fakeBrowser({ localConfig: other, cookies: [{ name: 'd', domain: '.slack.com', value: 'xoxd-abc' }] })
  const root = tmpRoot()
  try {
    await assert.rejects(browserLogin(options(fake, root, { timeoutMs: 300 })), (e) => e.code === 'timeout' && /another workspace/.test(e.message))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: cancel kills a browser that does not quit by itself, and deletes the profile', async () => {
  const state = { localConfig: null, ignoreClose: true }
  const fake = await fakeBrowser(state)
  const root = tmpRoot()
  const abort = new AbortController()
  try {
    setTimeout(() => abort.abort(), 150)
    await assert.rejects(browserLogin(options(fake, root, { signal: abort.signal })), (e) => e.code === 'cancelled')
    assert.deepEqual(state.killed, ['SIGTERM'])
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: the window closed by the person ends it', async () => {
  const fake = await fakeBrowser({ localConfig: null, windowClosesAfter: 100 })
  const root = tmpRoot()
  try {
    await assert.rejects(browserLogin(options(fake, root)), (e) => e.code === 'cancelled' && /closed/.test(e.message))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: no slack.com address, no browser started', async () => {
  const fake = await fakeBrowser({})
  try {
    await assert.rejects(browserLogin(options(fake, os.tmpdir(), { url: 'https://evil.example/' })), (e) => e.code === 'not_permitted')
    assert.equal(fake.launched.length, 0)
  } finally {
    await fake.close()
  }
})

test('sessionCall: a refusal is action_failed with Slack\'s error; a 5xx or an unreadable answer is unavailable', async () => {
  const real = globalThis.fetch
  const answer = (status, body) => (globalThis.fetch = async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } }))
  try {
    answer(200, '{"ok":false,"error":"invalid_auth"}')
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}), (e) => e.code === 'action_failed' && e.slack === 'invalid_auth')
    answer(302, '')
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}), (e) => e.slack === 'session_gone')
    answer(503, 'down')
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}), (e) => e.code === 'unavailable')
    answer(200, '{"ok":tr')
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}), (e) => e.code === 'unavailable')
    answer(404, 'no')
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}), (e) => e.code === 'action_failed' && e.slack === 'http_404')
    answer(200, '{"ok":true,"team_id":"T1"}')
    assert.equal((await sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {})).team_id, 'T1')
    // A cancel stops it at once.
    globalThis.fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 20)
    await assert.rejects(sessionCall('https://acme.slack.com/api/', SESSION, 'auth.test', {}, abort.signal), (e) => e.code === 'unavailable')
  } finally {
    globalThis.fetch = real
  }
})

test('old login profiles are deleted at start; recent ones and other folders stay', async () => {
  const root = tmpRoot()
  try {
    for (const n of ['slack-orca-login-old1', 'slack-orca-login-new1', 'other-folder']) fs.mkdirSync(path.join(root, n))
    const old = (Date.now() - 60 * 60_000) / 1000
    fs.utimesSync(path.join(root, 'slack-orca-login-old1'), old, old)
    fs.utimesSync(path.join(root, 'other-folder'), old, old)
    assert.equal(await clearOldProfiles(root), 1)
    assert.deepEqual(leftovers(root).sort(), ['other-folder', 'slack-orca-login-new1'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
