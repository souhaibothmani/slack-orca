// Real forwarding. Slack's public Web API has no forward; Slack's own apps call chat.shareMessage,
// an internal method that only takes a browser session: an xoxc- token with the `d` cookie (an
// xoxp- token is refused). This file builds that request, reads such a session out of a browser
// the person logs in with (the DevTools protocol over a plain WebSocket, no dependency), and checks it.
//
// Sources (read, not guessed):
// - The request: github.com/c3-oss/slack-mcp-server pkg/provider/edge/chat.go (ShareMessage) and its
//   chat_test.go: POST https://<workspace>.slack.com/api/chat.shareMessage, form-encoded, fields
//   token, channel (source), timestamp (source ts), share_channel (destination), blocks (optional
//   rich_text JSON, the comment); the answer is { ok, channel, ts, message } and ts may only be in
//   message.ts. The workspace URL comes from auth.test (edge.go NewWithInfo: info.URL + "api/").
// - The cookies: github.com/rusq/slackdump auth/value.go (NewValueAuth, makeCookie): `d` (query-escaped
//   when not URL-safe) and `d-s` (now - 10 s, as a Unix time).
// - The token in the browser: slackdump doc/login-manual.md and korotovsky/slack-mcp-server
//   docs/01-authentication-setup.md: JSON.parse(localStorage.localConfig_v2).teams[<team id>].token.
// - Keeping the login in the browser: github.com/rusq/slackauth browser.go (keepInBrowserPrefs, a
//   Preferences policy that blocks slack: links) and login_auto.go (the "open in browser" link,
//   [data-qa="ssb_redirect_open_in_browser"]).

export type Session = {
  /** xoxc-… */
  token: string
  /** The `d` cookie's value as the browser keeps it (xoxd-…, URL-encoded). */
  cookie: string
  /** The browser's user agent, sent with the session; '' when unknown (a pasted session). */
  ua: string
}

type Coded = Error & { code?: string; slack?: string }
const coded = (code: string, message: string, slack?: string): Coded => {
  const error: Coded = new Error(message)
  error.code = code
  if (slack) error.slack = slack
  return error
}

/** The only methods the session is ever used for. */
export const SESSION_METHODS = ['auth.test', 'chat.shareMessage']

/**
 * The workspace's own API address (https://<name>.slack.com/api/), from the URL auth.test gave;
 * null for anything that is not a slack.com workspace over https. The session goes nowhere else.
 */
export function sessionApi(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  if (!/^([a-z0-9-]+\.)+slack\.com$/.test(host) || host === 'api.slack.com' || host === 'files.slack.com' || host === 'app.slack.com') return null
  return `https://${host}/api/`
}

const URL_SAFE = /^[-._~%a-zA-Z0-9]+$/

/** The Cookie header: `d` (escaped when not URL-safe, as slackdump does) and `d-s`. */
export function cookieHeader(cookie: string, now = Date.now()): string {
  const value = URL_SAFE.test(cookie) ? cookie : encodeURIComponent(cookie)
  return `d=${value}; d-s=${Math.floor(now / 1000) - 10}`
}

/** One session call, built but not sent: the tests read it, sessionCall sends it. */
export function sessionRequest(api: string, session: Session, method: string, params: Record<string, string>, now = Date.now()): { url: string; init: RequestInit } {
  if (!SESSION_METHODS.includes(method)) throw coded('not_permitted', `The session is not used for ${method}.`)
  if (sessionApi(api) !== api) throw coded('not_permitted', 'Not a Slack workspace address.')
  const body = new URLSearchParams({ token: session.token })
  for (const [k, v] of Object.entries(params)) body.set(k, v)
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader(session.cookie, now) }
  if (session.ua) headers['User-Agent'] = session.ua
  // 'manual': a session Slack no longer takes may answer with a redirect to its sign-in page.
  return { url: api + method, init: { method: 'POST', headers, body: body.toString(), redirect: 'manual' } }
}

/** Slack refused the session itself (a new login is needed), not the one message. */
export const SESSION_GONE = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'unknown_method', 'not_allowed_token_type', 'session_gone'])

/**
 * Sends one session call. Throws `unavailable` when Slack could not be reached (the message may
 * or may not be sent: no fallback then), else `action_failed` with `slack` set to Slack's error
 * ('session_gone' for a redirect: Slack sends the session to its sign-in page).
 */
