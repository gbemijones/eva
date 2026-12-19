// Google Docs (brief sections 7 and 8): create new Docs and edit existing ones. A new Doc is
// saved only after the owner approves the full draft, and it never replaces an existing doc.
// An edit is a Write: the card shows every change in context, and it applies only to the exact
// revision Eva read (Google refuses it if the doc changed since). Drive version history keeps
// the old text; the audit log records the revision edited. No sharing tool exists.
import type { docs_v1 } from 'googleapis'
import { z } from 'zod'
import type { ToolDef } from '../security/gateway'

export type DocsDeps = {
  docs(): docs_v1.Docs
  guard<T>(fn: () => Promise<T>): Promise<T>
}

const MAX_CONTENT = 100_000
const CONTEXT = 40
export const docLink = (id: string): string => `https://docs.google.com/document/d/${id}/edit`

/**
 * Markdown to Docs requests, inserted at index 1: "#" headings, "-"/"*" and "1." lists.
 * Inline markers (**, *, `) are dropped.
 */
export function markdownToDocs(md: string): { text: string; requests: docs_v1.Schema$Request[] } {
  const styles: docs_v1.Schema$Request[] = []
  let text = ''
  for (const raw of md.replace(/\r\n?/g, '\n').trim().split('\n')) {
    let line = raw
    let heading: string | null = null
    let bullet: string | null = null
    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    const b = /^\s*[-*]\s+(.*)$/.exec(line)
    const n = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (h) [heading, line] = [`HEADING_${h[1]!.length}`, h[2]!]
    else if (b) [bullet, line] = ['BULLET_DISC_CIRCLE_SQUARE', b[1]!]
    else if (n) [bullet, line] = ['NUMBERED_DECIMAL_ALPHA_ROMAN', n[1]!]
    line = line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|\W)\*(.+?)\*(?=\W|$)/g, '$1$2').replace(/`([^`]+)`/g, '$1')
    const range = { startIndex: 1 + text.length, endIndex: 1 + text.length + line.length + 1 }
    if (heading) styles.push({ updateParagraphStyle: { range, paragraphStyle: { namedStyleType: heading }, fields: 'namedStyleType' } })
    if (bullet) styles.push({ createParagraphBullets: { range, bulletPreset: bullet } })
    text += line + '\n'
  }
  return { text, requests: [{ insertText: { location: { index: 1 }, text } }, ...styles] }
}

/** Plain text of a doc's body, with the doc index of every character. */
export type Snapshot = { title: string; revisionId: string; text: string; index: number[] }
export function snapshotOf(doc: docs_v1.Schema$Document): Snapshot {
  let text = ''
  const index: number[] = []
  const walk = (content: docs_v1.Schema$StructuralElement[] | undefined): void => {
    for (const el of content ?? []) {
      for (const pe of el.paragraph?.elements ?? []) {
        const run = pe.textRun?.content
        if (!run || pe.startIndex == null) continue
        for (let i = 0; i < run.length; i++) index.push(pe.startIndex + i)
        text += run
      }
      for (const row of el.table?.tableRows ?? []) for (const cell of row.tableCells ?? []) walk(cell.content)
    }
  }
  walk(doc.body?.content)
  return { title: doc.title ?? '(untitled)', revisionId: doc.revisionId ?? '', text, index }
}

type Edit = { find: string; replace: string }
type Located = Edit & { at: number; start: number; end: number }

/** Each find must occur exactly once, in one continuous stretch of the doc, without overlaps. */
export function locate(s: Snapshot, edits: Edit[]): Located[] | string {
  const out: Located[] = []
  for (const e of edits) {
    const at = s.text.indexOf(e.find)
    if (at < 0) return `Not found in the doc: "${e.find.slice(0, 60)}"`
    if (s.text.indexOf(e.find, at + 1) >= 0) return `Appears more than once; include more surrounding words: "${e.find.slice(0, 60)}"`
    if (at + e.find.length === s.text.length) return 'The end of a doc cannot be replaced; use append'
    const start = s.index[at]!
    const end = s.index[at + e.find.length - 1]! + 1
    if (end - start !== e.find.length) return `Spans a table or other element; edit smaller pieces: "${e.find.slice(0, 60)}"`
    out.push({ ...e, at, start, end })
  }
  const sorted = [...out].sort((a, b) => a.start - b.start)
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.start < sorted[i - 1]!.end) return 'Two edits overlap; combine them'
  return out
}

export function docsTools(d: DocsDeps): { tools: ToolDef<never>[]; snapshot(id: string): Promise<void> } {
  const snaps = new Map<string, Snapshot>()

  /** Called when a Google Doc is read, so an edit can be shown and pinned to that revision. */
  async function snapshot(id: string): Promise<void> {
    const r = await d.guard(() => d.docs().documents.get({ documentId: id }))
    snaps.set(id, snapshotOf(r.data))
  }

  const CreateArgs = z
    .object({
      title: z.string().trim().min(1).max(120).refine((t) => !/[\r\n]/.test(t), 'one line'),
      content: z.string().trim().min(1).max(MAX_CONTENT).describe('The full document in Markdown (# headings, - lists)')
    })
    .strict()
  const create: ToolDef<z.infer<typeof CreateArgs>> = {
    name: 'create_google_doc',
    description: 'Create a new Google Doc in My Drive. The user sees the full draft and must approve first. Never changes an existing doc.',
    category: 'prepare',
    input: CreateArgs,
    describe: (a) => `Create a new Google Doc "${a.title}"`,
    preview: (a) => a.content,
    auditSummary: () => 'Create a new Google Doc',
    isSensitive: () => true, // brief: created only after the owner approves the draft
    run: async (a) => {
      const api = d.docs()
      const doc = await d.guard(() => api.documents.create({ requestBody: { title: a.title } }))
      const id = doc.data.documentId!
      try {
        await d.guard(() => api.documents.batchUpdate({ documentId: id, requestBody: { requests: markdownToDocs(a.content).requests } }))
      } catch (err) {
        throw new Error(`The doc "${a.title}" was created but its text could not be added (${(err as Error).message}). It is empty: ${docLink(id)}`)
      }
      return { created: true, title: a.title, link: docLink(id) }
    }
  }

  const EditArgs = z
    .object({
      id: z.string().regex(/^[\w-]{10,100}$/, 'Google Doc id'),
      edits: z
        .array(
          z
            .object({ find: z.string().min(1).max(5000).describe('Exact text in the doc, unique'), replace: z.string().max(MAX_CONTENT).describe('New text; empty to delete') })
            .strict()
        )
        .max(20)
        .optional(),
      append: z.string().min(1).max(MAX_CONTENT).optional().describe('Text added at the end of the doc')
    })
    .strict()
    .refine((a) => (a.edits?.length ?? 0) > 0 || Boolean(a.append), 'No change given')
  type EditArgs = z.infer<typeof EditArgs>
  const edit: ToolDef<EditArgs> = {
    name: 'edit_google_doc',
    description:
      'Edit an existing Google Doc the user read this session (read_drive_file): replace exact unique passages and/or append text. The user approves the exact changes. Drive version history keeps the old text.',
    category: 'write',
    input: EditArgs,
    check: (a) => {
      const s = snaps.get(a.id)
      if (!s) return 'Read the doc first with read_drive_file, so the change can be shown exactly.'
      const r = locate(s, a.edits ?? [])
      return typeof r === 'string' ? r : null
    },
    describe: (a) => {
      const n = a.edits?.length ?? 0
      const what = [n ? `${n} change${n === 1 ? '' : 's'}` : '', a.append ? 'text added at the end' : ''].filter(Boolean).join(' and ')
      return `Edit Google Doc "${snaps.get(a.id)!.title}": ${what}`
    },
    preview: (a) => {
      const s = snaps.get(a.id)!
      const parts = (locate(s, a.edits ?? []) as Located[]).map((e) => {
        const before = s.text.slice(Math.max(0, e.at - CONTEXT), e.at)
        const after = s.text.slice(e.at + e.find.length, e.at + e.find.length + CONTEXT)
        return `Before: …${before}[${e.find}]${after}…\nAfter:  …${before}[${e.replace}]${after}…`
      })
      if (a.append) parts.push(`Add at the end:\n${a.append}`)
      return parts.join('\n\n')
    },
    auditSummary: (a) => `Edit Google Doc ${a.id} at revision ${snaps.get(a.id)!.revisionId}`,
    run: async (a) => {
      const s = snaps.get(a.id)
      if (!s) throw new Error('Read the doc first with read_drive_file.')
      const located = locate(s, a.edits ?? [])
      if (typeof located === 'string') throw new Error(located)
      const requests: docs_v1.Schema$Request[] = []
      if (a.append) requests.push({ insertText: { endOfSegmentLocation: {}, text: `\n${a.append}` } })
      // Back to front, so earlier indexes stay valid.
      for (const e of [...located].sort((x, y) => y.start - x.start)) {
        requests.push({ deleteContentRange: { range: { startIndex: e.start, endIndex: e.end } } })
        if (e.replace) requests.push({ insertText: { location: { index: e.start }, text: e.replace } })
      }
      snaps.delete(a.id) // the next edit needs a fresh read
      let r
      try {
        r = await d.guard(() => d.docs().documents.batchUpdate({ documentId: a.id, requestBody: { requests, writeControl: { requiredRevisionId: s.revisionId } } }))
      } catch (err) {
        if (/revision/i.test((err as Error).message)) throw new Error('The doc changed since Eva read it. Nothing was edited; read it again.')
        throw err
      }
      return { edited: true, title: s.title, editedRevision: s.revisionId, newRevision: r.data.writeControl?.requiredRevisionId, link: docLink(a.id), note: 'Older text is in File > Version history.' }
    }
  }

  return { tools: [create, edit] as unknown as ToolDef<never>[], snapshot }
}
