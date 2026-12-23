// Drives the real panel (panel/app.js) against dev/mock.js in headless Chromium: screenshots of
// every screen plus the checks a unit test cannot see (picker keys, focus across polls, sends).
//
//   python3 -m http.server 8766 --bind 127.0.0.1 --directory .   (from the repo root)
//   CHROME=/path/to/chrome-headless-shell node dev/check.mjs out/   (PORT=8767 for another port)
// Needs playwright-core installed next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const out = process.argv[2] || '.'
const url = `http://127.0.0.1:${process.env.PORT || 8766}/dev/harness.html`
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
const compose = '[aria-label="Message"]'
const back = () => page.click('.head .back')
// The message box is a rich editor: its visible text (no marks), and its HTML.
const composeText = () => page.locator(compose).evaluate((el) => el.innerText.replace(/\u00a0/g, ' ').replace(/\n$/, ''))
const composeHtml = () => page.locator(compose).innerHTML()

// Connect: a bad token shows the error and keeps the field, a good one opens the workspace.
await page.goto(url + '#connect')
await page.evaluate(() => (localStorage.clear(), sessionStorage.clear()))
await page.goto(url + '#connect')
await page.click('button.linkish')
await page.waitForSelector('[aria-label="Manifest"]')
const shownManifest = JSON.parse(await page.inputValue('[aria-label="Manifest"]'))
if (shownManifest.oauth_config.scopes.user.length !== 20) fail('manifest box: ' + JSON.stringify(shownManifest).slice(0, 80))
await page.click('.manifest-actions .btn')
await page.waitForTimeout(150)
if (!(await page.isVisible('text=Copied')) && !(await page.isVisible('text=Copying is blocked here'))) fail('copy gave no feedback')
await snap('0-connect')
await page.fill('[aria-label="User OAuth Token"]', 'nope')
await page.click('text=Connect >> nth=-1')
await page.waitForTimeout(200)
if (!(await page.isVisible('text=A user token starts with xoxp-.'))) fail('bad token error not shown')
if ((await page.inputValue('[aria-label="User OAuth Token"]')) !== 'nope') fail('token field emptied after a failed connect')
await page.fill('[aria-label="User OAuth Token"]', 'xoxp-123')
await page.keyboard.press('Enter')
await page.waitForSelector('text=Channels')

// Home: New and Thread on top, then Channels and Direct messages; the other workspace has news.
await page.goto(url)
await page.waitForSelector('text=New')
await snap('1-home')
// A thread you are in has new replies: the Threads button carries a red dot.
if (!(await page.isVisible('[aria-label^="Threads ("] .btn-dot'))) fail('no dot on Threads with new replies')
const news = await page.locator('.activity .activity-title').allTextContents()
if (news.length !== 4 || !news[0].startsWith('#web-dev') || !news[3].startsWith('Thread in #web-dev')) fail('activity rows: ' + JSON.stringify(news))
if (!(await page.isVisible('.ws-btn .dot'))) fail('no dot for news in the other workspace')
if (await page.isVisible('text=Old Person')) fail('DM with a deleted person is listed')
if (!(await page.isVisible('.row.unread >> text=general'))) fail('unread channel not bold')
const order = await page.locator('.section.fold:has-text("Channels") ~ .row-wrap .name').allTextContents()
if (order.slice(0, 2).join('|') !== 'web-dev|general') fail('channels not most recent first: ' + order.join('|'))

// New and Thread fold away like Channels: folded, the head keeps the count; open again shows the rows.
await page.click('.fold-inline:has-text("Thread")')
if (await page.isVisible('.activity >> text=Thread in #web-dev')) fail('folded Thread still shows its rows')
if (!(await page.isVisible('.fold-inline.folded:has-text("Thread") .section-count'))) fail('folded Thread has no count')
await page.click('.fold-inline:has-text("New")')
if (await page.isVisible('.activity >> text=Pat Smith: Thanks!')) fail('folded New still shows its rows')
await snap('1c-folded-new')
await page.click('.fold-inline:has-text("New")')
await page.click('.fold-inline:has-text("Thread")')
await page.waitForSelector('.activity >> text=Pat Smith: Thanks!')

// A thread opened from the home: Back comes to the home again.
await page.click('.activity >> text=Thread in #web-dev')
await page.waitForSelector('.head >> text=Thread')
await back()
await page.waitForSelector('.fold-inline:has-text("New")')
if (await page.isVisible('[aria-label="Message"]')) fail('Back from a home thread opened its channel')
const newsAfter = await page.locator('.activity .activity-title').allTextContents()
if (!newsAfter.some((t) => t.startsWith('#web-dev'))) fail('opening a thread marked its channel read: ' + JSON.stringify(newsAfter))
// Opening it read it here; the mock still lists it, so a reload brings it back for the next check.
await page.reload()
await page.waitForSelector('.activity >> text=Thread in #web-dev')

// "Mark as read" clears Thread at once.
await page.click('.section:has-text("Thread") .read-all')
await page.waitForTimeout(200)
if (!(await get('__readAll')).includes('threads') || (await page.isVisible('.section.with-action >> text=Thread'))) fail('Mark as read did not clear Thread')

// Favourites: the star moves a channel to Favourites, on top, and it stays after a reload.
await page.hover('.row >> text=leadership')
await page.click('[aria-label="Add to favourites leadership"]')
await page.waitForSelector('.section.fold >> text=Favourites')
const favRows = await page.locator('.section.fold:has-text("Favourites") + .row-wrap .name').allTextContents()
if (favRows[0] !== 'leadership') fail('Favourites: ' + JSON.stringify(favRows))
await page.reload()
await page.waitForSelector('.section.fold >> text=Favourites')
await snap('1b-favorites')
if ((await page.locator('.row >> text=leadership').count()) !== 1) fail('a favourite is listed twice')
if (!(await page.isVisible('text=143 recent messages'))) fail('footer does not show the scanned count')
// The star works from the keyboard and does not open the chat.
await page.focus('[aria-label="Add to favourites Sofia"]')
await page.keyboard.press('Enter')
await page.waitForTimeout(150)
if (!(await page.isVisible('.section.fold >> text=Channels'))) fail('Enter on the star left the home screen')
if (!(await page.isVisible('[aria-label="Remove from favourites Sofia"]'))) fail('Enter on the star did not make Sofia a favourite')
if ((await focused()) !== 'Remove from favourites Sofia') fail('the star lost focus after Enter: ' + (await focused()))
await page.click('[aria-label="Remove from favourites Sofia"]')

// Sections fold like Slack's.
await page.click('.section.fold >> text=Channels')
if (await page.isVisible('.row >> text=general')) fail('folded Channels still shows its rows')
await page.click('.section.fold >> text=Channels')
if (!(await page.isVisible('.row >> text=general'))) fail('Channels did not open again')