export async function sessionCall(api: string, session: Session, method: string, params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, any>> {
  const { url, init } = sessionRequest(api, session, method, params)
  let response: Response
  try {
    // A caller's signal (a cancelled login) and the time limit both stop it.
    const limit = AbortSignal.timeout(20_000)
    response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, limit]) : limit })
  } catch (error) {
    throw coded('unavailable', `Cannot reach Slack: ${(error as Error).message}`)
  }
  if (response.status >= 300 && response.status < 400) throw coded('action_failed', `Slack answered ${method} with a redirect.`, 'session_gone')
  if (response.status === 429) throw coded('rate_limited', `Slack asks to slow down (${method}).`, 'ratelimited')
  // A server error, or an answer cut short: Slack may have done it, so this is not a refusal.
  if (response.status >= 500) throw coded('unavailable', `Slack answered ${response.status} to ${method}`)
  let json: Record<string, any>
  try {
    json = (await response.json()) as Record<string, any>
  } catch {
    if (response.status >= 400) throw coded('action_failed', `Slack answered ${response.status} to ${method} with no JSON.`, `http_${response.status}`)
    throw coded('unavailable', `Slack's answer to ${method} could not be read`)
  }
  if (json && json.ok === true) return json
  const error = String(json?.error ?? `http_${response.status}`)
  throw coded('action_failed', `Slack answered ${method}: ${error}`, error)
}

/** The rich_text element for one <…> token of Slack text; null keeps it as plain text. */
function tokenElement(inner: string): Record<string, string> | null {
  const [head, label] = [inner.split('|')[0], inner.includes('|') ? inner.slice(inner.indexOf('|') + 1) : '']
  if (/^@[UW][A-Z0-9]+$/.test(head)) return { type: 'user', user_id: head.slice(1) }
  if (/^#[CGD][A-Z0-9]+$/.test(head)) return { type: 'channel', channel_id: head.slice(1) }
  if (/^!subteam\^S[A-Z0-9]+$/.test(head)) return { type: 'usergroup', usergroup_id: head.slice(9) }
  if (/^!(here|channel|everyone)$/.test(head)) return { type: 'broadcast', range: head.slice(1) }
  if (/^(https?:\/\/|mailto:)[^\s]+$/.test(head)) return label ? { type: 'link', url: unescape(head), text: unescape(label) } : { type: 'link', url: unescape(head) }
  return null
}

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/**
 * The comment as Slack's rich_text blocks (what chat.shareMessage takes, see c3-oss
 * buildForwardCommentBlocks): Slack-encoded text in, mentions, channels and links as their own
 * elements, the rest as plain text. Null for no comment.
 */
export function commentBlocks(text: string): Record<string, unknown>[] | null {
  if (!text.trim()) return null
  const elements: Record<string, string>[] = []
  const plain = (s: string) => {
    if (!s) return
    const last = elements.at(-1)
    if (last?.type === 'text') last.text += unescape(s)
    else elements.push({ type: 'text', text: unescape(s) })
  }
  let at = 0
  for (const match of text.matchAll(/<([^<>\n]+)>/g)) {
    const element = tokenElement(match[1])
    if (!element) continue
    plain(text.slice(at, match.index))
    elements.push(element)
    at = (match.index ?? 0) + match[0].length
  }
  plain(text.slice(at))
  return [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] }]
}

/** The form of chat.shareMessage (c3-oss chatShareMessageForm), without the token. */
export function shareParams(channel: string, ts: string, to: string, comment: string): Record<string, string> {
  const blocks = commentBlocks(comment)
  return { channel, timestamp: ts, share_channel: to, ...(blocks ? { blocks: JSON.stringify(blocks) } : {}) }
}

/** The xoxc- token of one team in the web client's localStorage localConfig_v2; null if not there. */
export function tokenFromLocalConfig(raw: unknown, teamId: string): string | null {
  if (typeof raw !== 'string' || !raw) return null
  let config: any
  try {
    config = JSON.parse(raw)
  } catch {
    return null
  }
  const token = config?.teams?.[teamId]?.token
  return typeof token === 'string' && /^xoxc-[A-Za-z0-9-]+$/.test(token) ? token : null
}

/** The team ids localConfig_v2 holds (to tell "logged in elsewhere" from "not yet"). */
export function teamsInLocalConfig(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const teams = JSON.parse(raw)?.teams
    return teams && typeof teams === 'object' ? Object.keys(teams) : []
  } catch {
    return []
  }
}

