// panel/logic.js in Node: node --test test/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as L from '../panel/logic.js'

const team = {
  selfId: 'U1',
  users: [
    { id: 'U1', handle: 'sam', label: 'Sam', realName: 'Sam Doe', bot: false, deleted: false },
    { id: 'U2', handle: 'robin', label: 'Robin Vale', realName: 'Robin Vale', bot: false, deleted: false },
    { id: 'U3', handle: 'alex', label: 'Alex', realName: 'Alex One', bot: false, deleted: false },
    { id: 'U4', handle: 'alex2', label: 'Alex', realName: 'Alex Two', bot: false, deleted: false },
    { id: 'U5', handle: 'gone', label: 'Gone', realName: 'Gone Person', bot: false, deleted: true },
    { id: 'U6', handle: 'jose', label: 'José Ñúñez', realName: 'José Ñúñez', bot: false, deleted: false }
  ],
  convs: [
    { id: 'C1', kind: 'channel', name: 'general', userId: null },
    { id: 'G1', kind: 'private', name: 'web-dev', userId: null },
    { id: 'D1', kind: 'dm', name: '', userId: 'U2' },
    { id: 'D2', kind: 'dm', name: '', userId: 'U5' },
    { id: 'D3', kind: 'dm', name: '', userId: 'U1' },
    { id: 'M1', kind: 'group', name: 'mpdm-sam--robin--alex-1', userId: null }
  ]
}
const ctx = L.indexTeam(team)

test('timestamps compare with their microseconds', () => {
  assert.equal(L.cmpTs('1733048000.000100', '1733048000.000099'), 1)
  assert.equal(L.cmpTs('1733048000.1', '1733048000.100000'), 0)
  assert.equal(L.cmpTs('999999999.9', '1000000000.0'), -1)
})

test('newest page replaces from its first message; older pages go in front', () => {
  const m = (ts, text = '') => ({ ts, text })
  const have = [m('1.000001'), m('2.000001'), m('3.000001', 'old')]
  const merged = L.mergeLatest(have, [m('2.000001'), m('3.000001', 'edited'), m('4.000001')], true)
  assert.deepEqual(merged.messages.map((x) => x.ts), ['1.000001', '2.000001', '3.000001', '4.000001'])
  assert.equal(merged.messages[2].text, 'edited')
  assert.equal(merged.reset, false)
  // A message deleted in Slack disappears from the window the poll covers.
  assert.deepEqual(L.mergeLatest(have, [m('2.000001'), m('4.000001')]).messages.map((x) => x.ts), ['1.000001', '2.000001', '4.000001'])
  assert.deepEqual(L.prependOlder([m('3.000001')], [m('1.000001'), m('3.000001')]).map((x) => x.ts), ['1.000001', '3.000001'])
})

test('a full page after the last message shown starts again instead of hiding a gap', () => {
  const m = (ts) => ({ ts, text: '' })
  const gap = L.mergeLatest([m('1.000001'), m('2.000001')], [m('100.000001'), m('101.000001')], true)
  assert.deepEqual(gap.messages.map((x) => x.ts), ['100.000001', '101.000001'])
  assert.equal(gap.reset, true)
  // No more pages in Slack: those really are all the newer messages, so keep the old ones.
  const all = L.mergeLatest([m('1.000001')], [m('100.000001')], false)
  assert.deepEqual(all.messages.map((x) => x.ts), ['1.000001', '100.000001'])
})

test('conversation titles: DMs by name, yourself marked, group DMs without you', () => {
  assert.equal(L.convTitle(ctx, team.convs[2]), 'Robin Vale')
  assert.equal(L.convTitle(ctx, team.convs[4]), 'Sam (you)')
  assert.equal(L.convTitle(ctx, team.convs[5]), 'Robin Vale, Alex')
})

