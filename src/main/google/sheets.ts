// Google Sheets (brief section 7): read, create new sheets, update cells and append rows.
// Every change to an existing sheet is a Write whose card shows the sheet, tab, exact cells and
// before and after values. Values are written RAW, so text starting with "=" stays text and can
// never become a formula. No tool deletes sheets, tabs, rows or columns.
import type { sheets_v4 } from 'googleapis'
import { z } from 'zod'
import type { ToolDef } from '../security/gateway'
import type { DriveAccess } from './drive'

export type SheetsDeps = {
  sheets(): sheets_v4.Sheets
  guard<T>(fn: () => Promise<T>): Promise<T>
  /** Drive's rule for opening a file: found by search (sensitivity applies) or named by the owner. */
  access: DriveAccess
}

const MAX_SNAPSHOT_CELLS = 50_000
const MAX_RETURN_CHARS = 20_000
export const sheetLink = (id: string): string => `https://docs.google.com/spreadsheets/d/${id}/edit`

export const quoteTab = (tab: string): string => `'${tab.replace(/'/g, "''")}'`

/** Column letters to a 0-based index and back. */
export const colIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
export const colLetters = (i: number): string => (i < 26 ? '' : colLetters(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26))

/** "A1:D20" (after any "Tab!") to 0-based bounds; a single cell is a 1x1 range. */
export function parseRange(a1: string): { r0: number; c0: number; r1: number; c1: number } | null {
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(a1.slice(a1.lastIndexOf('!') + 1).replace(/\$/g, ''))
  if (!m) return null
  const r0 = Number(m[2]) - 1
  const c0 = colIndex(m[1]!)
  return { r0, c0, r1: m[4] ? Number(m[4]) - 1 : r0, c1: m[3] ? colIndex(m[3]) : c0 }
}

// No transforms: tool schemas are sent to Claude as JSON Schema.
const CELL = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/, 'one cell in capitals, like B3')
const VALUE = z.union([z.string().max(50_000), z.number().finite(), z.boolean()])
const TAB = z.string().trim().min(1).max(100)
const ID = z.string().regex(/^[\w-]{10,100}$/, 'Google Sheet id').describe('Spreadsheet id: from search_drive, or the part after /d/ in a link the user gave')

type Snapshot = { title: string; tabs: string[]; cells: Map<string, string> }
const key = (tab: string, cell: string): string => `${tab}\u0000${cell}`
const show = (v: unknown): string => (v === '' || v === undefined ? '(empty)' : JSON.stringify(v))

