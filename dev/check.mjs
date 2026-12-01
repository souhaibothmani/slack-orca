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
const get = (name) => page.evaluate((n) => window[n] || [], name)
const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
const compose = '[aria-label="Messaggio"]'
const back = () => page.click('.head .back')

// Connect: a bad token shows the error and keeps the field, a good one opens the workspace.
await page.goto(url + '#connect')
await page.evaluate(() => localStorage.clear())
await page.goto(url + '#connect')
await page.click('button.linkish')
await page.waitForSelector('[aria-label="Manifest"]')
const shownManifest = JSON.parse(await page.inputValue('[aria-label="Manifest"]'))
if (shownManifest.oauth_config.scopes.user.length !== 18) fail('manifest box: ' + JSON.stringify(shownManifest).slice(0, 80))
await page.click('.manifest-actions .btn')
await page.waitForTimeout(150)
if (!(await page.isVisible('text=Copiato')) && !(await page.isVisible('text=Copia non permessa qui'))) fail('copy gave no feedback')
await snap('0-connect')
await page.fill('[aria-label="User OAuth Token"]', 'nope')
await page.click('text=Collega >> nth=-1')
await page.waitForTimeout(200)
if (!(await page.isVisible('text=A user token starts with xoxp-.'))) fail('bad token error not shown')
if ((await page.inputValue('[aria-label="User OAuth Token"]')) !== 'nope') fail('token field emptied after a failed connect')
await page.fill('[aria-label="User OAuth Token"]', 'xoxp-123')
await page.keyboard.press('Enter')
await page.waitForSelector('text=Canali')

// Home: Nuovi and Thread on top, then Canali and Messaggi diretti; the other workspace has news.
await page.goto(url)
await page.waitForSelector('text=Nuovi')
await snap('1-home')
const news = await page.locator('.activity .activity-title').allTextContents()
if (news.length !== 4 || !news[0].startsWith('#web-dev') || !news[3].startsWith('Thread in #web-dev')) fail('activity rows: ' + JSON.stringify(news))
if (!(await page.isVisible('.ws-btn .dot'))) fail('no dot for news in the other workspace')
if (await page.isVisible('text=Old Person')) fail('DM with a deleted person is listed')
if (!(await page.isVisible('.row.unread >> text=general'))) fail('unread channel not bold')

// "Segna come letti" clears Thread at once.
await page.click('.section:has-text("Thread") .read-all')
await page.waitForTimeout(200)
if (!(await get('__readAll')).includes('threads') || (await page.isVisible('.section.with-action >> text=Thread'))) fail('Segna come letti did not clear Thread')

// Favourites: the star moves a channel to Preferiti, on top, and it stays after a reload.
await page.hover('.row >> text=leadership')
await page.click('[aria-label="Aggiungi ai preferiti leadership"]')
await page.waitForSelector('.section.fold >> text=Preferiti')
const favRows = await page.locator('.section.fold:has-text("Preferiti") + .row-wrap .name').allTextContents()
if (favRows[0] !== 'leadership') fail('Preferiti: ' + JSON.stringify(favRows))
await page.reload()
await page.waitForSelector('.section.fold >> text=Preferiti')
await snap('1b-favorites')
if ((await page.locator('.row >> text=leadership').count()) !== 1) fail('a favourite is listed twice')
if (!(await page.isVisible('text=143 messaggi recenti'))) fail('footer does not show the scanned count')
// The star works from the keyboard and does not open the chat.
await page.focus('[aria-label="Aggiungi ai preferiti Sofia"]')
await page.keyboard.press('Enter')
await page.waitForTimeout(150)
if (!(await page.isVisible('.section.fold >> text=Canali'))) fail('Enter on the star left the home screen')
if (!(await page.isVisible('[aria-label="Togli dai preferiti Sofia"]'))) fail('Enter on the star did not make Sofia a favourite')
if ((await focused()) !== 'Togli dai preferiti Sofia') fail('the star lost focus after Enter: ' + (await focused()))
await page.click('[aria-label="Togli dai preferiti Sofia"]')