test('sections hide DMs with deleted people and filter by word starts', () => {
  const all = L.sections(ctx, team.convs)
  assert.deepEqual(all.channels.map((x) => x.title), ['general', 'web-dev'])
  assert.ok(!all.dms.some((x) => x.conv.id === 'D2'))
  assert.deepEqual(L.sections(ctx, team.convs, 'val').dms.map((x) => x.conv.id), ['D1', 'M1'])
  assert.deepEqual(L.sections(ctx, team.convs, 'dev').channels.map((x) => x.conv.id), ['G1'])
})

test('parse: mentions, channels, links, styles, code, quotes, emoji', () => {
  const blocks = L.parse('Hi <@U2> and <@U1>, see <#C1|general> and <https://x.io/a?b=1&amp;c=2|the doc> *now* _please_ `a&lt;b` :tada: :nope:', ctx)
  assert.equal(blocks.length, 1)
  const line = blocks[0].lines[0]
  const user = line.filter((n) => n.t === 'user')
  assert.deepEqual(user.map((n) => [n.label, n.me]), [['@Robin Vale', false], ['@Sam', true]])
  assert.equal(line.find((n) => n.t === 'channel').label, '#general')
  const link = line.find((n) => n.t === 'link')
  assert.equal(link.url, 'https://x.io/a?b=1&c=2')
  assert.equal(link.label, 'the doc')
  assert.equal(line.find((n) => n.t === 'b').children[0].v, 'now')
  assert.equal(line.find((n) => n.t === 'i').children[0].v, 'please')
  assert.equal(line.find((n) => n.t === 'code').v, 'a<b')
  const text = L.plain(line)
  assert.ok(text.includes('🎉'))
  assert.ok(text.includes(':nope:'))
})

test('parse: snake_case and 2*3*4 are not styles; @here is highlighted', () => {
  const line = L.parse('use my_var_name and 2*3*4 <!here>', ctx)[0].lines[0]
  assert.ok(!line.some((n) => n.t === 'i' || n.t === 'b'))
  assert.deepEqual(line.find((n) => n.t === 'special'), { t: 'special', label: '@here', me: true, token: '<!here>' })
})

test('parse: bullet and numbered lists, nested, with a line break inside an item', () => {
  const b = L.parse('Plan:\n• one *bold*\n- two\n    1. sub\n       more\n◦ deep\n3) three\nafter\n2*3 and *bold* stay', ctx)
  assert.deepEqual(b.map((x) => x.t), ['p', 'list', 'p'])
  const list = b[1]
  assert.deepEqual(list.items.map((i) => [i.depth, i.ordered, i.n]), [[0, false, 1], [0, false, 1], [1, true, 1], [1, false, 1], [0, true, 3]])
  assert.deepEqual(list.items[0].lines[0], [{ t: 'text', v: 'one ' }, { t: 'b', children: [{ t: 'text', v: 'bold' }] }])
  assert.deepEqual(list.items[2].lines.map((l) => L.plain(l)), ['sub', 'more'])
  // The lines as written: previews, copy and edit see the text unchanged.
  assert.deepEqual(list.lines.map((l) => L.plain(l)), ['• one bold', '- two', '    1. sub', '       more', '◦ deep', '3) three'])
  assert.equal(L.preview('• first item\n• second', ctx), '• first item')
  assert.equal(L.parse('*bold* start', ctx)[0].t, 'p')
  // An empty line or a line like "- b" inside an item stays in the item; the numbers go on.
  const kept = L.parse('1. a\n   \n   b\n   - c\n2. d', ctx)
  assert.deepEqual(kept.map((x) => x.t), ['list'])
  assert.deepEqual(kept[0].items.map((i) => [i.n, i.lines.map((l) => L.plain(l))]), [[1, ['a', '', 'b', '- c']], [2, ['d']]])
})