// To read: marked from inside a chat, it goes back to the list, on top, unread again (also in
// Slack), and leaves Favourites; it stays after a reload, and opening it takes it out.
await page.click('.row >> text=leadership')
await page.waitForSelector('.head .title >> text=leadership')
await page.waitForTimeout(300)
const markReads = (await get('__read')).filter((c) => c === 'G1').length
await page.click('[aria-label="Mark to read"]')
await page.waitForSelector('.section.fold >> text=To read')
await page.waitForTimeout(400)
const toReadRows = await page.locator('.section.fold:has-text("To read") + .row-wrap .name').allTextContents()
if (toReadRows.join('|') !== 'leadership') fail('To read rows: ' + JSON.stringify(toReadRows))
if (!(await get('__unread')).includes('G1')) fail('Mark to read did not ask Slack for unread')
if ((await get('__read')).filter((c) => c === 'G1').length !== markReads) fail('Mark to read was read again at once')
if ((await page.locator('.row >> text=leadership').count()) !== 1) fail('a To read chat is listed twice')
if (!(await page.isVisible('.row-wrap.to-read .row.unread .badge'))) fail('a To read chat is not bold with its badge')
if (await page.isVisible('.banner.ok >> text=left as is in Slack')) fail('the "left as is" hint showed for a chat marked unread in Slack')
await snap('1d-to-read')
await page.reload()
await page.waitForSelector('.section.fold >> text=To read')
await page.click('.row-wrap.to-read .row >> text=leadership')
await page.waitForSelector('.head .title >> text=leadership')
await page.waitForTimeout(400)
await back()
await page.waitForSelector('.section.fold >> text=Favourites')
if (await page.isVisible('.section.fold >> text=To read')) fail('opening a To read chat did not take it out')
if ((await page.locator('.section.fold:has-text("Favourites") + .row-wrap .name').allTextContents())[0] !== 'leadership') fail('a favourite did not come back to Favourites')
// From the list: the bookmark on hover marks it without opening it; the one on a To read row takes it out.
await page.hover('.row >> text=general')
await page.click('[aria-label="Mark to read general"]')
await page.waitForSelector('.section.fold >> text=To read')
await page.waitForTimeout(200)
if (await page.isVisible('[aria-label="Message"]')) fail('Mark to read from the list opened the chat')
if (!(await get('__unread')).includes('C1')) fail('Mark to read from the list did not ask Slack for unread')
if (!(await page.isVisible('.banner.ok >> text=Kept in To read; left as is in Slack.'))) fail('no hint when Slack was left as is')
if (await page.isVisible('.banner.error')) fail('Slack left as is showed as an error')
await page.click('[aria-label="Remove from To read general"]')
await page.waitForTimeout(200)
if (await page.isVisible('.section.fold >> text=To read')) fail('the bookmark did not take the chat out of To read')
if (!(await page.isVisible('.section.fold:has-text("Channels") ~ .row-wrap .name >> text=general'))) fail('general did not go back to Channels')

// Search: conversations, and people without a DM ("write to someone").
await page.fill('[aria-label="Search"]', 'rob')
await page.waitForTimeout(100)
const rows = await page.locator('.row .name').allTextContents()
if (rows.join('|') !== 'Robin Vale|Robin Vale, Sofia') fail('filter rows: ' + rows.join('|'))
await page.click('[aria-label="New message"]')
if ((await focused()) !== 'Search') fail('New message does not focus the search')
await page.fill('[aria-label="Search"]', 'pat')
await page.waitForSelector('text=People')
await snap('2-search-people')
await page.click('.row >> text=Pat Smith')
await page.waitForSelector('.head .title >> text=Pat Smith')
await back()

// Workspace menu: badges, switch and back.
await page.click('[aria-label="Switch workspace"]')
await snap('3-menu')
if ((await page.locator('.menu img.ws-logo').count()) !== 1) fail('workspace logo not shown for the one that has it')
await page.click('.menu >> text=Side Project')
await page.waitForSelector('text=side-sales')
await page.click('[aria-label="Switch workspace"]')
await page.click('.menu >> text=Acme Studio')
await page.waitForSelector('text=web-dev')

// Open from New: the conversation opens at the bottom and is marked read.
await page.click('.activity >> text=#web-dev')
await page.waitForSelector('text=Thanks!')
await page.waitForSelector('.thumb img')
await page.waitForSelector('img.avatar')
// The "New messages" line sits right before the first message after the read mark.
await page.waitForSelector('.new-line')
const afterLine = await page.locator('.new-line + .msg .text').first().textContent()
if (!afterLine?.startsWith('Thanks!')) fail('New messages line in the wrong place: ' + afterLine)
await snap('4-conversation')

// Copy link: one click copies, a small "Copied" shows, nothing else opens.
// As in Orca, the clipboard API is refused; the copy event shows what was put on the clipboard.
await page.evaluate(() => {
  navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'))
  document.addEventListener('copy', (e) => {
    const f = e.target
    window.__copied = f.value?.slice(f.selectionStart, f.selectionEnd) ?? ''
  })
})
await page.locator('.msg:not(:has(.broadcast-of))', { hasText: 'Can we move the review' }).hover()
await page.click('.replies-link')
await page.waitForSelector('.flash.on >> text=Copied')
if (await page.isVisible('[aria-label="Slack link"]')) fail('a link field shows after copy')
const copiedText = await page.evaluate(() => window.__copied)
if (!copiedText?.startsWith('https://acme.slack.com/archives/C2/p')) fail('copied link: ' + copiedText)
// From the keyboard, with the caret in the message box: the focus stays on the button, the caret in the box.
await page.locator(compose).click()
await page.keyboard.type('draft')
await page.locator('.replies-link').focus()
await page.waitForSelector('.flash.on', { state: 'hidden', timeout: 5000 })
await page.evaluate(() => (window.__copied = ''))
await page.keyboard.press('Enter')
await page.waitForSelector('.flash.on')
if (!(await page.evaluate(() => window.__copied)).startsWith('https://acme.slack.com/archives/C2/p')) fail('Enter on Copy link did not copy')
const after = await page.evaluate(() => ({
  focus: document.activeElement?.className,
  caretInBox: document.querySelector('[aria-label="Message"]').contains(document.getSelection().anchorNode)
}))
if (!String(after.focus).includes('replies-link')) fail('copy moved the focus to ' + after.focus)
if (!after.caretInBox) fail('copy lost the caret in the message box')
await page.locator(compose).click()
await page.keyboard.press('Control+A')
await page.keyboard.press('Backspace')
await snap('4a-copy-link')

// The image opens over the whole panel; Esc closes it.
await page.click('.thumb')
await page.waitForSelector('.lightbox .lightbox-img')
await snap('4b-lightbox')
if ((await focused()) !== 'Close') fail('focus did not go to Close in the image view')
await page.keyboard.press('Escape')
if (await page.isVisible('.lightbox')) fail('Esc did not close the image')
if (!(await page.evaluate(() => document.activeElement?.classList.contains('thumb')))) fail('focus did not go back to the picture')

// Audio: plays from a blob, speed buttons, the transcript in italic and the full one on demand.
const audio = page.locator('.audio-wrap')
if ((await audio.locator('.transcript i').textContent()) !== 'Quick update on the cert, I will call the vendor') fail('transcript not shown in italic')
await audio.locator('.audio-play').click()
await page.waitForFunction(() => document.querySelector('body > audio')?.src.startsWith('blob:'))
await page.click('.audio-speed >> text=1.5×')
if ((await page.evaluate(() => document.querySelector('body > audio').playbackRate)) !== 1.5) fail('speed not set')
await page.waitForTimeout(400)
if ((await page.evaluate(() => JSON.parse(sessionStorage.getItem('orca.panel.kept'))?.['slack.speed'])) !== 1.5) fail('speed not kept')
await audio.locator('text=Show full transcript').click()
await page.waitForSelector('.transcript i >> text=after lunch')
await snap('4c-audio')
// A video link is a card with its picture and a play mark; a click opens it in the browser.
await page.waitForSelector('.pcard.video .pcard-thumb img')
// A link asks where to open it: Orca's browser or yours; "Always" stops asking.
await page.click('.pcard.video')
await page.waitForSelector('.link-menu')
await snap('4d-link-menu')
// Esc closes it with nothing opened.
await page.keyboard.press('Escape')
await page.waitForSelector('.link-menu', { state: 'detached' })
if ((await get('__opened')).length) fail('Esc on the link menu opened something')
await page.click('.pcard.video')
await page.waitForSelector('.link-menu')
await page.click('.link-menu >> text=Open in your browser')
if (!(await get('__opened')).includes('https://www.youtube.com/watch?v=abc')) fail('video card did not open the browser')
await page.click('.pcard.video')
await page.check('.link-menu input[type=checkbox]')
await page.click('.link-menu >> text=Open in Orca')
await page.waitForFunction(() => (window.__inOrca || []).includes('https://www.youtube.com/watch?v=abc'))
if (await page.isVisible('.link-menu')) fail('the link menu stayed open')