// Sections fold like Slack's.
await page.click('.section.fold >> text=Canali')
if (await page.isVisible('.row >> text=general')) fail('folded Canali still shows its rows')
await page.click('.section.fold >> text=Canali')
if (!(await page.isVisible('.row >> text=general'))) fail('Canali did not open again')

// Search: conversations, and people without a DM ("write to someone").
await page.fill('[aria-label="Cerca"]', 'rob')
await page.waitForTimeout(100)
const rows = await page.locator('.row .name').allTextContents()
if (rows.join('|') !== 'Robin Vale|Robin Vale, Sofia') fail('filter rows: ' + rows.join('|'))
await page.click('[aria-label="Nuovo messaggio"]')
if ((await focused()) !== 'Cerca') fail('Nuovo messaggio does not focus the search')
await page.fill('[aria-label="Cerca"]', 'pat')
await page.waitForSelector('text=Persone')
await snap('2-search-people')
await page.click('.row >> text=Pat Smith')
await page.waitForSelector('.head .title >> text=Pat Smith')
await back()

// Workspace menu: badges, switch and back.
await page.click('[aria-label="Cambia workspace"]')
await snap('3-menu')
await page.click('.menu >> text=Side Project')
await page.waitForSelector('text=side-sales')
await page.click('[aria-label="Cambia workspace"]')
await page.click('.menu >> text=Acme Studio')
await page.waitForSelector('text=web-dev')

// Open from Nuovi: the conversation opens at the bottom and is marked read.
await page.click('.activity >> text=#web-dev')
await page.waitForSelector('text=Thanks!')
await page.waitForSelector('.thumb img')
await page.waitForSelector('img.avatar')
await snap('4-conversation')

// The image opens over the whole panel; Esc closes it.
await page.click('.thumb')
await page.waitForSelector('.lightbox .lightbox-img')
await snap('4b-lightbox')
await page.keyboard.press('Escape')
if (await page.isVisible('.lightbox')) fail('Esc did not close the image')

// Members: the button in the header lists them, the search filters, a click opens the DM.
await page.click('[aria-label="Membri"]')
await page.waitForSelector('.member >> text=Robin Vale')
await snap('4c-members')
const names = await page.locator('.member .member-name').allTextContents()
if (names[0] !== 'Sam (tu)' || names.length !== 4) fail('members: ' + JSON.stringify(names))
await page.fill('[aria-label="Cerca fra i membri"]', 'pat')
if ((await page.locator('.member').count()) !== 1) fail('member search did not filter')
await page.click('.member >> text=Pat Smith')
await page.waitForSelector('.head .title >> text=Pat Smith')
await back()
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')
const gap = await page.locator('[data-k="body"]').evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)
if (gap > 5) fail('conversation did not open at the bottom: ' + gap)
if (!(await get('__read')).includes('C2')) fail('conversation not marked read')

// Reactions: click yours to take it back; the picker adds a new one.
await page.click('.reaction.mine')
await page.locator('.msg', { hasText: 'Thanks!' }).hover()
await page.locator('.msg', { hasText: 'Thanks!' }).locator('.actions [aria-label="Aggiungi reazione"]').click()
await page.fill('[aria-label="Cerca emoji"]', 'tada')
await snap('5-emoji')
await page.click('.emoji-grid .emoji >> nth=0')
await page.waitForTimeout(200)
const reacts = (await get('__reactions')).map((r) => `${r.name}:${r.on}`)
if (reacts.join('|') !== '+1:false|tada:true') fail('reactions sent: ' + reacts.join('|'))
// Enter in the emoji search takes the first match of what is typed now, on this message.
await page.locator('.msg', { hasText: 'Thanks!' }).hover()
await page.locator('.msg', { hasText: 'Thanks!' }).locator('.actions [aria-label="Aggiungi reazione"]').click()
await page.fill('[aria-label="Cerca emoji"]', 'fire')
await page.keyboard.press('Enter')
await page.waitForTimeout(200)
const lastReact = (await get('__reactions')).at(-1)
if (lastReact?.name !== 'fire' || !lastReact.on) fail('Enter in emoji search: ' + JSON.stringify(lastReact))
if (!(await get('__focus')).includes('C2')) fail('open chat not told to the worker')