test('parse: code fences, quotes, unclosed fence', () => {
  const b = L.parse('before\n```\nx = <@U2>\ny &gt; 1\n```\nafter\n&gt; quoted\n&gt; more', ctx)
  assert.deepEqual(b.map((x) => x.t), ['p', 'pre', 'p', 'quote'])
  assert.equal(b[1].v, 'x = @Robin Vale\ny > 1')
  assert.equal(b[3].lines.length, 2)
  // Code keeps its backticks, underscores, stars and :names:; entities show their label.
  assert.deepEqual(L.parse('```x = `y` + _z_ *w* :smile: <@U2> a &amp;lt; b```', ctx), [{ t: 'pre', v: 'x = `y` + _z_ *w* :smile: @Robin Vale a &lt; b' }])
  const open = L.parse('a ```b', ctx)
  assert.equal(open.length, 1)
  assert.equal(L.plain(open[0].lines[0]), 'a ```b')
})

test('encode: tokens as whole words, escaping, specials, longest label first', () => {
  const tokens = [
    { label: '@Robin', token: '<@U9>' },
    { label: '@Robin Vale', token: '<@U2>' },
    { label: '#general', token: '<#C1>' }
  ]
  assert.equal(L.encode('hi @Robin Vale & @Robin, see #general <now> @here', tokens), 'hi <@U2> &amp; <@U9>, see <#C1> &lt;now&gt; <!here>')
  // Not inside another word or an email.
  assert.equal(L.encode('mail x@Robin.com or @Robins', tokens), 'mail x@Robin.com or @Robins')
  // A label the person deleted is not sent.
  assert.equal(L.encode('plain text', tokens), 'plain text')
})

test('decode then encode gives the same Slack text back', () => {
  const raw = 'ping <@U2> in <#C1|general>, <https://a.b|site> and <https://c.d> &amp; <!here> <!subteam^S1|@devs>'
  const { text, tokens } = L.decode(raw, ctx)
  assert.equal(text, 'ping @Robin Vale in #general, site and https://c.d & @here @devs')
  assert.equal(L.encode(text, tokens), 'ping <@U2> in <#C1>, <https://a.b|site> and https://c.d &amp; <!here> <!subteam^S1>')
})

test('editing a message with a link keeps one link, not one per matching word', () => {
  const { text, tokens } = L.decode('Check <https://x.io|here>, it is here', ctx)
  assert.equal(text, 'Check here, it is here')
  assert.equal(L.encode(text, tokens), 'Check <https://x.io|here>, it is here')
  // Two links with the same label stay two links, in order.
  const two = L.decode('<https://a.io|doc> and <https://b.io|doc>', ctx)
  assert.equal(L.encode(two.text, two.tokens), '<https://a.io|doc> and <https://b.io|doc>')
  // The link stays on its own word, not the first word that matches.
  const later = L.decode('Read the doc, then the doc: <https://x.io|doc>', ctx)
  assert.equal(L.encode(later.text, later.tokens), 'Read the doc, then the doc: <https://x.io|doc>')
  // A link whose text looks like a mention stays a link: no surprise @here.
  const here = L.decode('see <https://x.io|@here>', ctx)
  assert.equal(L.encode(here.text, here.tokens), 'see <https://x.io|@here>')
  const after = L.decode('<https://x.io|PR>s merged', ctx)
  assert.equal(after.text, 'PRs merged')
  assert.equal(L.encode(after.text, after.tokens), 'PRs merged')
  // A link glued to a word keeps its text; only the link goes.
  const glued = L.decode('foo<https://x.io|bar>', ctx)
  assert.equal(glued.text, 'foobar')
  assert.equal(L.encode(glued.text, glued.tokens), 'foobar')
})

test('editing keeps two people with the same name apart', () => {
  const { text, tokens } = L.decode('<@U3> and <@U4>', ctx)
  assert.equal(text, '@Alex and @Alex (alex2)')
  assert.equal(L.encode(text, tokens), '<@U3> and <@U4>')
})

test('an unknown :name: does not hide the emoji after it', () => {
  assert.equal(L.plain(L.inline(':foo:tada:', ctx)), ':foo🎉')
})

test('mentionAt finds the word being typed', () => {
  assert.deepEqual(L.mentionAt('hello @rub', 10), { trigger: '@', query: 'rub', start: 6 })
  assert.deepEqual(L.mentionAt('@', 1), { trigger: '@', query: '', start: 0 })
  assert.deepEqual(L.mentionAt('see #gen', 8), { trigger: '#', query: 'gen', start: 4 })
  assert.equal(L.mentionAt('mail a@b', 8), null)
  assert.equal(L.mentionAt('hello @rub done', 15), null)
})