// Members: the button in the header lists them, the search filters, a click opens the DM.
await page.click('[aria-label="Members"]')
await page.waitForSelector('.member >> text=Robin Vale')
await snap('4c-members')
const names = await page.locator('.member .member-name').allTextContents()
if (names[0] !== 'Sam (you)' || names.length !== 4) fail('members: ' + JSON.stringify(names))
await page.fill('[aria-label="Search members"]', 'pat')
if ((await page.locator('.member').count()) !== 1) fail('member search did not filter')
await page.click('.member >> text=Pat Smith')
await page.waitForSelector('.head .title >> text=Pat Smith')
await back()
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')
const gap = await page.locator('[data-k="body"]').evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)
if (gap > 5) fail('conversation did not open at the bottom: ' + gap)
if (!(await get('__read')).includes('C2')) fail('conversation not marked read')

// Who reacted shows on hover; every standard emoji in the text is drawn.
// Scrolled into view first: a scroll hides the tooltip, as it should.
await page.locator('.reaction.mine').scrollIntoViewIfNeeded()
await page.waitForTimeout(200)
await page.hover('.reaction.mine')
const tip = await page.locator('.tooltip .tip-text').textContent()
if (!(await page.isVisible('.tooltip'))) fail('who-reacted tooltip not shown on hover')
// Inside the panel, never cut by the scrolling chat.
const box = await page.locator('.tooltip').boundingBox()
if (box.x < 0 || box.y < 0 || box.x + box.width > 380) fail('tooltip outside the panel: ' + JSON.stringify(box))
if (!tip.endsWith('you and Robin Vale reacted with :+1:')) fail('reaction tooltip: ' + tip)
await snap('4d-who-reacted')
await page.mouse.move(5, 300)
if (await page.isVisible('.tooltip')) fail('tooltip stays after the pointer left')
// A reaction at the very top of the chat: the tooltip stays whole (above over the header, or below).
await page.locator('.reaction.mine').evaluate((el) => {
  const body = el.closest('[data-k="body"]')
  body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 2
})
await page.hover('.reaction.mine')
const chipBox = await page.locator('.reaction.mine').boundingBox()
const below = await page.locator('.tooltip').boundingBox()
if (!(await page.isVisible('.tooltip')) || below.y < 0 || below.y + below.height > 760 || below.x + below.width > 380) fail('tooltip at the top is cut: ' + JSON.stringify(below))
// It never covers the chip it describes.
if (below.y < chipBox.y + chipBox.height && below.y + below.height > chipBox.y) fail('tooltip covers its chip')
await snap('4e-tip-below')
await page.mouse.move(5, 300)
const thanks = await page.locator('.msg', { hasText: 'Thanks!' }).locator('.text').textContent()
if (!thanks.includes('✈️') || !thanks.includes('👋🏼')) fail('emoji in text: ' + thanks)

// Reactions: click yours to take it back; the picker adds a new one.
await page.click('.reaction.mine')
await page.locator('.msg', { hasText: 'Thanks!' }).hover()
await page.locator('.msg', { hasText: 'Thanks!' }).locator('.actions [aria-label="Add reaction"]').click()
await page.fill('[aria-label="Search emoji"]', 'tada')
await snap('5-emoji')
await page.click('.emoji-grid .emoji >> nth=0')
await page.waitForTimeout(200)
const reacts = (await get('__reactions')).map((r) => `${r.name}:${r.on}`)
if (reacts.join('|') !== '+1:false|tada:true') fail('reactions sent: ' + reacts.join('|'))
// Enter in the emoji search takes the first match of what is typed now, on this message.
await page.locator('.msg', { hasText: 'Thanks!' }).hover()
await page.locator('.msg', { hasText: 'Thanks!' }).locator('.actions [aria-label="Add reaction"]').click()
await page.fill('[aria-label="Search emoji"]', 'fire')
await page.keyboard.press('Enter')
await page.waitForTimeout(200)
const lastReact = (await get('__reactions')).at(-1)
if (lastReact?.name !== 'fire' || !lastReact.on) fail('Enter in emoji search: ' + JSON.stringify(lastReact))
// "Frequently used" is fire, +1, check, 100, pray in this order, whatever was used, with no note.
await page.locator('.msg', { hasText: 'Thanks!' }).hover()
await page.locator('.msg', { hasText: 'Thanks!' }).locator('.actions [aria-label="Add reaction"]').click()
await page.waitForSelector('.emoji-section >> text=Frequently used')
const favs = await page.locator('.emoji-pop .emoji-grid').evaluate((g) => {
  const out = []
  for (let el = g.querySelector('.emoji-section').nextElementSibling; el && el.classList.contains('emoji'); el = el.nextElementSibling) out.push(el.getAttribute('aria-label'))
  return out
})
if (favs.join('|') !== 'fire|+1|white_check_mark|100|pray') fail('frequently used: ' + favs.join('|'))
if (await page.isVisible('.emoji-pop >> text=reactions:read')) fail('picker still shows the reactions:read note')
await snap('5b-emoji-favourites')
await page.keyboard.press('Escape')
if (!(await get('__focus')).includes('C2')) fail('open chat not told to the worker')

// Profile card: the author opens it, "Message" opens the DM.
await page.click('.msg button.author >> text=Robin Vale >> nth=0')
await page.waitForSelector('.profile')
await snap('6-profile')
await page.click('.profile >> text=Message')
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
const typed = await composeText()
if (typed !== 'hi @Robin Vale and #general @here ') fail('composer text: ' + JSON.stringify(typed))
await page.keyboard.press('Shift+Enter')
await page.keyboard.type('line two')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const first = (await get('__sent'))[0]
if (first?.text !== 'hi <@U2> and <#C1> <!here> \nline two') fail('sent text: ' + JSON.stringify(first?.text))
if ((await composeText()) !== '') fail('composer not cleared after send')
if ((await focused()) !== 'Message') fail('composer lost focus after send')
if (!(await page.isVisible('.msg >> text=line two'))) fail('sent message not shown at once')
// Slack lists it 1.2 s later: still there after the refreshes, and only once.
await page.waitForTimeout(2000)
if ((await page.locator('.msg >> text=line two').count()) !== 1) fail('sent message missing or doubled after the refresh')

// Drag a screenshot onto the chat: the drop frame shows, the file becomes an attachment.
const dt = await page.evaluateHandle(() => {
  const d = new DataTransfer()
  d.items.add(new File([new Uint8Array(2048)], 'dropped.png', { type: 'image/png' }))
  return d
})
await page.dispatchEvent('[data-k="body"]', 'dragover', { dataTransfer: dt })
await page.waitForSelector('.drop-zone', { state: 'visible' })
await snap('7b-drop')
// A drag that leaves without a drop: the overlay goes away on its own.
await page.waitForTimeout(300)
if (await page.isVisible('.drop-zone')) fail('drop frame stuck after the drag stopped')
await page.dispatchEvent('[data-k="body"]', 'dragover', { dataTransfer: dt })
await page.dispatchEvent('[data-k="body"]', 'drop', { dataTransfer: dt })
await page.waitForSelector('.tile [aria-label="Preview dropped.png"]')
if (await page.isVisible('.drop-zone')) fail('drop frame still shown after the drop')
await page.hover('.tile:has([aria-label="Preview dropped.png"])')
await page.click('[aria-label="Remove dropped.png"]')