export function sheetsTools(d: SheetsDeps): ToolDef<never>[] {
  const snaps = new Map<string, Snapshot>()
  const needRead = (id: string, tab: string): string | null => {
    const s = snaps.get(id)
    if (!s) return 'Read the sheet first with read_sheet, so the change can be shown exactly.'
    return s.tabs.includes(tab) ? null : `No tab "${tab}". Tabs: ${s.tabs.join(', ')}`
  }

  const ReadArgs = z
    .object({
      sheet: ID,
      tab: TAB.optional().describe('Tab name; the first tab if omitted'),
      range: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(:[A-Z]{1,3}[1-9]\d{0,6})?$/i, 'A1 range like A1:F50').optional()
    })
    .strict()
  const read: ToolDef<z.infer<typeof ReadArgs>> = {
    name: 'read_sheet',
    description: 'Read a Google Sheet: its tabs and the values of one tab or range. Needed before update_sheet_cells or append_sheet_rows.',
    category: 'read',
    input: ReadArgs,
    check: (a, o) => (d.access(a.sheet, o) === 'unknown' ? 'Find the sheet first with search_drive, or ask the user for its link.' : null),
    isSensitive: (a, o) => d.access(a.sheet, o) === 'approve',
    describe: (a) => `Read Google Sheet${a.tab ? ` tab "${a.tab}"` : ''}${a.range ? ` ${a.range}` : ''}`,
    run: async (a, signal) => {
      const api = d.sheets()
      const meta = await d.guard(() => api.spreadsheets.get({ spreadsheetId: a.sheet, fields: 'properties.title,sheets.properties.title' }, { signal }))
      const tabs = (meta.data.sheets ?? []).map((s) => s.properties?.title ?? '').filter(Boolean)
      const title = meta.data.properties?.title ?? '(untitled)'
      const tab = a.tab ?? tabs[0]
      if (!tab || !tabs.includes(tab)) throw new Error(`No tab "${a.tab}". Tabs: ${tabs.join(', ')}`)
      const r = await d.guard(() => api.spreadsheets.values.get({ spreadsheetId: a.sheet, range: `${quoteTab(tab)}${a.range ? `!${a.range}` : ''}` }, { signal }))
      const rows = (r.data.values ?? []) as unknown[][]
      // Remember every cell of the range read (blank ones too) for before/after on changes.
      const snap = snaps.get(a.sheet) ?? { title, tabs, cells: new Map<string, string>() }
      Object.assign(snap, { title, tabs })
      const b = parseRange(r.data.range ?? '')
      if (b) {
        const width = Math.max(b.c1 - b.c0 + 1, ...rows.map((x) => x.length))
        const height = Math.max(rows.length, a.range ? b.r1 - b.r0 + 1 : rows.length + 1) // +1: the next empty row
        if (width * height <= MAX_SNAPSHOT_CELLS) {
          for (let i = 0; i < height; i++) for (let j = 0; j < width; j++) snap.cells.set(key(tab, `${colLetters(b.c0 + j)}${b.r0 + i + 1}`), String(rows[i]?.[j] ?? ''))
        }
      }
      snaps.set(a.sheet, snap)
      let text = ''
      let shown = 0
      for (const row of rows) {
        const line = row.map((v) => String(v ?? '')).join('\t')
        if (text.length + line.length > MAX_RETURN_CHARS) break
        text += line + '\n'
        shown++
      }
      return { title, tabs, tab, range: r.data.range, firstRow: b ? b.r0 + 1 : 1, firstColumn: b ? colLetters(b.c0) : 'A', rows: text, rowsShown: shown, rowsTotal: rows.length, link: sheetLink(a.sheet) }
    }
  }

  const CreateArgs = z
    .object({
      title: z.string().trim().min(1).max(120).refine((t) => !/[\r\n]/.test(t), 'one line'),
      tabs: z
        .array(z.object({ name: TAB, rows: z.array(z.array(VALUE).max(200)).max(5000) }).strict())
        .min(1)
        .max(20)
        .refine((t) => new Set(t.map((x) => x.name)).size === t.length, 'tab names must differ')
    })
    .strict()
  const create: ToolDef<z.infer<typeof CreateArgs>> = {
    name: 'create_sheet',
    description: 'Create a new Google Sheet in My Drive with tabs and rows. The user sees all of it and must approve first. Never changes an existing sheet.',
    category: 'prepare',
    input: CreateArgs,
    describe: (a) => `Create a new Google Sheet "${a.title}" with ${a.tabs.length} tab${a.tabs.length === 1 ? '' : 's'}`,
    preview: (a) => a.tabs.map((t) => `Tab "${t.name}":\n${t.rows.map((r) => r.map(String).join(' | ')).join('\n')}`).join('\n\n'),
    auditSummary: () => 'Create a new Google Sheet',
    isSensitive: () => true, // brief: created only after the owner approves
    run: async (a) => {
      const api = d.sheets()
      const r = await d.guard(() => api.spreadsheets.create({ requestBody: { properties: { title: a.title }, sheets: a.tabs.map((t) => ({ properties: { title: t.name } })) } }))
      const id = r.data.spreadsheetId!
      const data = a.tabs.filter((t) => t.rows.length).map((t) => ({ range: `${quoteTab(t.name)}!A1`, values: t.rows }))
      if (data.length) {
        try {
          await d.guard(() => api.spreadsheets.values.batchUpdate({ spreadsheetId: id, requestBody: { valueInputOption: 'RAW', data } }))
        } catch (err) {
          throw new Error(`The sheet "${a.title}" was created but its rows could not be added (${(err as Error).message}). It is empty: ${sheetLink(id)}`)
        }
      }
      return { created: true, title: a.title, link: sheetLink(id) }
    }
  }

  const UpdateArgs = z
    .object({
      sheet: ID,
      tab: TAB,
      updates: z
        .array(z.object({ cell: CELL, value: VALUE }).strict())
        .min(1)
        .max(100)
        .refine((u) => new Set(u.map((x) => x.cell)).size === u.length, 'each cell once')
    })
    .strict()
  type UpdateArgs = z.infer<typeof UpdateArgs>
  const changes = (a: UpdateArgs): string[] => {
    const s = snaps.get(a.sheet)!
    return a.updates.map((u) => `${u.cell}: ${show(s.cells.get(key(a.tab, u.cell)))} → ${show(u.value)}`)
  }
  const update: ToolDef<UpdateArgs> = {
    name: 'update_sheet_cells',
    description: 'Change cells in an existing Google Sheet. The cells must be in a range read with read_sheet this session. The user approves the exact before and after values.',
    category: 'write',
    input: UpdateArgs,
    check: (a) => {
      const bad = needRead(a.sheet, a.tab)
      if (bad) return bad
      const unread = a.updates.filter((u) => !snaps.get(a.sheet)!.cells.has(key(a.tab, u.cell))).map((u) => u.cell)
      return unread.length ? `Read these cells first with read_sheet: ${unread.join(', ')}` : null
    },
    describe: (a) => `In Google Sheet "${snaps.get(a.sheet)!.title}", tab "${a.tab}": ${changes(a).join('; ')}`,
    preview: (a) => changes(a).join('\n'),
    auditSummary: (a) => `Update ${a.updates.length} cell(s) in Google Sheet ${a.sheet}, tab "${a.tab}": ${a.updates.map((u) => u.cell).join(', ')}`,
    run: async (a) => {
      const s = snaps.get(a.sheet)
      if (!s) throw new Error('Read the sheet first with read_sheet.')
      const api = d.sheets()
      const ranges = a.updates.map((u) => `${quoteTab(a.tab)}!${u.cell}`)
      // The card showed the values Eva read; refuse if anyone changed them since.
      const now = await d.guard(() => api.spreadsheets.values.batchGet({ spreadsheetId: a.sheet, ranges }))
      const moved = a.updates.filter((u, i) => String(now.data.valueRanges?.[i]?.values?.[0]?.[0] ?? '') !== s.cells.get(key(a.tab, u.cell)))
      if (moved.length) {
        for (const u of a.updates) s.cells.delete(key(a.tab, u.cell))
        throw new Error(`Cells changed since Eva read them (${moved.map((u) => u.cell).join(', ')}). Nothing was changed; read them again.`)
      }
      const r = await d.guard(() =>
        api.spreadsheets.values.batchUpdate({ spreadsheetId: a.sheet, requestBody: { valueInputOption: 'RAW', data: a.updates.map((u, i) => ({ range: ranges[i], values: [[u.value]] })) } })
      )
      for (const u of a.updates) s.cells.set(key(a.tab, u.cell), String(u.value))
      return { updated: true, cells: r.data.totalUpdatedCells ?? 0, title: s.title, tab: a.tab, link: sheetLink(a.sheet) }
    }
  }

  const AppendArgs = z.object({ sheet: ID, tab: TAB, rows: z.array(z.array(VALUE).min(1).max(200)).min(1).max(500) }).strict()
  const append: ToolDef<z.infer<typeof AppendArgs>> = {
    name: 'append_sheet_rows',
    description: 'Add rows after the last row of a tab in an existing Google Sheet read with read_sheet this session. The user approves the exact rows.',
    category: 'write',
    input: AppendArgs,
    check: (a) => needRead(a.sheet, a.tab),
    describe: (a) => `Add ${a.rows.length} row${a.rows.length === 1 ? '' : 's'} to the end of Google Sheet "${snaps.get(a.sheet)!.title}", tab "${a.tab}"`,
    preview: (a) => a.rows.map((r) => r.map(String).join(' | ')).join('\n'),
    auditSummary: (a) => `Append ${a.rows.length} row(s) to Google Sheet ${a.sheet}, tab "${a.tab}"`,
    run: async (a) => {
      const r = await d.guard(() =>
        d.sheets().spreadsheets.values.append({
          spreadsheetId: a.sheet,
          range: quoteTab(a.tab),
          valueInputOption: 'RAW',
          insertDataOption: 'INSERT_ROWS', // new rows; never overwrites cells below the table
          requestBody: { values: a.rows }
        })
      )
      return { appended: true, rows: r.data.updates?.updatedRows ?? 0, range: r.data.updates?.updatedRange, link: sheetLink(a.sheet) }
    }
  }

  return [read, create, update, append] as unknown as ToolDef<never>[]
}