test('suggest: people by any name, accents folded, deleted out, specials, channels', () => {
  assert.deepEqual(L.suggest(ctx, team.convs, '@', 'vale').map((x) => x.token), ['<@U2>'])
  assert.deepEqual(L.suggest(ctx, team.convs, '@', 'jose').map((x) => x.label), ['@José Ñúñez'])
  assert.ok(!L.suggest(ctx, team.convs, '@', 'gone').length)
  assert.deepEqual(L.suggest(ctx, team.convs, '@', 'he').map((x) => x.token), ['<!here>'])
  assert.deepEqual(L.suggest(ctx, team.convs, '#', 'web').map((x) => x.token), ['<#G1>'])
  assert.equal(L.suggest(ctx, team.convs, '@', '').length, 5)
})

test('two people with the same name get different labels', () => {
  const tokens = [{ label: '@Alex', token: '<@U3>' }]
  assert.equal(L.uniqueLabel(tokens, { key: 'U4', label: '@Alex', token: '<@U4>' }, ctx), '@Alex (alex2)')
  assert.equal(L.uniqueLabel(tokens, { key: 'U3', label: '@Alex', token: '<@U3>' }, ctx), '@Alex')
})

test('groups: same author within 5 minutes stays one group', () => {
  const a = { ts: '1733048000.000100', user: 'U1', botName: null, subtype: null }
  assert.equal(L.startsGroup(null, a), true)
  assert.equal(L.startsGroup(a, { ...a, ts: '1733048200.000100' }), false)
  assert.equal(L.startsGroup(a, { ...a, ts: '1733048400.000100' }), true)
  assert.equal(L.startsGroup(a, { ...a, user: 'U2' }), true)
})

test('archive links and safe urls', () => {
  assert.equal(L.archiveUrl('https://acme.slack.com/', 'C1', '1733048000.000100'), 'https://acme.slack.com/archives/C1/p1733048000000100')
  assert.equal(L.archiveUrl('https://acme.slack.com/', 'C1', '2.000001', '1.000001'), 'https://acme.slack.com/archives/C1/p2000001?thread_ts=1.000001&cid=C1')
  assert.equal(L.archiveUrl('https://acme.slack.com', 'C1'), 'https://acme.slack.com/archives/C1')
  assert.equal(L.safeUrl('javascript:alert(1)'), false)
  assert.equal(L.safeUrl('https://x.io'), true)
})

test('people: only those without a DM, not you, not bots or deleted, only when searching', () => {
  assert.deepEqual(L.people(ctx, team.convs, ''), [])
  assert.deepEqual(L.people(ctx, team.convs, 'a').map((u) => u.id), ['U3', 'U4'])
  assert.deepEqual(L.people(ctx, team.convs, 'robin'), [], 'Robin already has a DM')
  assert.deepEqual(L.people(ctx, team.convs, 'sam'), [], 'not yourself')
})

test('preview: first line with text, names for mentions, cut', () => {
  assert.equal(L.preview('\n*Hi* <@U2>, see <https://x.io|doc>', ctx), 'Hi @Robin Vale, see doc')
  assert.equal(L.preview('```\ncode line\n```', ctx), 'code line')
  assert.equal(L.preview('x'.repeat(200), ctx, 10), 'xxxxxxxxx…')
  assert.equal(L.preview('', ctx), '')
})

test('reactions toggle yours; emoji names are one per picture', () => {
  const r = [{ name: '+1', count: 2, mine: false }, { name: 'eyes', count: 1, mine: true }]
  assert.deepEqual(L.toggleReaction(r, '+1')[0], { name: '+1', count: 3, mine: true, users: [] })
  assert.deepEqual(L.toggleReaction(r, 'eyes').map((x) => x.name), ['+1'])
  assert.deepEqual(L.toggleReaction([], 'tada'), [{ name: 'tada', count: 1, mine: true, users: [] }])
  assert.ok(L.EMOJI_NAMES.includes('+1') && !L.EMOJI_NAMES.includes('thumbsup'))
})