// A picture in the box shows as a small square; a click opens it big, Esc closes it.
const pic = await page.evaluateHandle(async () => {
  const c = document.createElement('canvas')
  c.width = 120
  c.height = 80
  const g = c.getContext('2d')
  g.fillStyle = '#3a7bd5'
  g.fillRect(0, 0, 120, 80)
  g.fillStyle = '#f5c542'
  g.fillRect(20, 20, 50, 40)
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
  const d = new DataTransfer()
  d.items.add(new File([blob], 'board.png', { type: 'image/png' }))
  d.items.add(new File(['a,b'], 'numbers.csv', { type: 'text/csv' }))
  return d
})
await page.dispatchEvent('[data-k="body"]', 'dragover', { dataTransfer: pic })
await page.dispatchEvent('[data-k="body"]', 'drop', { dataTransfer: pic })
await page.waitForSelector('.tile-open img')
const tileImg = await page.locator('.tile-open img').evaluate((i) => new Promise((r) => (i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth)))))
if (tileImg !== 120) fail('the picture preview did not draw: ' + tileImg)
if (!((await page.textContent('.file-card')) ?? '').includes('CSV')) fail('a file card shows no kind')
await snap('7c-attach-preview')
await page.click('[aria-label="Preview board.png"]')
await page.waitForSelector('.lightbox img.lightbox-img')
await snap('7d-attach-big')
await page.keyboard.press('Escape')
await page.waitForSelector('.lightbox', { state: 'detached' })
await page.hover('.tile:has([aria-label="Preview board.png"])')
await page.click('[aria-label="Remove board.png"]')
await page.hover('.file-card')
await page.click('[aria-label="Remove numbers.csv"]')
if (await page.isVisible('.attachments')) fail('attachments left after removing them')

// Attach a file: a chip, then one upload with the comment.
await page.setInputFiles('.composer input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello file') })
// A pasted-size screenshot (300 KB) goes in several small pieces.
await page.setInputFiles('.composer input[type=file]', { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.alloc(300 * 1024, 7) })
await page.waitForSelector('.file-card >> text=notes.txt')
await page.click(compose)
await page.keyboard.type('the notes')
await snap('8-attachment')
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
if (!(await page.isVisible('.msg.pending'))) fail('no "sending" message right after an upload')
const standIn = (await page.getAttribute('.msg.pending', 'data-k')).slice(2)
await page.waitForTimeout(300)
if ((await page.evaluate(() => window.__readTs || [])).includes(standIn)) fail('the stand-in ts was sent as a read mark')
// Slack lists the file 2.5 s later: the stand-in gives way to the real message.
await page.waitForTimeout(5000)
if (await page.isVisible('.msg.pending')) fail('the sending stand-in did not go away')
if (!(await page.isVisible('.msg >> text=the notes'))) fail('the uploaded message is not shown')
const up = (await get('__uploads'))[0]
if (!up || up.text !== 'the notes' || up.files.length !== 2 || up.files[0].name !== 'notes.txt' || up.files[0].size !== 10 || up.files[1].size !== 300 * 1024) fail('upload: ' + JSON.stringify(up))
const pieces = await get('__chunks')
// 300 KB in 45 KB pieces is 7, plus 1 for the small file; the mock refuses any request over Orca's cap.
if (pieces.length !== 1 + 7) fail('expected 8 pieces (1 + 7), got ' + pieces.length)

// A message over Orca's request cap gets a clear error and stays in the composer.
await page.fill(compose, 'x'.repeat(70_000))
await page.keyboard.press('Enter')
await page.waitForSelector('text=This message is too long to send from here')
if ((await composeText()).length !== 70_000) fail('the long message was lost')
await page.fill(compose, '')
await page.click('.banner [aria-label="Close"]')
if (await page.isVisible('.attachments')) fail('attachment still there after send')

// Formatting shows as it will look in Slack (no marks in the box); the sent text has Slack's marks.
// Selects the characters a..b of the box's text.
const select = (a, b) =>
  page.locator(compose).evaluate(
    (el, [x, y]) => {
      el.focus()
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const r = document.createRange()
      let pos = 0
      let n
      while ((n = walk.nextNode())) {
        const len = n.data.length
        if (pos <= x && x <= pos + len && !r.__s) (r.setStart(n, x - pos), (r.__s = true))
        if (pos <= y && y <= pos + len) {
          r.setEnd(n, y - pos)
          break
        }
        pos += len
      }
      const sel = document.getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
    },
    [a, b]
  )
await page.fill(compose, 'make this bold')
await select(5, 9)
await page.click('[aria-label="Bold (Cmd+B)"]')
if (!(await composeHtml()).includes('<b>this</b>') || (await composeText()) !== 'make this bold') fail('bold: ' + (await composeHtml()))
await page.keyboard.press('ControlOrMeta+i')
if (!/<b><i>this<\/i><\/b>|<i><b>this<\/b><\/i>/.test(await composeHtml())) fail('italic shortcut: ' + (await composeHtml()))
await page.keyboard.press('End')
const before = (await get('__sent')).length
await page.keyboard.press('Alt+Enter')
await page.keyboard.type('next line, see doc')
if ((await get('__sent')).length !== before) fail('Option+Enter sent the message')
if ((await composeText()) !== 'make this bold\nnext line, see doc') fail('Option+Enter: ' + JSON.stringify(await composeText()))
const v = await composeText()
await select(v.length - 3, v.length)
await page.click('[aria-label="Link (Cmd+Shift+U)"]')
await page.fill('[aria-label="Link address"]', 'acme.io/doc')
await snap('7c-format')
await page.keyboard.press('Enter')
if ((await composeText()) !== v || !(await composeHtml()).includes('href="https://acme.io/doc"')) fail('link: ' + (await composeHtml()))
await snap('7d-rich')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const formatted = (await get('__sent')).at(-1)
if (!/^make (\*_this_\*|_\*this\*_) bold\nnext line, see <https:\/\/acme\.io\/doc\|doc>$/.test(formatted?.text ?? '')) fail('formatted message sent: ' + JSON.stringify(formatted?.text))

// Bold on half a word takes the whole word (Slack shows marks only on whole words).
await page.fill(compose, 'foobar baz')
await select(0, 3)
await page.click('[aria-label="Bold (Cmd+B)"]')
if (!(await composeHtml()).includes('<b>foobar</b>')) fail('bold on part of a word: ' + (await composeHtml()))
// An empty code span sends no hidden character.
await page.fill(compose, '')
await page.click(compose)
await page.keyboard.press('ControlOrMeta+Shift+c')
await page.keyboard.type('npm run build')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const code = (await get('__sent')).at(-1)?.text ?? ''
if (code.includes('\u200b') || !code.includes('npm run build')) fail('code span sent: ' + JSON.stringify(code))