// Profile card: the author opens it, "Messaggio" opens the DM.
await page.click('.msg button.author >> text=Robin Vale >> nth=0')
await page.waitForSelector('.profile')
await snap('6-profile')
await page.click('.profile >> text=Messaggio')
await page.waitForSelector('.head .title >> text=Robin Vale')
await back()
const readsBefore = (await get('__read')).filter((c) => c === 'C2').length
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')
await page.waitForTimeout(200)
if ((await get('__read')).filter((c) => c === 'C2').length <= readsBefore) fail('reopening a chat did not read it again')

// Composer: @ picker with keys, # channels, @here; the encoded text is what goes to Slack.
await page.click(compose)
await page.keyboard.type('hi @rob')
await page.waitForSelector('.picker')
await snap('7-picker')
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
const first = (await get('__sent'))[0]
if (first?.text !== 'hi <@U2> and <#C1> <!here> \nline two') fail('sent text: ' + JSON.stringify(first?.text))
if ((await page.inputValue(compose)) !== '') fail('composer not cleared after send')
if ((await focused()) !== 'Messaggio') fail('composer lost focus after send')
if (!(await page.isVisible('.msg >> text=line two'))) fail('sent message not shown')

// Attach a file: a chip, then one upload with the comment.
await page.setInputFiles('.composer input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello file') })
await page.waitForSelector('.chip >> text=notes.txt')
await page.click(compose)
await page.keyboard.type('the notes')
await snap('8-attachment')
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
const up = (await get('__uploads'))[0]
if (!up || up.text !== 'the notes' || up.files.length !== 1 || up.files[0].name !== 'notes.txt' || up.files[0].size !== 10) fail('upload: ' + JSON.stringify(up))
if (await page.isVisible('.chip')) fail('attachment chip still there after send')

// Typing survives a poll (every 6 s) with focus and caret.
await page.click(compose)
await page.keyboard.type('half typ')
await page.waitForTimeout(6800)
await page.keyboard.type('ed')
if ((await page.inputValue(compose)) !== 'half typed') fail('typing lost across a poll: ' + (await page.inputValue(compose)))
await page.fill(compose, '')

// Links open outside, through Orca.
await page.click('text=the log viewer')
const opened = await get('__opened')
if (!opened.includes('https://logs.example.com/x')) fail('link not opened: ' + opened)

// Edit your own message: mentions come back as names, Enter saves.
const mine = page.locator('.msg', { hasText: 'On it.' })
await mine.hover()
await mine.locator('[aria-label="Modifica"]').click()
await page.waitForSelector('[aria-label="Modifica messaggio"]')
await page.keyboard.type(' Fixed now.')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if (!(await page.isVisible('text=Fixed now.'))) fail('edit not shown')

// Delete asks first.
const last = page.locator('.msg', { hasText: 'line two' })
await last.hover()
await last.locator('[aria-label="Elimina"]').click()
await snap('9-delete')
await page.click('.confirm button.danger')
await page.waitForTimeout(300)
if (await page.isVisible('.msg >> text=line two')) fail('deleted message still shown')

// Thread: replies, reply with "Invia anche in", back keeps the conversation.
await page.click('text=2 risposte')
await page.waitForSelector('text=Ok, moved.')
await page.click(compose)
await page.keyboard.type('Thanks @sof')
await page.keyboard.press('Enter')
await page.click('.also input')
await page.click(compose)
await page.keyboard.press('End')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const reply = (await get('__sent')).at(-1)
if (reply?.text !== 'Thanks <@U3> ' || !reply.threadTs || reply.broadcast !== true) fail('thread reply: ' + JSON.stringify(reply))
if (await page.isChecked('.also input')) fail('"Invia anche in" still on after the reply')
await snap('10-thread')
await back()
await page.waitForSelector('text=Thanks!')

// Back home: what was read is no longer new.
await back()
await page.waitForSelector('text=Canali')

const left = await page.locator('.activity .activity-title').allTextContents()
if (left.some((t) => t.startsWith('#web-dev'))) fail('read conversation still under Nuovi: ' + JSON.stringify(left))
await snap('11-home-after')

console.log('sent:', JSON.stringify(await get('__sent')))
console.log('errors', JSON.stringify(errors))
if (errors.length) process.exitCode = 1
await browser.close()