test('the manifest shown in Connect is the one in slack-app-manifest.json', async () => {
  const { readFile } = await import('node:fs/promises')
  const file = JSON.parse(await readFile(new URL('../slack-app-manifest.json', import.meta.url), 'utf8'))
  assert.deepEqual(L.MANIFEST, file)
  assert.deepEqual(JSON.parse(L.MANIFEST_TEXT), file)
})

test('firstUnread: the first message by someone else after the read mark', () => {
  const msgs = [
    { ts: '10.000001', user: 'U2', subtype: null },
    { ts: '11.000001', user: 'U1', subtype: null },
    { ts: '12.000001', user: 'U3', subtype: 'channel_join' },
    { ts: '13.000001', user: 'U3', subtype: null }
  ]
  assert.equal(L.firstUnread(msgs, '10.000001', 'U1'), '13.000001')
  assert.equal(L.firstUnread(msgs, '9.000001', 'U1'), '10.000001')
  assert.equal(L.firstUnread(msgs, '13.000001', 'U1'), null)
  assert.equal(L.firstUnread(msgs, null, 'U1'), null)
})

test('every standard emoji name, with skin tones; built-in names are not emoji', () => {
  assert.equal(L.emoji('airplane'), '✈️')
  assert.equal(L.emoji('wave::skin-tone-3'), '👋🏼')
  assert.equal(L.emoji('+1::skin-tone-5'), '👍🏾')
  // A tone goes inside a ZWJ sequence, after the person; aliases and two-person tones work too.
  assert.equal(L.emoji('artist::skin-tone-3'), '\u{1F9D1}\u{1F3FC}\u200D\u{1F3A8}')
  assert.equal(L.emoji('thumbsup::skin-tone-4'), '👍🏽')
  assert.equal(L.emoji('couple::skin-tone-2-4'), '\u{1F469}\u{1F3FB}\u200D\u{1F91D}\u200D\u{1F468}\u{1F3FD}')
  assert.equal(L.emoji('airplane::skin-tone-3'), '✈️', 'no tone for an emoji without one')
  assert.equal(L.emoji('constructor'), null)
  assert.equal(L.emoji('toString'), null)
  assert.equal(L.emoji('not_an_emoji_name'), null)
  assert.equal(L.plain(L.inline('Safe travels, guys! :airplane: :constructor:', ctx)), 'Safe travels, guys! ✈️ :constructor:')
  assert.deepEqual(L.searchEmoji('plane').slice(0, 2), ['airplane', 'small_airplane'])
  assert.equal(L.searchEmoji('').length, 48)
})

test('who reacted: names, you, and the ones Slack did not list', () => {
  assert.equal(L.whoReacted(ctx, { name: 'raised_hands', count: 3, users: ['U2', 'U1', 'U3'] }), 'Robin Vale, you and Alex reacted with :raised_hands:')
  assert.equal(L.whoReacted(ctx, { name: '+1', count: 1, users: ['U2'] }), 'Robin Vale reacted with :+1:')
  assert.equal(L.whoReacted(ctx, { name: '+1', count: 5, users: ['U2'] }), 'Robin Vale and 4 others reacted with :+1:')
  assert.equal(L.whoReacted(ctx, { name: 'eyes', count: 2 }), '2 others reacted with :eyes:')
  const toggled = L.toggleReaction([{ name: '+1', count: 1, mine: false, users: ['U2'] }], '+1', 'U1')
  assert.deepEqual(toggled[0].users, ['U2', 'U1'])
})