// A thread reply also sent to the channel shows what it answers; a click opens the thread on it.
const bcast = page.locator('.msg', { hasText: 'Booked the big room too' })
if (!((await bcast.locator('.broadcast-of').textContent()) ?? '').startsWith('replied to a thread: Can we move the review to 3pm?')) fail('a broadcast reply does not say which thread it answers')
await bcast.scrollIntoViewIfNeeded()
await snap('7d-broadcast')
await bcast.locator('.broadcast-of').click()
await page.waitForSelector('.head >> text=Thread')
await page.waitForSelector('.msg.found >> text=Booked the big room too')
if (await page.isVisible('.broadcast-of')) fail('"replied to a thread" shows inside the thread')
await back()
await page.waitForSelector('text=Thanks!')
await page.waitForSelector('.msg.found', { state: 'detached', timeout: 5000 })

// Quote a message in your reply: it comes in as a quote, the reply goes under it.
const msgToQuote = page.locator('.msg:not(:has(.broadcast-of))', { hasText: 'Can we move the review' })
await msgToQuote.hover()
await msgToQuote.locator('[aria-label="Quote in your reply"]').click()
if (!(await composeHtml()).includes('<blockquote>')) fail('quote not in the box: ' + (await composeHtml()))
await page.keyboard.type('Yes, 3pm works')
await snap('7e-quote')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const quoted = (await get('__sent')).at(-1)?.text ?? ''
if (quoted !== '&gt; Can we move the review to 3pm? <!here>\nYes, 3pm works') fail('quote reply sent: ' + JSON.stringify(quoted))

// Forward: choose where, add a note, send; a note says where it went, with Open. Without a
// session it sends a link, says so, and offers the login once.
const openForwardOf = async (text) => {
  const m = page.locator('.msg:not(:has(.broadcast-of))', { hasText: text }).first()
  await m.hover()
  await m.locator('[aria-label="Forward"]').click()
  await page.waitForSelector('.modal >> text=Forward message')
}
await openForwardOf('Can we move the review')
await page.waitForSelector('.fwd-offer >> text=Log in to')
if (!(await page.isVisible('.fwd-mode >> text=Sends a link'))) fail('forward without a session does not say it sends a link')
await page.fill('[aria-label="Forward to"]', 'gen')
await page.keyboard.press('Enter')
await page.waitForSelector('.fwd-target >> text=#general')
await page.fill('[aria-label="Message with the forward"]', 'see this & that')
await snap('7f-forward')
await page.click('.fwd-offer >> text=Not now')
if (await page.isVisible('.fwd-offer')) fail('the login offer stays after Not now')
if (!(await page.isVisible('.fwd-mode >> text=Log in for real forwarding'))) fail('no login link left after Not now')
await page.click('.modal > .modal-actions >> text=Forward')
await page.waitForSelector('text=Sent a link to #general')
const fwd = (await get('__forwards')).at(-1)
if (fwd?.to !== 'C1' || fwd.comment !== 'see this &amp; that' || !fwd.ts) fail('forward sent: ' + JSON.stringify(fwd))
await page.click('.banner >> text=Open')
await page.waitForSelector('.head .title >> text=general')
await back()
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')

// The offer comes once: not again after Not now. Log in from the Forward window: it waits for the
// browser, then says Real forward.
await openForwardOf('Can we move the review')
if (await page.isVisible('.fwd-offer')) fail('the login offer came a second time')
await page.click('.fwd-mode >> text=Log in for real forwarding')
await page.waitForSelector('.modal .banner.login >> text=Google Chrome window')
await snap('7g-forward-login')
await page.evaluate(() => window.__loginDone('T1'))
await page.waitForSelector('.fwd-mode.on >> text=Real forward')
await page.waitForSelector('.modal >> text=Real forwarding is on for Acme Studio')
await page.fill('[aria-label="Forward to"]', 'gen')
await page.keyboard.press('Enter')
await snap('7h-forward-real')
await page.click('.modal > .modal-actions >> text=Forward')
await page.waitForSelector('text=Forwarded to #general')
if (JSON.stringify(await get('__logins')) !== '["T1"]') fail('logins asked: ' + JSON.stringify(await get('__logins')))

// Slack refuses the session: a link went, the note says so once, the menu offers the login again.
await page.evaluate(() => (window.__expireNext = true))
await openForwardOf('Can we move the review')
await page.fill('[aria-label="Forward to"]', 'gen')
await page.keyboard.press('Enter')
await page.click('.modal > .modal-actions >> text=Forward')
await page.waitForSelector('text=Real forwarding needs a new login')
await snap('7i-forward-expired')

// Menu: log in again and cancel; no browser says so; other ways: paste a session; log out.
await back()
await page.click('[aria-label="Switch workspace"]')
await page.waitForSelector('.menu >> text=Log in again for real forwarding')
await page.click('.menu >> text=Log in again for real forwarding')
await page.waitForSelector('.banner.login >> text=Google Chrome window')
await page.click('.banner.login >> text=Cancel')
await page.waitForSelector('.banner.login', { state: 'detached' })
await page.evaluate(() => (window.__noBrowser = true))
await page.click('[aria-label="Switch workspace"]')
await page.click('.menu >> text=Log in again for real forwarding')
await page.waitForSelector('.banner.error >> text=No Chrome, Brave, Edge')
await page.evaluate(() => (window.__noBrowser = false))
await page.click('[aria-label="Switch workspace"]')
await snap('7j-menu-forwarding')
await page.click('.menu >> text=Other ways to log in')
await page.waitForSelector('.modal >> text=Real forwarding: other ways')
await page.fill('[aria-label="Session token"]', 'xoxp-wrong')
await page.fill('[aria-label="d cookie"]', 'xoxd-abc')
await page.click('.modal >> text=Save')
await page.waitForSelector('.modal .banner.error >> text=The token starts with xoxc-.')
await snap('7k-paste')
await page.fill('[aria-label="Session token"]', 'xoxc-1-2-abc')
await page.keyboard.press('Tab')
await page.keyboard.press('Enter')
await page.waitForSelector('.modal >> text=Real forwarding: other ways', { state: 'detached' })
await page.waitForSelector('.banner.ok >> text=Real forwarding is on for Acme Studio')
if ((await get('__pasted'))?.token !== 'xoxc-1-2-abc') fail('pasted session: ' + JSON.stringify(await get('__pasted')))
await page.click('[aria-label="Switch workspace"]')
await page.click('.menu >> text=Log out of forwarding')
await page.click('[aria-label="Switch workspace"]')
await page.waitForSelector('.menu >> text=Log in to enable real forwarding')
await page.click('[aria-label="Switch workspace"]')
await page.click('.row >> text=web-dev')
await page.waitForSelector('text=Thanks!')

