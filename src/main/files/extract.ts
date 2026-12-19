// Text from common formats: txt/md/csv read directly, doc/docx/rtf via macOS textutil (fixed
// binary, fixed arguments, no shell), pdf via pdfjs-dist. Output is untrusted data.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

export const TEXT_EXTS = ['.txt', '.md', '.markdown', '.csv', '.log']
export const TEXTUTIL_EXTS = ['.doc', '.docx', '.rtf', '.odt']
export const READABLE_EXTS = [...TEXT_EXTS, ...TEXTUTIL_EXTS, '.pdf']
const MAX_PDF_PAGES = 200

function textutil(file: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/textutil',
      ['-convert', 'txt', '-stdout', file],
      { signal, timeout: 20_000, maxBuffer: 50 * 1024 * 1024 },
      (err, stdout) => (err ? reject(new Error('Could not read the document')) : resolve(stdout))
    )
  })
}

async function pdfText(file: string, signal: AbortSignal): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const data = new Uint8Array(await readFile(file, { signal }))
  const task = getDocument({ data, useSystemFonts: false, verbosity: 0 })
  const doc = await task.promise
  try {
    const pages: string[] = []
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PDF_PAGES); i++) {
      if (signal.aborted) throw new Error('Stopped')
      const content = await (await doc.getPage(i)).getTextContent()
      pages.push(content.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : '')).join(''))
    }
    return pages.join('\n\n')
  } finally {
    await task.destroy()
  }
}

/** Full text of a supported file (caller has already checked path policy and size). */
export async function extractText(file: string, signal: AbortSignal): Promise<string> {
  const ext = extname(file).toLowerCase()
  if (TEXT_EXTS.includes(ext)) return readFile(file, { encoding: 'utf8', signal })
  if (TEXTUTIL_EXTS.includes(ext)) return textutil(file, signal)
  if (ext === '.pdf') return pdfText(file, signal)
  throw new Error(`Eva cannot read ${ext || 'this kind of'} files yet`)
}

/**
 * Only the relevant part goes to Claude: with a query, the paragraphs that mention its words
 * (in order, up to the limit); without one, the start of the text.
 */
export function excerpt(text: string, query: string | undefined, max: number): { excerpt: string; truncated: boolean } {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const words = (query ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3)
  if (words.length > 0) {
    const paragraphs = clean.split(/\n\s*\n/)
    const hits = paragraphs.filter((p) => words.some((w) => p.toLowerCase().includes(w)))
    if (hits.length > 0) {
      const joined = hits.join('\n\n')
      return { excerpt: joined.slice(0, max), truncated: joined.length > max || hits.length < paragraphs.length }
    }
  }
  return { excerpt: clean.slice(0, max), truncated: clean.length > max }
}