test('toggleWrap: wrap, unwrap, empty selection', () => {
  assert.deepEqual(L.toggleWrap('make this bold', 5, 9, '*'), { value: 'make *this* bold', start: 6, end: 10 })
  assert.deepEqual(L.toggleWrap('make *this* bold', 6, 10, '*'), { value: 'make this bold', start: 5, end: 9 })
  assert.deepEqual(L.toggleWrap('make *this* bold', 5, 11, '*'), { value: 'make this bold', start: 5, end: 9 })
  assert.deepEqual(L.toggleWrap('ab', 1, 1, '_'), { value: 'a__b', start: 2, end: 2 })
})

test('links: a URL Slack can use, and the token that keeps it on its word', () => {
  assert.equal(L.cleanUrl('www.acme.io/x'), 'https://www.acme.io/x')
  assert.equal(L.cleanUrl('https://a.io/?q=a|b'), 'https://a.io/?q=a%7Cb')
  assert.equal(L.cleanUrl('javascript:alert(1)'), null)
  assert.equal(L.cleanUrl('has space'), null)
  const text = 'see the doc and the doc'
  const t = L.linkToken('see the doc and the ', 'doc', 'https://a.io')
  assert.equal(L.encode(text, [t]), 'see the doc and the <https://a.io|doc>')
  assert.equal(L.encode('a <b> link', [L.linkToken('a ', '<b>', 'https://a.io')]), 'a <https://a.io|&lt;b&gt;> link')
})

test('standsAlone: a link label must be whole words', () => {
  assert.equal(L.standsAlone('see ', 'doc', ' now'), true)
  assert.equal(L.standsAlone('see ', 'doc', 's now'), false)
  assert.equal(L.standsAlone('see @', 'doc', ''), false)
  assert.equal(L.standsAlone('', 'doc', ''), true)
})

test('sections: most recent first (newest message seen, else Slack\'s changed time), then the name', () => {
  const convs = [
    { id: 'C1', kind: 'channel', name: 'alpha', userId: null, updated: 100 },
    { id: 'C2', kind: 'channel', name: 'beta', userId: null, updated: 50 },
    { id: 'C3', kind: 'channel', name: 'gamma', userId: null },
    { id: 'D1', kind: 'dm', name: '', userId: 'U2', updated: 10 },
    { id: 'D3', kind: 'dm', name: '', userId: 'U3' }
  ]
  const out = L.sections(ctx, convs, '', { C2: '200.000001', D3: '300.000001' })
  assert.deepEqual(out.channels.map((x) => x.conv.id), ['C2', 'C1', 'C3'])
  assert.deepEqual(out.dms.map((x) => x.conv.id), ['D3', 'D1'])
})

test('emoji you use most (Slack names)', async () => {
  const { countEmoji, addUsage, topEmoji } = await import('../panel/logic.js')
  assert.deepEqual(countEmoji('done :tada: :tada: 🙏 :not-an-emoji: :wave::skin-tone-3:'), { tada: 2, wave: 1, pray: 1 })
  // One emoji, one name: synonyms, the character and its skin tones count together.
  assert.deepEqual(countEmoji(':+1: :thumbsup: 👍 👍🏽 :+1::skin-tone-4:'), { '+1': 5 })
  // Symbols that draw as text are not emoji.
  assert.deepEqual(countEmoji('© 2026 Acme™'), {})
  const u = addUsage(addUsage({}, { tada: 2, pray: 1 }, 1), { pray: 1, fire: 1 }, 2)
  assert.deepEqual(topEmoji(u, 2), ['pray', 'tada'])
})

test('frequently used: fire, +1, check, 100, pray always first; counted ones only with room', async () => {
  const { frequentEmoji, addUsage, emoji } = await import('../panel/logic.js')
  const pinned = ['fire', '+1', 'white_check_mark', '100', 'pray']
  for (const n of pinned) assert.ok(emoji(n), n)
  assert.deepEqual(frequentEmoji({}), pinned)
  const u = addUsage({}, { tada: 9, eyes: 5, fire: 20 })
  // The row keeps its five: the counted ones do not push a pinned one out.
  assert.deepEqual(frequentEmoji(u), pinned)
  // A longer row: the most used after the pinned ones, without repeats.
  assert.deepEqual(frequentEmoji(u, 7), [...pinned, 'tada', 'eyes'])
})