// Pasted text is plain text, never HTML.
await page.click(compose)
await page.evaluate(() => {
  const dt = new DataTransfer()
  dt.setData('text/html', '<b>bold?</b><img src=x onerror=alert(1)>')
  dt.setData('text/plain', 'plain <b>text</b>')
  document.querySelector('[aria-label="Message"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
})
if ((await composeText()) !== 'plain <b>text</b>' || (await composeHtml()).includes('<img')) fail('paste: ' + (await composeHtml()))
await page.fill(compose, '')

// Typing survives a poll (every 6 s) with focus and caret.
await page.click(compose)
await page.keyboard.type('half typ')
await page.waitForTimeout(6800)
await page.keyboard.type('ed')
if ((await composeText()) !== 'half typed') fail('typing lost across a poll: ' + (await composeText()))
await page.fill(compose, '')

// Links: the remembered choice (Orca) opens at once, no menu; Alt-click asks again.
await page.click('text=the log viewer')
await page.waitForFunction(() => (window.__inOrca || []).includes('https://logs.example.com/x'))
if (await page.isVisible('.link-menu')) fail('a remembered choice still asked')
await page.click('text=the log viewer', { modifiers: ['Alt'] })
await page.waitForSelector('.link-menu')
// A click elsewhere closes it.
await page.mouse.click(5, 300)
await page.waitForSelector('.link-menu', { state: 'detached' })
// Orca's browser fails: the link opens in the computer's browser, with Orca's reason.
await page.evaluate(() => (window.__orcaFails = true))
await page.click('text=the log viewer')
await page.waitForSelector("text=Orca's browser did not open (No Orca window is open): opened in your browser.")
if ((await get('__opened')).filter((u) => u === 'https://logs.example.com/x').length !== 1) fail('the failed Orca link did not open in the browser')
await page.evaluate(() => (window.__orcaFails = false))
await page.click('.banner [aria-label="Close"]').catch(() => undefined)

// Edit your own message: mentions come back as names, Enter saves.
const mine = page.locator('.msg', { hasText: 'On it.' })
await mine.hover()
await mine.locator('[aria-label="Edit"]').click()
await page.waitForSelector('[aria-label="Edit message"]')
await page.keyboard.type(' Fixed now.')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if (!(await page.isVisible('text=Fixed now.'))) fail('edit not shown')

// Emoji in the text: the smile in the format bar opens a picker; the pick goes where the caret was.
await page.click(compose)
await page.keyboard.type('ship it ')
await page.click('.format-bar [aria-label="Emoji"]')
await page.waitForSelector('.emoji-into')
if ((await focused()) !== 'Search emoji') fail('emoji search not focused')
await page.keyboard.type('tada')
await snap('8a-emoji-into')
await page.keyboard.press('Enter')
if (await page.isVisible('.emoji-into')) fail('emoji picker still open after the pick')
await page.keyboard.type(' now')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if ((await get('__sent')).at(-1)?.text !== 'ship it 🎉 now') fail('emoji in text: ' + JSON.stringify((await get('__sent')).at(-1)))

// Delete asks first.
const last = page.locator('.msg', { hasText: 'line two' })
await last.hover()
await last.locator('[aria-label="Delete"]').click()
await snap('9-delete')
await page.click('.confirm button.danger')
await page.waitForTimeout(300)
if (await page.isVisible('.msg >> text=line two')) fail('deleted message still shown')

// Thread: replies, reply with "Also send to", back keeps the conversation.
await page.click('text=2 replies')
await page.waitForSelector('text=Ok, moved.')
await page.click(compose)
await page.keyboard.type('Thanks @sof')
await page.keyboard.press('Enter')
await page.click('.also')
await page.click(compose)
await page.keyboard.press('End')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const reply = (await get('__sent')).at(-1)
if (reply?.text !== 'Thanks <@U3> ' || !reply.threadTs || reply.broadcast !== true) fail('thread reply: ' + JSON.stringify(reply))
if (await page.isChecked('.also input')) fail('"Also send to" still on after the reply')
// A reply with a file and "Also send to": the upload carries it (the worker then sends to the channel too).
await page.click('.also')
await page.setInputFiles('.composer input[type=file]', { name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('plan') })
await page.click(compose)
await page.keyboard.type('the plan')
await page.keyboard.press('Enter')
await page.waitForFunction(() => (window.__uploads || []).some((u) => u.text === 'the plan'))
const planUp = (await get('__uploads')).find((u) => u.text === 'the plan')
if (planUp.broadcast !== true || !planUp.threadTs) fail('file reply not sent to the channel too: ' + JSON.stringify(planUp))
await snap('10-thread')
await back()
await page.waitForSelector('text=Thanks!')

// Back home: what was read is no longer new.
await back()
await page.waitForSelector('text=Channels')

// Mute: the channel leaves Channels and New for a folded "Muted channels" section at the bottom.
const general = page.locator('.row-wrap', { has: page.locator('.name', { hasText: /^general$/ }) }).first()
await general.hover()
await general.locator('.mute-btn').click()
await page.waitForSelector('.section >> text=Muted channels')
if ((await page.locator('.activity .activity-title').allTextContents()).some((t) => t.startsWith('#general'))) fail('muted channel still under New')
if (await page.isVisible('.row-wrap.muted')) fail('the Muted section is not folded at first')
await page.click('.section >> text=Muted channels')
await page.waitForSelector('.row-wrap.muted >> text=general')
await snap('10a-muted')
await page.locator('.row-wrap.muted').hover()
await page.click('[aria-label="Unmute general"]')
if (await page.isVisible('text=Muted channels')) fail('unmuted channel still in the Muted section')

const left = await page.locator('.activity .activity-title').allTextContents()
if (left.some((t) => t.startsWith('#web-dev'))) fail('read conversation still under New: ' + JSON.stringify(left))
await snap('11-home-after')

// Cmd+F (Ctrl+F): search the whole workspace; a result opens its chat at the message, marked.
await page.keyboard.press('Control+f')
await page.waitForSelector('[aria-label="Search messages"]')
if ((await focused()) !== 'Search messages') fail('Ctrl+F did not focus the search field')
await page.keyboard.type('cert')
await page.waitForSelector('.hit')
// One search per workspace, once: both workspaces' results in one list, newest first.
// (The first run's emoji analysis also searches, for your own messages: not counted here.)
const asked = (await get('__searches')).filter((q) => !q.includes(':from:<@'))
if (asked.length !== 2 || !asked.includes('T1:cert') || !asked.includes('T2:cert')) fail('typing did not search each workspace once: ' + JSON.stringify(asked))
await page.waitForSelector('.hit >> text=side project cert')
if (!(await page.isVisible('.hit-where >> text=#side-sales · Side Project'))) fail('a hit of the other workspace does not name it')
await snap('12-search')
await page.click('.hit >> text=cert again')
await page.waitForSelector('.msg.found >> text=cert again')
const inView = await page.evaluate(() => {
  const m = document.querySelector('.msg.found').getBoundingClientRect()
  const b = document.querySelector('[data-k="body"]').getBoundingClientRect()
  return m.top >= b.top && m.bottom <= b.bottom
})
if (!inView) fail('the found message is not scrolled into view')
await snap('12a-search-jump')
await page.waitForSelector('.msg.found', { state: 'detached', timeout: 5000 }).catch(() => fail('the mark on the found message stays'))
// A reply opens its thread, the reply marked; the last query is still there.
await page.keyboard.press('Control+f')
await page.waitForSelector('.hit')
if ((await page.inputValue('[aria-label="Search messages"]')) !== 'cert') fail('the search lost its query')
await page.fill('[aria-label="Search messages"]', 'fine for me')
await page.keyboard.press('Enter')
await page.waitForSelector('.hit >> text=Thread in #web-dev')
await page.click('.hit >> text=Fine for me')
await page.waitForSelector('.msg.found >> text=Fine for me')
if (!(await page.isVisible('.head >> text=Thread'))) fail('a found reply did not open its thread')
// The pointer resting on the panel while Orca has the keyboard: the panel takes it, never the message box.
await page.locator(compose).click()
await page.evaluate(() => {
  document.hasFocus = () => false
  document.documentElement.dispatchEvent(new PointerEvent('pointerenter'))
})
await page.waitForTimeout(450)
const hovered = await page.evaluate(() => ({ id: document.activeElement?.id, label: document.activeElement?.getAttribute('aria-label') }))
await page.evaluate(() => delete document.hasFocus)
if (hovered.label === 'Message' || hovered.id !== 'root') fail('hover gave the keyboard to ' + JSON.stringify(hovered))

// Esc on the search screen goes back to where it was opened.
await page.keyboard.press('Control+f')
await page.keyboard.press('Escape')
await page.waitForSelector('.head >> text=Thread')

// A workspace whose search fails is said (not "no messages"); Enter asks only that one again.
await page.keyboard.press('Control+f')
await page.evaluate(() => (window.__failSearch = 'T2'))
await page.fill('[aria-label="Search messages"]', 'zzz-nothing')
await page.keyboard.press('Enter')
await page.waitForSelector('text=Side Project: Slack asks to wait a moment.')
await page.evaluate(() => (window.__failSearch = null))
await page.focus('[aria-label="Search messages"]')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const own = (await get('__searches')).filter((q) => !q.includes(':from:<@'))
if (own.at(-1) !== 'T2:zzz-nothing' || own.at(-2) === 'T1:zzz-nothing') fail('retry did not ask only the failed workspace: ' + JSON.stringify((await get('__searches')).slice(-3)))
if (await page.isVisible('text=Slack asks to wait')) fail('the error stays after a good retry')

// From the first workspace, a message of the other one opens there, marked.
await page.fill('[aria-label="Search messages"]', 'renewed')
await page.keyboard.press('Enter')
await page.waitForSelector('.hit >> text=side project cert')
await page.click('.hit >> text=side project cert')
await page.waitForSelector('.msg.found >> text=side project cert')

// Chats by name in every workspace, before any message search: "robin" finds a DM in each, and
// one in the first workspace takes the panel back there.
await page.keyboard.press('Control+f')
await page.fill('[aria-label="Search messages"]', 'robin')
await page.waitForSelector('.found-chat >> text=Robin Kay')
if (!(await page.isVisible('.found-chat >> text=Robin Vale'))) fail('the DM of the other workspace is not offered')
await snap('12b-search-chats')
await page.click('.found-chat >> text=Robin Vale >> nth=0')
await page.waitForSelector('.head .title >> text=Robin Vale')

// A clicked notification opens its chat at the message: a reply opens its thread, also in the
// other workspace; one without a channel opens that workspace's home.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T2', channel: 'C9', ts: window.__c9ts, threadTs: null } }))
await page.waitForSelector('.msg.found >> text=side project cert')
if (!(await page.isVisible('.head .title >> text=side-sales'))) fail('notify.open did not open #side-sales')
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C2', ts: window.__replyTs, threadTs: window.__rootTs } }))
await page.waitForSelector('.msg.found >> text=Fine for me')
if (!(await page.isVisible('text=Thread'))) fail('notify.open of a reply did not open the thread')
await snap('13-notify-thread')
// Orca's own notification (no click): the panel coming back opens the chat it left.
await page.evaluate(() => (window.__pending = { teamId: 'T1', channel: 'D2', ts: null, threadTs: null }))
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
await page.waitForSelector('.head .title >> text=Sofia')
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T2', channel: null, ts: null, threadTs: null } }))
await page.waitForSelector('text=side-sales')
if (!(await page.isVisible('text=Side Project'))) fail('notify.open without a channel did not open the other workspace')
// A message being written keeps the panel where it is.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'D2', ts: null, threadTs: null } }))
await page.waitForSelector('.head .title >> text=Sofia')
await page.click(compose)
await page.keyboard.type('half a thought')
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T2', channel: 'C9', ts: window.__c9ts, threadTs: null } }))
await page.waitForTimeout(600)
if (!(await page.isVisible('.head .title >> text=Sofia')) || (await composeText()) !== 'half a thought') fail('notify.open took the panel away from a message being written')

// Muting a workspace: from its menu; the name shows it muted; the same item turns it back on.
await page.click('.head .back')
await page.click('.ws-btn')
await page.click('[aria-label="Mute notifications of Acme Studio"]')
await page.waitForSelector('.ws-btn .muted-mark')
await snap('1d-workspace-muted')
await page.click('[aria-label="Turn on notifications for Acme Studio"]')
await page.waitForSelector('.ws-btn .muted-mark', { state: 'detached' })
await page.waitForTimeout(300)
if ((await get('__muted')).join('|') !== 'T1:true|T1:false') fail('ws.mute calls: ' + JSON.stringify(await get('__muted')))
await page.keyboard.press('Escape').catch(() => undefined)

// Threads: the button on the home lists the threads you are in; one opens its thread.
await page.waitForSelector('[aria-label^="Threads"]')
await page.click('[aria-label^="Threads"]')
await page.waitForSelector('.thread-item >> text=#web-dev')
if (!(await page.isVisible('.thread-item >> text=2 replies'))) fail('thread row has no reply count')
if (!(await page.isVisible('.thread-item .activity-preview >> text=Merged, thanks!'))) fail('thread row does not show the newest reply')
await snap('13-threads')
await page.click('.thread-item')
await page.waitForSelector('.head >> text=Thread')
// Back goes to the list the thread came from, not to its channel.
await page.click('.head .back')
await page.waitForSelector('.thread-item >> text=#web-dev')
// The kept list shows at once; the new one follows (threads.changed) and the refresh stops turning.
await page.waitForFunction(() => (window.__threadsKept || 0) > 0, null, { timeout: 3000 }).catch(() => fail('threads.changed did not bring the new list'))
await page.waitForSelector('.head svg.spin', { state: 'detached', timeout: 3000 }).catch(() => fail('the Threads refresh keeps turning'))
// The same thread again: shown at once from the panel's copy, then read from the worker.
await page.click('.thread-item')
await page.waitForSelector('.head >> text=Thread')
if (!(await page.isVisible('.msg >> text=Fine for me'))) fail('a thread opened again is not shown at once')
await page.click('.head .back')
await page.waitForSelector('.thread-item >> text=#web-dev')
await page.click('.head .back')
await page.waitForSelector('[aria-label^="Threads"]')

// An app's attachments are cards (bar, title link, fields side by side); a GIF is a picture.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.appcard-title >> text=WEB-26 Renew the certificate')
const fieldsRow = await page.locator('.appcard').nth(1).locator('.appcard-field').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
if (new Set(fieldsRow).size > 2) fail('short fields not side by side: ' + fieldsRow.join(','))
if ((await page.locator('.appcard').first().evaluate((e) => getComputedStyle(e).borderLeftColor)) !== 'rgb(94, 106, 210)') fail('card bar colour')
if (await page.isVisible('.msg .text >> text=Sam changed issue status to Done')) fail('the card text shows twice')
await page.waitForSelector('.gif img')
await snap('14-app-cards')
await page.click('.gif')
await page.waitForSelector('.lightbox img.lightbox-img')
await page.keyboard.press('Escape')
await page.waitForSelector('.lightbox', { state: 'detached' })

// A shared message is a card: who, where, the words cut at 6 lines; a click opens its thread.
const share = page.locator('.share').first()
if (!(await share.locator('.share-where').innerText()).includes('From a thread in')) fail('share card: where')
await share.scrollIntoViewIfNeeded()
await snap('14a-share-clamped')
await share.locator('.share-more').click()
if (await page.isVisible('.share-text.clamped')) fail('share card: Show more')
await snap('14b-share-card')
// Selecting its words (a double click) opens nothing.
await share.locator('.share-text').dblclick()
await page.waitForTimeout(300)
if (!(await page.isVisible('.head >> text=general'))) fail('selecting a share card opened it')
await page.evaluate(() => document.getSelection().removeAllRanges())
await share.locator('.share-author').click()
await page.waitForSelector('.head >> text=Thread')
await page.waitForSelector('.msg.found >> text=Fine for me')

// 70 GIFs on one screen (more than the 60-picture cache): the asks stop, they never loop.
// Counted from here: the To read check opened leadership before.
await page.evaluate(() => (window.__imageAsks = 0))
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'G1', ts: null, threadTs: null } }))
await page.waitForSelector('.gif >> text=gif 69', { state: 'attached' }).catch(() => page.waitForSelector('.msg >> text=gif 69'))
await page.waitForTimeout(1500)
const asks1 = await page.evaluate(() => window.__imageAsks || 0)
await page.waitForTimeout(1500)
const asks2 = await page.evaluate(() => window.__imageAsks || 0)
if (asks2 !== asks1 || asks1 > 200) fail(`picture asks keep going: ${asks1} then ${asks2}`)

