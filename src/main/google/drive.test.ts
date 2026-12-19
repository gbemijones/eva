import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { drive_v3 } from 'googleapis'
import { FilesConfig, loadJsonConfig } from '../config'
import { AuditLog, Gateway, type Origin, type ToolDef } from '../security/gateway'
import { driveLiteral, driveTools } from './drive'

const base = loadJsonConfig(resolve(__dirname, '../../../config/files.json'), FilesConfig)
const signal = new AbortController().signal
const TEXT: Origin = { channel: 'text', verified: null }

const FILES: Record<string, drive_v3.Schema$File> = {
  root00000001: { id: 'root00000001', name: 'My Drive' },
  fold00000001: { id: 'fold00000001', name: 'Work', parents: ['root00000001'] },
  fold00000002: { id: 'fold00000002', name: 'Private', parents: ['root00000001'] },
  doc000000001: { id: 'doc000000001', name: 'Launch plan', mimeType: 'application/vnd.google-apps.document', parents: ['fold00000001'], webViewLink: 'https://docs.google.com/d/1' },
  doc000000002: { id: 'doc000000002', name: 'Bank statement October', mimeType: 'application/vnd.google-apps.document', parents: ['root00000001'] },
  doc000000003: { id: 'doc000000003', name: 'Holiday ideas', mimeType: 'text/plain', parents: ['fold00000002'], size: '20' },
  pdf000000001: { id: 'pdf000000001', name: 'Scan', mimeType: 'application/pdf', parents: ['root00000001'] }
}

function setup(driveSensitiveFolders: string[] = []) {
  const queries: string[] = []
  const api = {
    files: {
      list: async (p: { q: string }) => {
        queries.push(p.q)
        return { data: { files: ['doc000000001', 'doc000000002', 'doc000000003', 'pdf000000001'].map((id) => FILES[id]) } }
      },
      get: async (p: { fileId: string; alt?: string }) => {
        if (p.alt === 'media') return { data: new TextEncoder().encode('Beach in May').buffer }
        return { data: FILES[p.fileId === 'root' ? 'root00000001' : p.fileId] }
      },
      export: async (p: { fileId: string; mimeType: string }) => ({ data: new TextEncoder().encode(`Plan text (${p.mimeType})`).buffer })
    }
  } as unknown as drive_v3.Drive
  const tools = driveTools({ drive: () => api, guard: (fn) => fn(), cfg: { ...base, driveSensitiveFolders } })
  const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  const run = (name: string, args: unknown) => (tools.find((t) => t.name === name) as unknown as ToolDef<unknown>).run(args, signal)
  /** Review then run, as the chat loop does. */
  const call = async (name: string, args: unknown, origin = TEXT) => {
    const r = gw.review(name, args, origin)
    return r.kind === 'run' ? { review: 'run', result: await run(name, args) } : { review: r.kind }
  }
  return { call, queries }
}

describe('drive', () => {
  it('escapes the search text so it cannot become query syntax', () => {
    expect(driveLiteral("it's a \\ test")).toBe("'it\\'s a \\\\ test'")
  })

  it('search shows paths from My Drive and hides sensitive matches as a count', async () => {
    const d = setup(['Private'])
    const r = (await d.call('search_drive', { query: "plan' or name contains 'x" })) as { result: { files: Array<{ path: string; sensitive: boolean }>; sensitiveHidden: number } }
    expect(d.queries[0]).toContain("name contains 'plan\\' or name contains \\'x'")
    expect(r.result.files.map((f) => f.path)).toEqual(['Work/Launch plan', 'Scan'])
    expect(r.result.sensitiveHidden).toBe(2) // keyword "bank", folder "Private"
    expect((await d.call('search_drive', { query: 'plan', includeSensitive: true })).review).toBe('confirm')
  })

  it('reads a found Google Doc as text; unfound ids and other file types are refused', async () => {
    const d = setup()
    expect((await d.call('read_drive_file', { id: 'doc000000001' })).review).toBe('reject')
    await d.call('search_drive', { query: 'plan' })
    expect(await d.call('read_drive_file', { id: 'doc000000001' })).toMatchObject({ review: 'run', result: { path: 'Work/Launch plan', excerpt: 'Plan text (text/plain)' } })
    expect(await d.call('read_drive_file', { id: 'doc000000003' })).toMatchObject({ result: { excerpt: 'Beach in May' } })
    await expect(d.call('read_drive_file', { id: 'pdf000000001' })).rejects.toThrow('not this file type')
  })

  it('a sensitive Drive file needs approval unless the owner named it', async () => {
    const d = setup()
    await d.call('search_drive', { query: 'bank statement', includeSensitive: true }, { ...TEXT, request: 'find my bank statement in drive' })
    expect((await d.call('read_drive_file', { id: 'doc000000002' }, { ...TEXT, request: 'summarize that' })).review).toBe('confirm')
    expect((await d.call('read_drive_file', { id: 'doc000000002' }, { ...TEXT, request: 'read my October bank statement' })).review).toBe('run')
    expect((await d.call('read_drive_file', { id: 'doc000000002' }, { channel: 'voice', verified: false, request: 'read my October bank statement' })).review).toBe('confirm')
  })
})
