// "Copy message": one Slack message, or a whole thread, as text (who, where, when, what) and its
// files, for the clipboard. The text and the file choice are pure; the worker reads Slack and
// downloads, so tests can stand in for both.

/** The files copied with a message or a thread: at most this many, and this many bytes together. */
export const COPY_MAX_FILES = 20
export const COPY_MAX_BYTES = 100 * 1024 * 1024
/** A thread's messages copied, at most (the first ones kept). */
export const COPY_MAX_MESSAGES = 1000

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')

/** "Fri 5 Dec 2026, 14:29", in this computer's time zone, from a Slack ts. */
export function copyDate(ts: string): string {
  const d = new Date(Number(ts.split('.')[0]) * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** One message to copy: who wrote it, when, its readable text and its files' names. */
export type CopyPart = { who: string; ts: string; text: string; files: string[] }

/**
 * The text:
 *   Thread in #general · Acme (3 messages)      (a thread)
 *   Ann in #general · Acme                       (one message: this line instead)
 * then each message: its author, date, text and files, a line between messages.
 */
export function copyText(where: string, parts: CopyPart[], thread: boolean, cut = false): string {
  const one = (p: CopyPart, head: string) => {
    const lines = [head, copyDate(p.ts), '']
    if (p.text.trim()) lines.push(p.text.trim())
    if (p.files.length) lines.push(`Files: ${p.files.join(', ')}`)
    return lines.join('\n').trimEnd()
  }
  if (!thread) return `${one(parts[0], `${parts[0].who} in ${where}`)}\n`
  const count = parts.length
  const head = `Thread in ${where} (${count} message${count === 1 ? '' : 's'}${cut ? '; longer in Slack, the rest left out' : ''})`
  return `${head}\n\n${parts.map((p) => one(p, p.who)).join('\n\n----------\n\n')}\n`
}

/** The .txt beside the files: "<where> <yyyy-mm-dd hh.mm> thread.txt" (or "message.txt"). */
export function textFileName(where: string, ts: string, thread: boolean): string {
  const d = new Date(Number(ts.split('.')[0]) * 1000)
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`
  return `${where.replace(/^#/, '').slice(0, 100) || 'Slack'} ${stamp} ${thread ? 'thread' : 'message'}.txt`
}

/** A file one of the messages carries: where to download it, its name and size (0 = not known). */
export type WantedFile = { url: string; name: string; size: number; ts: string; html?: boolean }

/**
 * Which files go (`take`, in order) and which only by name (`skipped`: over a limit). Each file
 * once (a file shared again in the thread is the same file); the newest messages' first, so they
 * fit the limits.
 */
export function pickFiles(files: WantedFile[], limits = { maxFiles: COPY_MAX_FILES, maxBytes: COPY_MAX_BYTES }): { take: WantedFile[]; skipped: WantedFile[] } {
  const seen = new Set<string>()
  const take: WantedFile[] = []
  const skipped: WantedFile[] = []
  let bytes = 0
  for (const f of [...files].reverse()) {
    if (seen.has(f.url)) continue
    seen.add(f.url)
    if (take.length >= limits.maxFiles || f.size > limits.maxBytes || bytes + f.size > limits.maxBytes) skipped.push(f)
    else {
      bytes += f.size
      take.push(f)
    }
  }
  // Back in the thread's order on the clipboard.
  return { take: take.reverse(), skipped: skipped.reverse() }
}