// Orca closes the panel for another one and opens it again later: the same chat, with what was typed.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.head >> text=general')
await page.click(compose)
await page.keyboard.type('Half a thought about the release')
await page.reload()
// The title waits for the channel list; the chat and its box come first.
await page.waitForSelector('.head >> text=general', { timeout: 3000 }).catch(() => fail('the open chat did not come back'))
if ((await composeText()) !== 'Half a thought about the release') fail('chat draft not kept: ' + JSON.stringify(await composeText()))
// A thread comes back as the thread, its draft too, and Back still goes where it came from.
await back()
await page.click('.activity >> text=Thread in #web-dev')
await page.waitForSelector('.head >> text=Thread')
await page.click(compose)
await page.keyboard.type('Reply in progress')
await page.waitForTimeout(400)
await page.reload()
await page.waitForSelector('.head >> text=Thread')
if ((await composeText()) !== 'Reply in progress') fail('thread draft not kept: ' + JSON.stringify(await composeText()))
await back()
await page.waitForSelector('.fold-inline:has-text("New")')
if (await page.isVisible(compose)) fail('Back from a kept home thread opened its channel')
// A sent message leaves no draft behind.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.head >> text=general')
await page.click(compose)
await page.keyboard.press('Enter')
await page.waitForFunction(() => !document.querySelector('[aria-label="Message"]')?.textContent)
await page.waitForTimeout(400)
const keptDrafts = await page.evaluate(() => JSON.parse(sessionStorage.getItem('orca.panel.kept'))?.['slack.drafts'] ?? [])
if (keptDrafts.some(([k]) => k === 'T1:C1') || !keptDrafts.some(([k, d]) => k.startsWith('T1:C2:') && d.text === 'Reply in progress')) fail('drafts after a send: ' + JSON.stringify(keptDrafts))
// A notification left while the panel was closed opens its chat, even when the kept chat has a
// draft: that draft was not typed in this panel, and it stays kept.
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.head >> text=general')
await page.click(compose)
await page.keyboard.type('Draft left behind')
await page.waitForTimeout(400)
await page.evaluate(() => sessionStorage.setItem('mock.pending', JSON.stringify({ teamId: 'T1', channel: 'D2', ts: null, threadTs: null })))
await page.reload()
await page.waitForSelector('.head .title >> text=Sofia', { timeout: 3000 }).catch(() => fail('a notification did not open over a kept draft'))
const leftDrafts = await page.evaluate(() => JSON.parse(sessionStorage.getItem('orca.panel.kept'))?.['slack.drafts'] ?? [])
if (!leftDrafts.some(([k, d]) => k === 'T1:C1' && d.text === 'Draft left behind')) fail('the kept draft went: ' + JSON.stringify(leftDrafts))
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.head >> text=general')
if ((await composeText()) !== 'Draft left behind') fail('kept draft not back: ' + JSON.stringify(await composeText()))
// Typed here, it holds the panel again.
await page.click(compose)
await page.keyboard.type(' now')
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'D2', ts: null, threadTs: null } }))
await page.waitForTimeout(600)
if (!(await page.isVisible('.head >> text=general'))) fail('notify.open took the panel away from a draft typed here')

