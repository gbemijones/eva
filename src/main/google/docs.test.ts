import { describe, expect, it } from 'vitest'
import type { docs_v1 } from 'googleapis'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { docsTools, locate, markdownToDocs, snapshotOf } from './docs'

const signal = new AbortController().signal
const TEXT = { channel: 'text' as const, verified: null }
const ID = 'doc000000001'

// "Intro\n" at 1, "Budget is 5k. Due Friday.\n" at 7, then a table cell "Cell\n" at 40.
const DOC: docs_v1.Schema$Document = {
  title: 'Plan',
  revisionId: 'rev-1',
  body: {
    content: [
      { paragraph: { elements: [{ startIndex: 1, textRun: { content: 'Intro\n' } }] } },
      { paragraph: { elements: [{ startIndex: 7, textRun: { content: 'Budget is 5k. ' } }, { startIndex: 21, textRun: { content: 'Due Friday.\n' } }] } },
      { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ startIndex: 40, textRun: { content: 'Cell\n' } }] } }] }] }] } }
    ]
  }
}

function setup(updateError?: Error) {
  const calls: Array<{ requests: docs_v1.Schema$Request[]; writeControl?: unknown }> = []
  const api = {
    documents: {
      get: async () => ({ data: DOC }),
      create: async (p: { requestBody: { title: string } }) => ({ data: { documentId: 'new000000001', title: p.requestBody.title } }),
      batchUpdate: async (p: { requestBody: { requests: docs_v1.Schema$Request[]; writeControl?: unknown } }) => {
        if (updateError) throw updateError
        calls.push(p.requestBody)
        return { data: { writeControl: { requiredRevisionId: 'rev-2' } } }
      }
    }
  } as unknown as docs_v1.Docs
  const g = docsTools({ docs: () => api, guard: (fn) => fn() })
  const gw = new Gateway(g.tools, new AuditLog(null), Date.now, 60_000)
  const run = (name: string, args: unknown) => (g.tools.find((t) => t.name === name) as unknown as ToolDef<unknown>).run(args, signal)
  return { g, gw, run, calls }
}

describe('google docs', () => {
  it('turns Markdown headings and lists into Docs styles', () => {
    const m = markdownToDocs('# Title\n\nSome **bold** text\n- one\n1. first')
    expect(m.text).toBe('Title\n\nSome bold text\none\nfirst\n')
    expect(m.requests.slice(1)).toEqual([
      { updateParagraphStyle: { range: { startIndex: 1, endIndex: 7 }, paragraphStyle: { namedStyleType: 'HEADING_1' }, fields: 'namedStyleType' } },
      { createParagraphBullets: { range: { startIndex: 23, endIndex: 27 }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } },
      { createParagraphBullets: { range: { startIndex: 27, endIndex: 33 }, bulletPreset: 'NUMBERED_DECIMAL_ALPHA_ROMAN' } }
    ])
  })

  it('maps text to doc indexes and refuses unclear edits', () => {
    const s = snapshotOf(DOC)
    expect(s.text).toBe('Intro\nBudget is 5k. Due Friday.\nCell\n')
    expect(locate(s, [{ find: '5k', replace: '6k' }])).toMatchObject([{ start: 17, end: 19 }])
    expect(locate(s, [{ find: 'Due', replace: 'x' }])).toMatchObject([{ start: 21 }]) // second run
    expect(locate(s, [{ find: 'Nope', replace: 'x' }])).toContain('Not found')
    expect(locate(s, [{ find: 'e', replace: 'x' }])).toContain('more than once')
    expect(locate(s, [{ find: 'Friday.\nCell', replace: 'x' }])).toContain('table')
    expect(locate(s, [{ find: 'Budget is', replace: 'a' }, { find: 'is 5k', replace: 'b' }])).toContain('overlap')
  })

  it('create needs approval of the full draft and never touches an existing doc', async () => {
    const t = setup()
    const r = t.gw.review('create_google_doc', { title: 'Summary', content: '# Summary\nText' }, TEXT)
    expect(r.kind).toBe('confirm')
    if (r.kind === 'confirm') expect(r.approval.preview).toBe('# Summary\nText')
    expect(await t.run('create_google_doc', { title: 'Summary', content: '# Summary\nText' })).toEqual({ created: true, title: 'Summary', link: 'https://docs.google.com/document/d/new000000001/edit' })
  })

  it('edit is a Write pinned to the revision read, shown in context, applied back to front', async () => {
    const t = setup()
    const args = { id: ID, edits: [{ find: '5k', replace: '6k' }, { find: 'Intro', replace: 'Overview' }], append: 'Next steps' }
    expect(t.gw.review('edit_google_doc', args, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('read_drive_file') })
    await t.g.snapshot(ID)
    const r = t.gw.review('edit_google_doc', args, TEXT)
    expect(r.kind).toBe('confirm')
    if (r.kind === 'confirm') {
      expect(r.approval.summary).toBe('Edit Google Doc "Plan": 2 changes and text added at the end')
      expect(r.approval.preview).toContain('Before: …Intro\nBudget is [5k]. Due Friday.\nCell\n…\nAfter:  …Intro\nBudget is [6k]. Due Friday.\nCell\n…')
    }
    expect(await t.run('edit_google_doc', args)).toMatchObject({ edited: true, editedRevision: 'rev-1', newRevision: 'rev-2' })
    expect(t.calls[0]!.writeControl).toEqual({ requiredRevisionId: 'rev-1' })
    expect(t.calls[0]!.requests).toEqual([
      { insertText: { endOfSegmentLocation: {}, text: '\nNext steps' } },
      { deleteContentRange: { range: { startIndex: 17, endIndex: 19 } } },
      { insertText: { location: { index: 17 }, text: '6k' } },
      { deleteContentRange: { range: { startIndex: 1, endIndex: 6 } } },
      { insertText: { location: { index: 1 }, text: 'Overview' } }
    ])
    expect(t.gw.review('edit_google_doc', args, TEXT).kind).toBe('reject') // needs a fresh read
  })

  it('a doc changed since it was read is not edited', async () => {
    const t = setup(new Error('The required revision ID does not match the latest revision'))
    await t.g.snapshot(ID)
    await expect(t.run('edit_google_doc', { id: ID, append: 'x' })).rejects.toThrow('changed since Eva read it')
  })
})