/** The `d` cookie among the browser's cookies (DevTools Storage.getCookies). */
export function dCookie(cookies: unknown): string | null {
  if (!Array.isArray(cookies)) return null
  const found = cookies.find((c) => c && c.name === 'd' && typeof c.value === 'string' && /^\.?slack\.com$/.test(String(c.domain ?? '')))
  return found && /^xoxd-/.test(decodeURIComponentSafe(found.value)) ? found.value : null
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** auth.test of the session against the workspace connected with the xoxp- token. */
export function sameAccount(auth: Record<string, any>, want: { teamId: string; userId: string; name: string }): void {
  if (String(auth.team_id ?? '') !== want.teamId) throw coded('conflict', `This session is for another workspace, not ${want.name}. Log in to ${want.name}.`)
  if (String(auth.user_id ?? '') !== want.userId) throw coded('conflict', `This session is another account. Log in to ${want.name} as the person connected here.`)
}

/** A pasted session (Other ways): the token and the cookie, cleaned and checked for shape only. */
export function pastedSession(token: unknown, cookie: unknown): Session {
  const t = String(token ?? '').trim()
  let c = String(cookie ?? '').trim().replace(/^d=/, '').replace(/;.*$/, '')
  if (!/^xoxc-[A-Za-z0-9-]+$/.test(t)) throw coded('invalid_params', 'The token starts with xoxc-.')
  if (!/^xoxd-/.test(decodeURIComponentSafe(c))) throw coded('invalid_params', 'The d cookie starts with xoxd-.')
  if (/[\s;]/.test(c)) throw coded('invalid_params', 'Paste only the value of the d cookie.')
  return { token: t, cookie: c, ua: '' }
}

// ---------- the browser ----------

export type Browser = { name: string; path: string }

/** Chromium browsers, in the order they are tried. */
export function browserCandidates(platform: string, home: string): Browser[] {
  if (platform === 'darwin') {
    const apps: [string, string][] = [
      ['Google Chrome', 'Google Chrome.app/Contents/MacOS/Google Chrome'],
      ['Brave', 'Brave Browser.app/Contents/MacOS/Brave Browser'],
      ['Microsoft Edge', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      ['Chromium', 'Chromium.app/Contents/MacOS/Chromium'],
      ['Arc', 'Arc.app/Contents/MacOS/Arc']
    ]
    return apps.flatMap(([name, rel]) => [{ name, path: `/Applications/${rel}` }, ...(home ? [{ name, path: `${home}/Applications/${rel}` }] : [])])
  }
  if (platform === 'linux') {
    const bins: [string, string][] = [
      ['Google Chrome', 'google-chrome'],
      ['Google Chrome', 'google-chrome-stable'],
      ['Brave', 'brave-browser'],
      ['Microsoft Edge', 'microsoft-edge'],
      ['Chromium', 'chromium'],
      ['Chromium', 'chromium-browser']
    ]
    return bins.map(([name, bin]) => ({ name, path: `/usr/bin/${bin}` }))
  }
  return []
}

export async function findBrowser(canRun?: (path: string) => Promise<boolean>): Promise<Browser | null> {
  const { homedir } = await import('node:os')
  const check =
    canRun ??
    (async (path: string) => {
      const fs = await import('node:fs')
      return fs.promises.access(path, fs.constants.X_OK).then(
        () => true,
        () => false
      )
    })
  for (const b of browserCandidates(process.platform, homedir())) if (await check(b.path)) return b
  return null
}

export type Child = { kill(signal?: string): void; exited: Promise<void>; gone(): boolean }
export type Launch = (file: string, args: string[]) => Promise<Child>

const launchBrowser: Launch = async (file, args) => {
  const { spawn } = await import('node:child_process')
  const child = spawn(file, args, { stdio: 'ignore' })
  let gone = false
  const exited = new Promise<void>((resolve) => {
    child.on('exit', () => ((gone = true), resolve()))
    child.on('error', () => ((gone = true), resolve()))
  })
  return {
    kill: (signal) => {
      try {
        child.kill(signal)
      } catch {
        // Already gone.
      }
    },
    exited,
    gone: () => gone
  }
}

/** The DevToolsActivePort file Chrome writes in its profile: the port and the browser's path. */
export function devtoolsAddress(text: string): string | null {
  const [port, path] = text.split(/\r?\n/)
  const n = Number(port)
  if (!Number.isInteger(n) || n < 1 || n > 65535 || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(path ?? '')) return null
  return `ws://127.0.0.1:${n}${path}`
}

/** A DevTools protocol connection: JSON over a WebSocket (Node's own, global since Node 22). */
export class Cdp {
  private next = 1
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private ws: WebSocket
  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (event: MessageEvent) => {
      let msg: any
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      const wait = typeof msg?.id === 'number' ? this.waiting.get(msg.id) : undefined
      if (!wait) return
      this.waiting.delete(msg.id)
      clearTimeout(wait.timer)
      if (msg.error) wait.reject(new Error(String(msg.error.message ?? 'DevTools error')))
      else wait.resolve(msg.result ?? {})
    })
    ws.addEventListener('close', () => this.failAll('The browser connection closed.'))
  }

  static open(url: string, timeoutMs = 10_000): Promise<Cdp> {
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WS) return Promise.reject(coded('unavailable', "Orca's plugin host has no WebSocket (Node 22 or later is needed)."))
    if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(url)) return Promise.reject(coded('not_permitted', 'The browser must listen on 127.0.0.1.'))
    return new Promise((resolve, reject) => {
      const ws = new WS(url)
      const timer = setTimeout(() => (ws.close(), reject(coded('unavailable', 'The browser did not answer.'))), timeoutMs)
      ws.addEventListener('open', () => (clearTimeout(timer), resolve(new Cdp(ws))))
      ws.addEventListener('error', () => (clearTimeout(timer), reject(coded('unavailable', 'Cannot reach the browser.'))))
    })
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 10_000): Promise<any> {
    if (this.ws.readyState !== 1) return Promise.reject(new Error('The browser connection closed.'))
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(id), reject(new Error(`${method} timed out`))), timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
    })
  }

  private failAll(message: string): void {
    for (const [id, wait] of this.waiting) {
      clearTimeout(wait.timer)
      wait.reject(new Error(message))
      this.waiting.delete(id)
    }
  }

  close(): void {
    this.failAll('closed')
    try {
      this.ws.close()
    } catch {
      // Already closed.
    }
  }
}

