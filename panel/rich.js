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
        // A link the box cannot edit (tel:, slack://): kept whole, as a pill sent back unchanged.
        out.push(chipNode(n.label, `<${escapeSlack(n.url)}|${escapeSlack(n.label)}>`, false))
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
  // A new line after text; a quote is its own block, so nothing is needed around it.
  const line = () => out.length && out[out.length - 1].nodeName !== 'BLOCKQUOTE' && out.push(document.createElement('br'))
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
    if (b.t === 'quote') {
      // Shown with the grey bar, as Slack shows it; sent back as "> " lines.
      const quote = document.createElement('blockquote')
      b.lines.forEach((l, i) => {
        if (i) quote.append(document.createElement('br'))
        quote.append(...inlineNodes(l))
      })
      out.push(quote)
      continue
    }
    for (const l of b.lines) {
      line()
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
  // Control characters never come from typing; dropping them keeps the block marker unforgeable.
  if (node.nodeType === 3) return escapeSlack(node.data.replace(/\u00a0/g, ' ').replace(/[\u200b\u0000-\u0008\u000b-\u001f]/g, ''))
  if (node.nodeType !== 1) return ''
  const el = node
  if (el.dataset?.token) return el.dataset.token
  const tag = el.tagName.toLowerCase()
  if (tag === 'br') return '\n'
  if (tag === 'code') return wrap('`', escapeSlack(el.textContent.replace(/\u00a0/g, ' ').replace(/\u200b/g, '')))
  if (tag === 'a') {
    const url = cleanUrl(el.getAttribute('href'))
    const label = el.textContent.replace(/\u00a0/g, ' ').replace(/\u200b/g, '')
    return url ? `<${url}|${escapeSlack(label || url)}>` : escapeSlack(label)
  }
  const marks = [...new Set([MARK[tag], ...styleMarks(el)])].filter((m) => m && !open.has(m))
  const inner = [...el.childNodes].map((c) => ser(c, new Set([...open, ...marks]))).join('')
  let out = marks.reduce((acc, m) => wrap(m, acc), inner)
  if (tag === 'blockquote')
    out = lines(out)
      .replace(/\n$/, '')
      .split('\n')
      .map((l) => '&gt; ' + l)
      .join('\n')
  // A block (a quote, or the <div> Chrome makes per line) stands on its own lines: marked here,
  // turned into exactly one line break at each edge by serializeRich.
  if (tag === 'div' || tag === 'p' || tag === 'blockquote') out = BLOCK + out + BLOCK
  return out
}

const BLOCK = '\u0001'

/** The box's content as Slack text, ready to send. */
/** Block markers to line breaks: one per block edge, none at the very start or end. */
function lines(text) {
  return text
    .replace(/\u200b/g, '')
    .replace(/^\u0001+|\u0001+$/g, '')
    .replace(/\n?\u0001+\n?/g, '\n')
}

export function serializeRich(el) {
  return lines([...el.childNodes].map((c) => ser(c, new Set())).join('')).replace(/\n$/, '')
}

/** Quote on the current paragraph, or off when the caret is in a quote. */
export function toggleQuote(el) {
  const sel = document.getSelection()
  const at = sel?.rangeCount ? sel.getRangeAt(0).startContainer : null
  const inside = (at?.nodeType === 3 ? at.parentElement : at)?.closest('blockquote')
  document.execCommand('formatBlock', false, inside && el.contains(inside) ? 'div' : 'blockquote')
}

/**
 * Shift/Option+Enter on an empty last line of a quote leaves the quote, as in Slack. Answers true
 * when it did.
 */
export function leaveQuote(el) {
  const sel = document.getSelection()
  if (!sel?.rangeCount || !sel.isCollapsed) return false
  const r = sel.getRangeAt(0)
  const quote = (r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer)?.closest('blockquote')
  if (!quote || !el.contains(quote)) return false
  const tail = document.createRange()
  tail.setStart(r.startContainer, r.startOffset)
  tail.setEnd(quote, quote.childNodes.length)
  if (tail.toString().trim() !== '') return false
  const last = quote.lastChild
  const prevLineEmpty = last?.nodeName === 'BR' && (!last.previousSibling || last.previousSibling.nodeName === 'BR')
  if (!prevLineEmpty && quote.textContent.trim() !== '') return false
  if (last?.nodeName === 'BR') last.remove()
  const line = document.createElement('div')
  line.append(document.createElement('br'))
  quote.after(line)
  const into = document.createRange()
  into.setStart(line, 0)
  into.collapse(true)
  sel.removeAllRanges()
  sel.addRange(into)
  return true
}

/** Puts `slackText` as a quote at the end of the box, with an empty line under it for the reply. */
export function appendQuote(el, slackText, ctx) {
  const quoted = String(slackText)
    .split('\n')
    .map((l) => '&gt; ' + l)
    .join('\n')
  const nodes = buildRich(quoted, ctx)
  const line = document.createElement('div')
  line.append(document.createElement('br'))
  el.append(...nodes, line)
  el.focus()
  const into = document.createRange()
  into.setStart(line, 0)
  into.collapse(true)
  const sel = document.getSelection()
  sel.removeAllRanges()
  sel.addRange(into)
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

/** Replaces `node`'s text from `start` to the caret with a mention pill and a space; undoable. */
export function insertChip(node, start, end, label, token) {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const sel = document.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  const html = `<span class="mention chip" contenteditable="false" data-token="${esc(token)}">${esc(label)}</span>&nbsp;`
  if (!document.execCommand('insertHTML', false, html)) {
    range.deleteContents()
    const space = document.createTextNode('\u00a0')
    range.insertNode(space)
    range.insertNode(chipNode(label, token, false))
    const after = document.createRange()
    after.setStart(space, 1)
    after.collapse(true)
    sel.removeAllRanges()
    sel.addRange(after)
  }
}

/**
 * A selection that starts or ends inside a word grows to the whole word: Slack shows *bold* only
 * on whole words, so the box must not show what Slack will not.
 */
export function wholeWords(el) {
  const sel = document.getSelection()
  if (!sel?.rangeCount || sel.isCollapsed) return
  const r = sel.getRangeAt(0)
  if (!el.contains(r.commonAncestorContainer)) return
  const word = /[\p{L}\p{N}_]/u
  if (r.startContainer.nodeType === 3) {
    let i = r.startOffset
    while (i > 0 && word.test(r.startContainer.data[i - 1])) i--
    r.setStart(r.startContainer, i)
  }
  if (r.endContainer.nodeType === 3) {
    let i = r.endOffset
    while (i < r.endContainer.data.length && word.test(r.endContainer.data[i])) i++
    r.setEnd(r.endContainer, i)
  }
  sel.removeAllRanges()
  sel.addRange(r)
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
  document.execCommand('insertHTML', false, `<code>${esc(text || '\u200b')}</code>`)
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
