// Drives the real panel (panel/app.js) against dev/mock.js in headless Chromium: screenshots of
// every screen plus the checks a unit test cannot see (picker keys, focus across polls, sends).
//
//   python3 -m http.server 8766 --bind 127.0.0.1 --directory .   (from the repo root)
//   CHROME=/path/to/chrome-headless-shell node dev/check.mjs out/
// Needs playwright-core installed next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const out = process.argv[2] || '.'
const url = 'http://127.0.0.1:8766/dev/harness.html'
const browser = await chromium.launch({ executablePath: process.env.CHROME })
const page = await browser.newPage({ viewport: { width: 380, height: 760 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
const fail = (m) => {
  console.log('FAIL', m)
  process.exitCode = 1
}
const snap = async (n) => {
  await page.waitForTimeout(150)
  await page.screenshot({ path: `${out}/${n}.png` })
}
const sent = () => page.evaluate(() => window.__sent || [])
const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
const compose = '[aria-label="Message"]'

// Connect: a bad token shows the error, a good one opens the workspace.
await page.goto(url + '#connect')
await page.evaluate(() => localStorage.clear())
await page.goto(url + '#connect')
await snap('0-connect')
await page.fill('[aria-label="User OAuth Token"]', 'nope')
await page.click('text=Connect >> nth=-1')
await page.waitForTimeout(200)
if (!(await page.isVisible('text=A user token starts with xoxp-.'))) fail('bad token error not shown')
if ((await page.inputValue('[aria-label="User OAuth Token"]')) !== 'nope') fail('token field emptied after a failed connect')
await page.fill('[aria-label="User OAuth Token"]', 'xoxp-123')
await page.keyboard.press('Enter')
await page.waitForSelector('text=Channels')

// Home: sections, filter, workspace menu and switch.
await page.goto(url)
await page.waitForSelector('text=Direct messages')
await snap('1-home')
if (await page.isVisible('text=Old Person')) fail('DM with a deleted person is listed')
await page.fill('[aria-label="Filter"]', 'rob')
await page.waitForTimeout(100)
const rows = await page.locator('.row .name').allTextContents()
if (rows.join('|') !== 'Robin Vale|Robin Vale, Sofia') fail('filter rows: ' + rows.join('|'))
await page.fill('[aria-label="Filter"]', '')
await page.click('[aria-label="Switch workspace"]')
await snap('2-menu')
await page.click('.menu >> text=Side Project')
await page.waitForSelector('text=side-sales')
await page.click('[aria-label="Switch workspace"]')
await page.click('.menu >> text=Acme Studio')
await page.waitForSelector('text=web-dev')

// Conversation: opens at the bottom.
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')
await snap('3-conversation')
const gap = await page.locator('[data-k="body"]').evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)
if (gap > 5) fail('conversation did not open at the bottom: ' + gap)

// Composer: @ picker with keys, # channels, @here; the encoded text is what goes to Slack.
await page.click(compose)
await page.keyboard.type('hi @rob')
await page.waitForSelector('.picker')
await snap('4-picker')
await page.keyboard.press('Enter')
await page.keyboard.type('and #gen')
await page.keyboard.press('Tab')
await page.keyboard.type('@he')
await page.keyboard.press('Enter')
const typed = await page.inputValue(compose)
if (typed !== 'hi @Robin Vale and #general @here ') fail('composer text: ' + JSON.stringify(typed))
await page.keyboard.press('Shift+Enter')
await page.keyboard.type('line two')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const first = (await sent())[0]
if (first?.text !== 'hi <@U2> and <#C1> <!here> \nline two') fail('sent text: ' + JSON.stringify(first?.text))
if ((await page.inputValue(compose)) !== '') fail('composer not cleared after send')
if ((await focused()) !== 'Message') fail('composer lost focus after send')
if (!(await page.isVisible('.msg >> text=line two'))) fail('sent message not shown')

// Typing survives a poll (every 6 s) with focus and caret.
await page.keyboard.type('half typ')
await page.waitForTimeout(6800)
await page.keyboard.type('ed')
if ((await page.inputValue(compose)) !== 'half typed') fail('typing lost across a poll: ' + (await page.inputValue(compose)))
await page.fill(compose, '')

// Links open outside, through Orca.
await page.click('text=the log viewer')
const opened = await page.evaluate(() => window.__opened || [])
if (!opened.includes('https://logs.example.com/x')) fail('link not opened: ' + opened)

// Edit your own message: mentions come back as names, Enter saves.
const mine = page.locator('.msg', { hasText: 'On it.' })
await mine.hover()
await mine.locator('[aria-label="Edit"]').click()
await page.waitForSelector('[aria-label="Edit message"]')
await snap('5-edit')
await page.keyboard.type(' Fixed now.')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if (!(await page.isVisible('text=Fixed now.'))) fail('edit not shown')

// Delete asks first.
const last = page.locator('.msg', { hasText: 'line two' })
await last.hover()
await last.locator('[aria-label="Delete"]').click()
await snap('6-delete')
await page.click('.confirm button.danger')
await page.waitForTimeout(300)
if (await page.isVisible('.msg >> text=line two')) fail('deleted message still shown')

// Thread: replies, reply with "also send", back keeps the conversation.
await page.click('text=2 replies')
await page.waitForSelector('text=Ok, moved.')
await snap('7-thread')
await page.click(compose)
await page.keyboard.type('Thanks @sof')
await page.keyboard.press('Enter')
await page.click('.also input')
await page.click(compose)
await page.keyboard.press('End')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const reply = (await sent()).at(-1)
if (reply?.text !== 'Thanks <@U3> ' || !reply.threadTs || reply.broadcast !== true) fail('thread reply: ' + JSON.stringify(reply))
if (await page.isChecked('.also input')) fail('"Also send to" still on after the reply')
await snap('8-thread-replied')
await page.click('.head .back')
await page.waitForSelector('text=Thanks!')

console.log('sent:', JSON.stringify(await sent()))
console.log('errors', JSON.stringify(errors))
if (errors.length) process.exitCode = 1
await browser.close()