/** What a Slack tab answers on each look: the localConfig_v2 text, after a click on "open in browser". */
const LOOK = `(() => {
  const open = document.querySelector('[data-qa="ssb_redirect_open_in_browser"]')
  if (open) open.click()
  try { return localStorage.getItem('localConfig_v2') } catch { return null }
})()`

/** slackauth's keepInBrowserPrefs: slack: links are blocked, so the desktop app does not take the login. */
const KEEP_IN_BROWSER = JSON.stringify({ policy: { url_blocklist: ['slack:*'] } })

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })

export type LoginOptions = {
  browser: Browser
  /** The workspace's address, e.g. https://acme.slack.com/ */
  url: string
  teamId: string
  timeoutMs: number
  signal: AbortSignal
  /** auth.test of a found session: true it is good, false not yet; throws to stop (another account). */
  check: (session: Session) => Promise<boolean>
  launch?: Launch
  pollMs?: number
  /** Tests: where the temporary profile is made. */
  tmp?: string
}

/**
 * Opens the browser on a new, private, temporary profile at the workspace's sign-in page, waits
 * until the person has logged in (any way: email code, SSO), reads the xoxc- token of this team and
 * the `d` cookie over DevTools, checks them, then closes the browser and deletes the profile. Codes:
 * `timeout`, `cancelled` (cancel, or the window closed), `conflict` (another account), `unavailable`.
 */
