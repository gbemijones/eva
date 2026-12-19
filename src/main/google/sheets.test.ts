import { describe, expect, it } from 'vitest'
import type { sheets_v4 } from 'googleapis'
import { AuditLog, Gateway, type Origin, type ToolDef } from '../security/gateway'
import type { DriveAccess } from './drive'
import { z } from 'zod'
import { colIndex, colLetters, parseRange, sheetsTools } from './sheets'

const signal = new AbortController().signal
const TEXT: Origin = { channel: 'text', verified: null }
const ID = 'sheet0000001'

function setup(access: DriveAccess = () => 'ok') {
  // Tab "Budget": A1:B2 holds data; values.get reports the used range.
  const grid: Record<string, string> = { A1: 'Item', B1: 'Cost', A2: 'Rent', B2: '500' }
  const writes: unknown[] = []
  const api = {
    spreadsheets: {
      get: async () => ({ data: { properties: { title: 'Home' }, sheets: [{ properties: { title: 'Budget' } }, { properties: { title: "Bob's" } }] } }),
      create: async () => ({ data: { spreadsheetId: 'new000000001' } }),
      values: {
        get: async () => ({ data: { range: 'Budget!A1:B2', values: [['Item', 'Cost'], ['Rent', '500']] } }),
        batchGet: async (p: { ranges: string[] }) => ({ data: { valueRanges: p.ranges.map((r) => ({ values: grid[r.split('!')[1]!] ? [[grid[r.split('!')[1]!]]] : undefined })) } }),
        batchUpdate: async (p: { requestBody: unknown }) => {
          writes.push(p.requestBody)
          return { data: { totalUpdatedCells: 1 } }
        },
        append: async (p: unknown) => {
          writes.push(p)
          return { data: { updates: { updatedRows: 1, updatedRange: 'Budget!A3:B3' } } }
        }
      }
    }
  } as unknown as sheets_v4.Sheets
  const tools = sheetsTools({ sheets: () => api, guard: (fn) => fn(), access })
  const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  const run = (name: string, args: unknown) => (tools.find((t) => t.name === name) as unknown as ToolDef<unknown>).run(args, signal)
  return { gw, run, writes, grid, tools }
}

describe('sheets helpers', () => {
  it('parses links, columns and ranges', () => {
    expect([colIndex('A'), colIndex('Z'), colIndex('AA'), colLetters(27)]).toEqual([0, 25, 26, 'AB'])
    expect(parseRange("'Bob''s'!B2:D10")).toEqual({ r0: 1, c0: 1, r1: 9, c1: 3 })
    expect(parseRange('Sheet1!C5')).toEqual({ r0: 4, c0: 2, r1: 4, c1: 2 })
  })
})

describe('sheets tools', () => {
  it('reads only sheets found in Drive or linked by the owner, with the Drive sensitivity rule', () => {
    expect(setup(() => 'unknown').gw.review('read_sheet', { sheet: ID }, TEXT)).toMatchObject({ kind: 'reject' })
    expect(setup(() => 'approve').gw.review('read_sheet', { sheet: ID }, TEXT).kind).toBe('confirm')
    expect(setup().gw.review('read_sheet', { sheet: ID }, TEXT).kind).toBe('run')
  })

  it('update shows exact before and after values, writes RAW, and needs the cells read first', async () => {
    const t = setup()
    const args = { sheet: ID, tab: 'Budget', updates: [{ cell: 'B2', value: 650 }, { cell: 'A3', value: '=IMPORTXML("x")' }] }
    expect(t.gw.review('update_sheet_cells', args, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('read_sheet') })
    expect(await t.run('read_sheet', { sheet: ID })).toMatchObject({ title: 'Home', tab: 'Budget', rows: 'Item\tCost\nRent\t500\n' })
    expect(t.gw.review('update_sheet_cells', { ...args, updates: [{ cell: 'D9', value: 1 }] }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('D9') })
    const r = t.gw.review('update_sheet_cells', args, TEXT)
    expect(r.kind).toBe('confirm')
    if (r.kind === 'confirm') {
      expect(r.approval.summary).toBe('In Google Sheet "Home", tab "Budget": B2: "500" → 650; A3: (empty) → "=IMPORTXML(\\"x\\")"')
      expect(r.approval.preview).toBe('B2: "500" → 650\nA3: (empty) → "=IMPORTXML(\\"x\\")"')
    }
    expect(await t.run('update_sheet_cells', args)).toMatchObject({ updated: true })
    expect(t.writes[0]).toEqual({ valueInputOption: 'RAW', data: [{ range: "'Budget'!B2", values: [[650]] }, { range: "'Budget'!A3", values: [['=IMPORTXML("x")']] }] })
  })

  it('a cell changed since it was read is not overwritten', async () => {
    const t = setup()
    await t.run('read_sheet', { sheet: ID })
    t.grid.B2 = '700' // someone else edited it
    await expect(t.run('update_sheet_cells', { sheet: ID, tab: 'Budget', updates: [{ cell: 'B2', value: 650 }] })).rejects.toThrow('changed since Eva read them (B2)')
    expect(t.writes).toHaveLength(0)
  })

  it('append inserts new rows after the table; create needs approval', async () => {
    const t = setup()
    await t.run('read_sheet', { sheet: ID })
    expect(t.gw.review('append_sheet_rows', { sheet: ID, tab: 'Nope', rows: [['x']] }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('Tabs: Budget') })
    const r = t.gw.review('append_sheet_rows', { sheet: ID, tab: 'Budget', rows: [['Food', 200]] }, TEXT)
    expect(r).toMatchObject({ kind: 'confirm', approval: { summary: 'Add 1 row to the end of Google Sheet "Home", tab "Budget"', preview: 'Food | 200' } })
    await t.run('append_sheet_rows', { sheet: ID, tab: 'Budget', rows: [['Food', 200]] })
    expect(t.writes[0]).toMatchObject({ range: "'Budget'", valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' })
    expect(t.gw.review('create_sheet', { title: 'Trip', tabs: [{ name: 'Costs', rows: [['Flight', 300]] }] }, TEXT)).toMatchObject({ kind: 'confirm', approval: { preview: 'Tab "Costs":\nFlight | 300' } })
  })

  it('every tool schema converts to JSON Schema for Claude', () => {
    for (const t of setup().tools) expect(() => z.toJSONSchema(t.input), t.name).not.toThrow()
  })

  it('no tool deletes sheets, tabs, rows or columns', () => {
    expect(sheetsTools({ sheets: () => ({}) as sheets_v4.Sheets, guard: (fn) => fn(), access: () => 'ok' }).map((t) => t.name)).toEqual(['read_sheet', 'create_sheet', 'update_sheet_cells', 'append_sheet_rows'])
  })
})