// The kept chat is gone (deleted, or left): the home, with no error.
await page.evaluate(() => {
  const k = JSON.parse(sessionStorage.getItem('orca.panel.kept'))
  k['slack.nav'] = { screen: 'thread', team: 'T1', channel: 'C404', thread: '1700000000.000100' }
  sessionStorage.setItem('orca.panel.kept', JSON.stringify(k))
})
await page.reload()
await page.waitForSelector('.fold-inline:has-text("New")')
await page.waitForTimeout(300)
if (await page.isVisible('.banner.error')) fail('a gone chat shows an error: ' + (await page.locator('.banner.error').textContent()))
if ((await page.evaluate(() => JSON.parse(sessionStorage.getItem('orca.panel.kept'))?.['slack.nav']?.screen)) !== 'home') fail('a gone chat stays kept')

// The kept state fails to load once: the panel starts without it, a draft typed then does not wipe
// the kept ones, and they come back once the storage answers.
const keptNow = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('orca.panel.kept')) ?? {})
await page.evaluate(() => sessionStorage.setItem('mock.keptFails', '1'))
await page.reload()
await page.waitForSelector('.fold-inline:has-text("New")')
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'D2', ts: null, threadTs: null } }))
await page.waitForSelector('.head .title >> text=Sofia')
await page.click(compose)
await page.keyboard.type('Typed while the storage failed')
await page.waitForTimeout(500)
if (!(await keptNow())['slack.drafts']?.some(([k]) => k === 'T1:C1')) fail('a failed load let a draft wipe the kept ones')
await page.waitForTimeout(2500)
const late = await keptNow()
if (!late['slack.drafts']?.some(([k, d]) => k === 'T1:C1' && d.text === 'Draft left behind now')) fail('kept drafts lost after a late load: ' + JSON.stringify(late['slack.drafts']))
if (!late['slack.drafts']?.some(([k, d]) => k === 'T1:D2' && d.text === 'Typed while the storage failed')) fail('draft typed while the storage failed not kept: ' + JSON.stringify(late['slack.drafts']))
if (late['slack.nav']?.channel !== 'D2') fail('the screen changed meanwhile not kept: ' + JSON.stringify(late['slack.nav']))
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForTimeout(600)
if (!(await page.isVisible('.head .title >> text=Sofia'))) fail('notify.open took the panel away from a draft typed while the storage failed')
await back()
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'C1', ts: null, threadTs: null } }))
await page.waitForSelector('.head >> text=general')
if ((await composeText()) !== 'Draft left behind now') fail('kept draft not shown after a late load: ' + JSON.stringify(await composeText()))

// The kept state answers late (after the 3 s wait): a draft typed right after it comes in does not
// replace the kept drafts.
await page.evaluate(() => sessionStorage.setItem('mock.keptSlow', '3500'))
await page.reload()
await page.waitForSelector('.fold-inline:has-text("New")', { timeout: 6000 })
await page.evaluate(() => window.orca.__emit('notify.open', { target: { teamId: 'T1', channel: 'D2', ts: null, threadTs: null } }))
await page.waitForSelector('.head .title >> text=Sofia')
await page.click(compose)
await page.waitForFunction(() => window.__keptAnswered === true, null, { timeout: 3000 })
await page.keyboard.type('Typed right after the slow answer')
await page.waitForTimeout(500)
const slow = await keptNow()
if (!slow['slack.drafts']?.some(([k, d]) => k === 'T1:C1' && d.text === 'Draft left behind now')) fail('a draft typed after a slow load wiped the kept ones: ' + JSON.stringify(slow['slack.drafts']))
if (!slow['slack.drafts']?.some(([k, d]) => k === 'T1:D2' && d.text.includes('Typed right after the slow answer'))) fail('draft typed after a slow load not kept: ' + JSON.stringify(slow['slack.drafts']))

console.log('sent:', JSON.stringify(await get('__sent')))
console.log('errors', JSON.stringify(errors))
if (errors.length) process.exitCode = 1
await browser.close()