export async function browserLogin(o: LoginOptions): Promise<Session> {
  const api = sessionApi(o.url)
  if (!api) throw coded('not_permitted', 'This workspace has no slack.com address.')
  const origin = api.slice(0, -'api/'.length)
  const { mkdtemp, chmod, mkdir, writeFile, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(o.tmp ?? tmpdir(), 'slack-orca-login-'))
  let child: Child | null = null
  let cdp: Cdp | null = null
  try {
    await chmod(dir, 0o700)
    await mkdir(join(dir, 'Default'), { recursive: true, mode: 0o700 })
    await writeFile(join(dir, 'Default', 'Preferences'), KEEP_IN_BROWSER, { mode: 0o600 })
    child = await (o.launch ?? launchBrowser)(o.browser.path, [
      `--user-data-dir=${dir}`,
      // 0: the browser picks a free port and writes it to DevToolsActivePort (no race for a port).
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-default-apps',
      '--disable-sync',
      '--new-window',
      origin
    ])
    const deadline = Date.now() + o.timeoutMs
    /** The browser holds other workspaces but not this one: said when the time is up. */
    let elsewhere = false
    const stop = (): void => {
      if (o.signal.aborted) throw coded('cancelled', 'The login was cancelled.')
      if (child?.gone()) throw coded('cancelled', 'The browser window was closed before the login finished.')
      if (Date.now() > deadline) throw coded('timeout', elsewhere ? 'The browser is logged in to another workspace, not this one.' : 'No login within the time allowed.')
    }
    // The browser writes its DevTools address once it listens.
    let address: string | null = null
    const portDeadline = Date.now() + 30_000
    while (!address) {
      stop()
      if (Date.now() > portDeadline) throw coded('unavailable', `${o.browser.name} did not open its DevTools port.`)
      address = devtoolsAddress(await readFile(join(dir, 'DevToolsActivePort'), 'utf8').catch(() => ''))
      if (!address) await sleep(250, o.signal)
    }
    cdp = await Cdp.open(address)
    // A cancel ends every DevTools wait at once (the cleanup then closes the browser).
    const opened = cdp
    o.signal.addEventListener('abort', () => opened.close(), { once: true })
    const version = await cdp.send('Browser.getVersion').catch(() => ({}))
    const ua = typeof version?.userAgent === 'string' ? version.userAgent : ''
    const attached = new Map<string, string>()
    for (;;) {
      stop()
      const { targetInfos = [] } = await cdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }))
      for (const t of targetInfos as { targetId: string; type: string; url: string }[]) {
        stop()
        if (t.type !== 'page' || !/^https:\/\/([a-z0-9-]+\.)*slack\.com\//.test(t.url)) continue
        let sessionId = attached.get(t.targetId)
        if (!sessionId) {
          sessionId = String((await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => ({}))).sessionId ?? '')
          if (!sessionId) continue
          attached.set(t.targetId, sessionId)
        }
        const looked = await cdp.send('Runtime.evaluate', { expression: LOOK, returnByValue: true }, sessionId).catch(() => null)
        if (!looked) {
          attached.delete(t.targetId)
          continue
        }
        const token = tokenFromLocalConfig(looked.result?.value, o.teamId)
        if (!token) {
          if (teamsInLocalConfig(looked.result?.value).length) elsewhere = true
          continue
        }
        const { cookies } = await cdp.send('Storage.getCookies').catch(() => ({ cookies: [] }))
        const cookie = dCookie(cookies)
        if (!cookie) continue
        const session = { token, cookie, ua }
        if (await o.check(session)) return session
      }
      await sleep(o.pollMs ?? 1500, o.signal)
    }
  } finally {
    if (cdp) {
      await cdp.send('Browser.close', {}, undefined, 2000).catch(() => undefined)
      cdp.close()
    }
    if (child && !child.gone()) {
      const wait = (ms: number) => Promise.race([child!.exited, new Promise((r) => setTimeout(r, ms))])
      await wait(1000)
      if (!child.gone()) child.kill('SIGTERM')
      await wait(2000)
      if (!child.gone()) child.kill('SIGKILL')
      await wait(1000)
    }
    // The browser may still be writing as it quits: try again shortly.
    for (let i = 0; i < 3; i++) {
      try {
        await rm(dir, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 300))
      }
    }
  }
}

/**
 * Login profiles an earlier worker could not delete (Orca stopped it mid-cleanup): gone at the next
 * start. Only folders older than the longest login, so a login under way is never touched.
 */
export async function clearOldProfiles(tmp?: string, now = Date.now(), olderThanMs = 10 * 60_000): Promise<number> {
  const { readdir, stat, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = tmp ?? tmpdir()
  let cleared = 0
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!/^slack-orca-login-[A-Za-z0-9]+$/.test(name)) continue
    const dir = join(root, name)
    const info = await stat(dir).catch(() => null)
    if (!info || now - info.mtimeMs < olderThanMs) continue
    await rm(dir, { recursive: true, force: true }).then(() => cleared++, () => undefined)
  }
  return cleared
}
