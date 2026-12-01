// The rich message box: what you type shows as it will look in Slack (bold, italic, strike, code,
// links, mention pills), and turns into Slack text (mrkdwn) when sent. DOM only; no innerHTML from
// outside: paste and drop insert plain text, and drafts are rebuilt from Slack text.
import { cleanUrl, escapeSlack, parse } from './logic.js'

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A mention pill: one unit to the caret and to Backspace, sent as its Slack token. */
function chipNode(label, token, me) {
  const span = document.createElement('span')
  span.className = `mention chip${me ? ' me' : ''}`
  span.contentEditable = 'false'
  span.dataset.token = token
  span.textContent = label
  return span
}

function inlineNodes(nodes) {
  const out = []
  for (const n of nodes) {
    if (n.t === 'text') out.push(document.createTextNode(n.v))
    else if (n.t === 'b' || n.t === 'i' || n.t === 's') {
      const el = document.createElement(n.t)
      el.append(...inlineNodes(n.children))
      out.push(el)
    } else if (n.t === 'code') {
      const el = document.createElement('code')
      el.textContent = n.v
      out.push(el)
    } else if (n.t === 'link') {
      const url = cleanUrl(n.url)
      if (!url) {
        out.push(document.createTextNode(n.label))
        continue
      }
      const a = document.createElement('a')
      a.href = url
      a.textContent = n.label
      out.push(a)
    } else if (n.t === 'user') out.push(chipNode(n.label, `<@${n.id}>`, n.me))
    else if (n.t === 'channel') out.push(chipNode(n.label, `<#${n.id}>`, false))
    else if (n.t === 'special' && n.token) out.push(chipNode(n.label, n.token, n.me))
    else out.push(document.createTextNode(n.label ?? n.v ?? ''))
  }
  return out
}

/** Slack text (a draft, or a message to edit) as the box's content. */
export function buildRich(text, ctx) {
  const out = []
  const line = () => out.length && out.push(document.createElement('br'))
  for (const b of parse(text, ctx)) {
    if (b.t === 'pre') {
      line()
      out.push(document.createTextNode('```'))
      for (const l of b.v.split('\n')) {
        out.push(document.createElement('br'))
        out.push(document.createTextNode(l))
      }
      out.push(document.createElement('br'), document.createTextNode('```'))
      continue
    }
    for (const l of b.lines) {
      line()
      if (b.t === 'quote') out.push(document.createTextNode('> '))
      out.push(...inlineNodes(l))
    }
  }
  return out
}

const MARK = { b: '*', strong: '*', i: '_', em: '_', s: '~', strike: '~', del: '~' }

/** Spaces stay outside a mark: Slack shows *word* bold, not "*word *". */
function wrap(mark, inner) {
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)
  return core ? `${lead}${mark}${core}${mark}${trail}` : inner
}

function styleMarks(el) {
  const st = el.style ?? {}
  const marks = []
  if (st.fontWeight === 'bold' || Number(st.fontWeight) >= 600) marks.push('*')
  if (st.fontStyle === 'italic') marks.push('_')
  if (String(st.textDecoration ?? st.textDecorationLine ?? '').includes('line-through')) marks.push('~')
  return marks
}

function ser(node, open) {
  if (node.nodeType === 3) return escapeSlack(node.data.replace(/ /g, ' ').replace(/​/g, ''))
  if (node.nodeType !== 1) return ''
  const el = node
  if (el.dataset?.token) return el.dataset.token
  const tag = el.tagName.toLowerCase()
  if (tag === 'br') return '\n'
  if (tag === 'code') return wrap('`', escapeSlack(el.textContent.replace(/ /g, ' ')))
  if (tag === 'a') {
    const url = cleanUrl(el.getAttribute('href'))
    const label = el.textContent.replace(/ /g, ' ')
    return url ? `<${url}|${escapeSlack(label || url)}>` : escapeSlack(label)
  }
  const marks = [MARK[tag], ...styleMarks(el)].filter((m) => m && !open.has(m))
  const inner = [...el.childNodes].map((c) => ser(c, new Set([...open, ...marks]))).join('')
  let out = marks.reduce((acc, m) => wrap(m, acc), inner)
  // A block (Chrome makes a <div> per line in some cases) starts a new line.
  if ((tag === 'div' || tag === 'p') && el.previousSibling) out = '\n' + out
  return out
}

/** The box's content as Slack text, ready to send. */
export function serializeRich(el) {
  return [...el.childNodes]
    .map((c) => ser(c, new Set()))
    .join('')
    .replace(/\n$/, '')
}

/** The text node and offset of a collapsed caret inside `el` (not in code), for the @ / # picker. */
export function caretText(el) {
  const sel = document.getSelection()
  if (!sel?.rangeCount) return null
  const r = sel.getRangeAt(0)
  if (!r.collapsed || r.startContainer.nodeType !== 3 || !el.contains(r.startContainer)) return null
  if (r.startContainer.parentElement?.closest('code')) return null
  return { node: r.startContainer, offset: r.startOffset }
}

/** Replaces `node`'s text from `start` to the caret with a mention pill and a space. */
export function insertChip(node, start, end, label, token) {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  range.deleteContents()
  const chip = chipNode(label, token, false)
  const space = document.createTextNode(' ')
  range.insertNode(space)
  range.insertNode(chip)
  const sel = document.getSelection()
  const after = document.createRange()
  after.setStart(space, 1)
  after.collapse(true)
  sel.removeAllRanges()
  sel.addRange(after)
}

/** Inserts plain text at the caret, undoable. */
export function insertPlain(text) {
  if (!document.execCommand('insertText', false, text)) {
    const sel = document.getSelection()
    if (!sel?.rangeCount) return
    const r = sel.getRangeAt(0)
    r.deleteContents()
    r.insertNode(document.createTextNode(text))
    r.collapse(false)
  }
}

/** Code on the selection, or off when the caret is inside code; undoable. */
export function toggleCode(el) {
  const sel = document.getSelection()
  if (!sel?.rangeCount) return
  const r = sel.getRangeAt(0)
  const inside = (r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer)?.closest('code')
  if (inside && el.contains(inside)) {
    const all = document.createRange()
    all.selectNode(inside)
    sel.removeAllRanges()
    sel.addRange(all)
    document.execCommand('insertText', false, inside.textContent)
    return
  }
  const text = r.toString()
  document.execCommand('insertHTML', false, `<code>${esc(text || '​')}</code>${text ? '' : ''}`)
}

/** A link on the saved selection, or the URL itself as the link when nothing is selected. */
export function insertLink(range, url) {
  const sel = document.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  if (!range.collapsed) document.execCommand('createLink', false, url)
  else document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url)}</a>&nbsp;`)
}

/** Caret at the end of `el`. */
export function caretToEnd(el) {
  el.focus()
  const r = document.createRange()
  r.selectNodeContents(el)
  r.collapse(false)
  const sel = document.getSelection()
  sel.removeAllRanges()
  sel.addRange(r)
}
