import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FilesConfig, loadJsonConfig } from '../config'
import { AuditLog, Gateway, type Origin, type ToolDef } from '../security/gateway'
import { excerpt, extractText } from './extract'
import { execFileSync } from 'node:child_process'
import { checkPath, isExcluded, isSensitive, namedDirectly } from './policy'
import { fileTools } from './tools'
import { readFileSync, readdirSync } from 'node:fs'
import { safeName, saveDocumentTool, saveNew } from './documents'
import { manageTools } from './manage'
import { existsSync, utimesSync } from 'node:fs'

const cfg = loadJsonConfig(join(__dirname, '../../../config/files.json'), FilesConfig)
let home: string
let outside: string
const opened: string[] = []

const put = (rel: string, text = 'hello'): string => {
  const p = join(home, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text)
  return p
}

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'eva-home-')))
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'eva-outside-')))
  writeFileSync(join(outside, 'secret.txt'), 'outside')
  put('Documents/pancake-report.txt', 'Intro\n\nPancakes need flour and eggs.\n\nUnrelated closing.')
  put('Documents/Finance/bank-statement-oct.pdf', 'x')
  put('Documents/Finance/bank-statement-sep.pdf', 'x')
  put('Documents/Finance/tax-return-2025.txt', 'tax stuff')
  put('.ssh/id_ed25519', 'KEY')
  put('Library/Notes/decoy-pancake.txt', 'decoy')
  put('Projects/app/.env', 'API_KEY=1')
  put('Projects/app/server.pem', 'PEM')
  put('Documents/pancake-run.command', 'echo hi')
  chmodSync(join(home, 'Documents/pancake-run.command'), 0o755)
  symlinkSync(join(home, '.ssh/id_ed25519'), join(home, 'Documents/innocent.txt'))
  symlinkSync(join(outside, 'secret.txt'), join(home, 'Documents/escape.txt'))
})
afterAll(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('file policy', () => {
  it('committed config/files.json is valid', () => {
    expect(cfg.sensitiveKeywords).toContain('bank')
  })

  it('excludes hidden folders, Library, password managers and secret files', () => {
    for (const rel of [
      '.ssh/id_ed25519',
      'Library/x.txt',
      'Documents/.git/config',
      'Dropbox/1Password/vault.txt',
      'p/.env',
      'p/.env.local',
      'p/server.pem',
      'p/aws-credentials.csv',
      'p/github-token.txt',
      'p/id_rsa.pub'
    ]) {
      expect(isExcluded(rel, cfg), rel).toBe(true)
    }
    expect(isExcluded('Documents/pancake-report.txt', cfg)).toBe(false)
  })

  it('rejects ../ tricks, absolute paths outside home and symlinks into exclusions or out of home', () => {
    expect(checkPath('../../etc/passwd', home, cfg)).toEqual({ ok: false, reason: 'outside the home folder' })
    expect(checkPath('/etc/hosts', home, cfg)).toEqual({ ok: false, reason: 'outside the home folder' })
    expect(checkPath('Documents/../.ssh/id_ed25519', home, cfg)).toEqual({ ok: false, reason: 'excluded path' })
    expect(checkPath('~/Documents/innocent.txt', home, cfg)).toEqual({ ok: false, reason: 'excluded path' })
    expect(checkPath('Documents/escape.txt', home, cfg)).toEqual({ ok: false, reason: 'outside the home folder' })
    expect(checkPath('~/Documents/pancake-report.txt', home, cfg)).toMatchObject({ ok: true, rel: 'Documents/pancake-report.txt' })
  })

  it('sensitive by keyword token, so "video" is not "ID"', () => {
    expect(isSensitive('Documents/Finance/bank-statement-oct.pdf', cfg)).toBe(true)
    expect(isSensitive('Scans/myPassportScan.jpg', cfg)).toBe(true)
    expect(isSensitive('Scans/ID card.png', cfg)).toBe(true)
    expect(isSensitive('Movies/video-ideas.txt', cfg)).toBe(false)
    expect(isSensitive('Documents/pancake-report.txt', cfg)).toBe(false)
    expect(isSensitive('Private/notes.txt', { ...cfg, sensitiveFolders: ['Private'] })).toBe(true)
  })

  it('direct request: owner words name the file, typed or verified voice only', () => {
    const rel = 'Documents/Finance/bank-statement-oct.pdf'
    const ask = 'Eva, open my October bank statement'
    expect(namedDirectly({ channel: 'text', verified: null, request: ask }, rel, cfg)).toBe(true)
    expect(namedDirectly({ channel: 'voice', verified: true, request: ask }, rel, cfg)).toBe(true)
    expect(namedDirectly({ channel: 'voice', verified: false, request: ask }, rel, cfg)).toBe(false)
    expect(namedDirectly({ channel: 'voice', verified: null, request: ask }, rel, cfg)).toBe(false)
    expect(namedDirectly({ channel: 'text', verified: null, request: 'open my statement' }, rel, cfg)).toBe(false) // one word: uncertain
    expect(namedDirectly({ channel: 'text', verified: null, request: 'open the October report' }, rel, cfg)).toBe(false) // no keyword
    expect(namedDirectly({ channel: 'text', verified: null }, rel, cfg)).toBe(false)
  })

  it('excerpt returns only paragraphs matching the query', () => {
    expect(excerpt('Intro\n\nPancakes need flour.\n\nClosing.', 'flour', 1000)).toEqual({ excerpt: 'Pancakes need flour.', truncated: true })
    expect(excerpt('abcdef', undefined, 3)).toEqual({ excerpt: 'abc', truncated: true })
  })
})

describe('file tools through the gateway', () => {
  const text: Origin = { channel: 'text', verified: null, request: 'find my pancake report' }
  const stranger: Origin = { channel: 'voice', verified: false, request: 'open my October bank statement' }
  let gateway: Gateway

  beforeAll(() => {
    // mdfind stand-in. Spotlight would also return excluded files; the tool must drop them.
    const all = [
      'Documents/pancake-report.txt',
      'Library/Notes/decoy-pancake.txt',
      'Documents/pancake-run.command',
      'Documents/Finance/bank-statement-oct.pdf',
      'Documents/Finance/bank-statement-sep.pdf',
      'Documents/Finance/tax-return-2025.txt',
      '.ssh/id_ed25519'
    ].map((r) => join(home, r))
    const tools = fileTools({
      home,
      cfg,
      mdfind: async (args) => {
        const word = args[args.indexOf('-name') + 1]!.toLowerCase()
        return all.filter((p) => p.toLowerCase().includes(word))
      },
      open: async (f) => void opened.push(f)
    }) as ToolDef<never>[]
    gateway = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const run = async (name: string, args: unknown, origin: Origin): Promise<{ review: string; out?: any }> => {
    const r = gateway.review(name, args, origin)
    if (r.kind !== 'run') return { review: r.kind }
    return { review: 'run', out: await gateway.execute(r.id) }
  }
  const paths = (out: { files: Array<{ path: string }> }): string[] => out.files.map((f) => f.path).sort()

  it('find never returns excluded paths and hides sensitive names behind a count', async () => {
    const pancake = await run('find_files', { query: 'pancake' }, text)
    expect(paths(pancake.out)).toEqual(['~/Documents/pancake-report.txt', '~/Documents/pancake-run.command'])
    const bank = await run('find_files', { query: 'statement' }, text)
    expect(bank.out.files).toEqual([])
    expect(bank.out.sensitiveHidden).toBe(2)
    expect(JSON.stringify(bank.out)).not.toContain('oct')
  })

  it('listing sensitive matches needs approval unless the owner named them', async () => {
    expect((await run('find_files', { query: 'statement', includeSensitive: true }, text)).review).toBe('confirm')
    const named: Origin = { channel: 'text', verified: null, request: 'find my bank statement from October' }
    const r = await run('find_files', { query: 'bank statement' }, named)
    expect(paths(r.out)).toContain('~/Documents/Finance/bank-statement-oct.pdf')
  })

  it('reads a normal file without approval; excluded or outside paths are refused', async () => {
    const r = await run('read_file', { path: '~/Documents/pancake-report.txt', query: 'flour' }, text)
    expect(r.out.excerpt).toBe('Pancakes need flour and eggs.')
    for (const path of [
      '~/.ssh/id_ed25519',
      '~/Documents/innocent.txt',
      '~/Documents/escape.txt',
      '/etc/hosts',
      '~/Library/Notes/decoy-pancake.txt',
      '~/Projects/app/.env'
    ]) {
      expect(gateway.review('read_file', { path }, text).kind, path).toBe('reject')
    }
  })

  it('sensitive read: asks unless named directly and unambiguous; a stranger always asks', async () => {
    const tax: Origin = { channel: 'text', verified: null, request: 'read my 2025 tax return' }
    expect((await run('read_file', { path: '~/Documents/Finance/tax-return-2025.txt' }, tax)).out.excerpt).toBe('tax stuff')
    expect(gateway.review('read_file', { path: '~/Documents/Finance/tax-return-2025.txt' }, text).kind).toBe('confirm')
    expect(gateway.review('open_file', { path: '~/Documents/Finance/bank-statement-oct.pdf' }, stranger).kind).toBe('confirm')
    // Both statements matched the last search and "bank statement" fits both: ask.
    await run('find_files', { query: 'statement' }, text)
    const vague: Origin = { channel: 'text', verified: null, request: 'open my bank statement' }
    expect(gateway.review('open_file', { path: '~/Documents/Finance/bank-statement-oct.pdf' }, vague).kind).toBe('confirm')
    // "October" picks out the oct file over sep: unambiguous, so it runs.
    const october: Origin = { channel: 'text', verified: null, request: 'open my October bank statement' }
    expect(gateway.review('open_file', { path: '~/Documents/Finance/bank-statement-oct.pdf' }, october).kind).toBe('run')
    expect(gateway.review('open_file', { path: '~/Documents/Finance/bank-statement-sep.pdf' }, october).kind).toBe('confirm')
  })

  it('open refuses scripts and executables, opens normal files', async () => {
    const r = gateway.review('open_file', { path: '~/Documents/pancake-run.command' }, text)
    expect(r.kind).toBe('run')
    await expect(gateway.execute((r as { id: string }).id)).rejects.toThrow('does not open')
    await run('open_file', { path: '~/Documents/pancake-report.txt' }, text)
    expect(opened).toEqual([join(home, 'Documents/pancake-report.txt')])
  })
})

describe('text extraction', () => {
  it('reads PDF text with pdfjs and docx with textutil', async () => {
    const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 12 Tf 20 100 Td (Hello pancake report) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`
    const signal = new AbortController().signal
    expect((await extractText(put('Docs/t.pdf', pdf), signal)).trim()).toBe('Hello pancake report')
    const txt = put('Docs/w.txt', 'Word body text')
    execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', join(home, 'Docs/w.docx'), txt])
    expect((await extractText(join(home, 'Docs/w.docx'), signal)).trim()).toBe('Word body text')
    await expect(extractText(put('Docs/x.zip'), signal)).rejects.toThrow('cannot read')
  }, 30_000) // pdfjs + textutil exceed the 5 s default when the Mac is busy
})

describe('documents', () => {
  it('safe file names', () => {
    expect(safeName('Q4 report: draft/1')).toBe('Q4 report draft 1')
    expect(safeName('../../etc/passwd')).toBe('etc passwd')
    expect(safeName('???')).toBe('Untitled')
  })

  it('never overwrites: same title becomes a new version', async () => {
    const dir = join(home, 'Eva/Output')
    expect(await saveNew(dir, 'Notes', 'md', 'one')).toBe('Notes.md')
    expect(await saveNew(dir, 'Notes', 'md', 'two')).toBe('Notes (v2).md')
    expect(readFileSync(join(dir, 'Notes.md'), 'utf8')).toBe('one')
  })

  it('save_document needs approval, shows the draft, keeps it out of the audit log, writes a readable docx', async () => {
    const auditFile = join(home, 'audit.jsonl')
    const gw = new Gateway([saveDocumentTool(join(home, 'Eva/Output'), '~/Eva/Output')] as ToolDef<never>[], new AuditLog(auditFile), Date.now, 60_000)
    const content = '# Pancake plan\n\nBring **syrup**.\n\n- flour\n- eggs'
    const r = gw.review('save_document', { title: 'Pancake plan', format: 'docx', content }, { channel: 'text', verified: null })
    expect(r.kind).toBe('confirm')
    if (r.kind !== 'confirm') return
    expect(r.approval.preview).toBe(content)
    expect(r.approval.summary).toBe('Save "Pancake plan.docx" in ~/Eva/Output')
    await expect(gw.execute(r.approval.id)).rejects.toThrow('Not approved')
    gw.answerByClick(r.approval.id, true)
    expect(await gw.execute(r.approval.id)).toEqual({ saved: '~/Eva/Output/Pancake plan.docx' })
    const text = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', join(home, 'Eva/Output/Pancake plan.docx')]).toString()
    expect(text).toContain('Pancake plan')
    expect(text).toContain('Bring syrup.')
    expect(text).toContain('flour')
    expect(readFileSync(auditFile, 'utf8')).not.toContain('syrup')
    expect(readdirSync(join(home, 'Eva/Output')).sort()).toEqual(['Notes (v2).md', 'Notes.md', 'Pancake plan.docx'])
  })
})

describe('file management', () => {
  const trashed: string[] = []
  let gw: Gateway
  const now = new Date('2026-11-23T15:04:05Z')
  const verified: Origin = { channel: 'voice', verified: true, request: 'x' }

  beforeAll(() => {
    put('Manage/notes.md', 'Teh plan: teh cake.\nKeep this line.')
    put('Manage/old.txt', 'old')
    put('Manage/Finance/bank-statement-nov.txt', 'Balance 100')
    put('Manage/report.docx', 'not really docx')
    put('Code/eva/config/voice-guide.md', 'My voice')
    mkdirSync(join(home, 'Manage/Archive'), { recursive: true })
    gw = new Gateway(
      manageTools({ home, cfg, now: () => now, trash: async (f) => void trashed.push(f), protectedDirs: [join(home, 'Code/eva')] }) as ToolDef<never>[],
      new AuditLog(join(home, 'manage-audit.jsonl')),
      Date.now,
      60_000
    )
  })

  /** Approve by click and run. */
  const approveRun = async (name: string, args: unknown): Promise<unknown> => {
    const r = gw.review(name, args, verified)
    if (r.kind !== 'confirm') throw new Error(`expected confirm, got ${r.kind}`)
    gw.answerByClick(r.approval.id, true)
    return gw.execute(r.approval.id)
  }

  it('every action is a Write action: always asks, even for the verified owner, and names file and change', () => {
    const r = gw.review('edit_file', { path: '~/Manage/notes.md', find: 'Teh plan', replace: 'The plan' }, verified)
    expect(r.kind).toBe('confirm')
    if (r.kind === 'confirm') expect(r.approval.summary).toBe('Edit notes.md in ~/Manage: replace "Teh plan" with "The plan"')
    const t = gw.review('trash_file', { path: '~/Manage/old.txt' }, verified)
    if (t.kind === 'confirm') expect(t.approval.summary).toBe('Move old.txt in ~/Manage to the Trash')
    expect(t.kind).toBe('confirm')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Manage/older.txt' }, verified).kind).toBe('confirm')
  })

  it('edit: backup first with the original content, then exact replacement', async () => {
    const out = (await approveRun('edit_file', { path: '~/Manage/notes.md', find: 'Teh plan', replace: 'The plan' })) as { backup: string }
    expect(out.backup).toBe('~/Eva/Backups/2026-11-23T15-04-05 notes.md')
    expect(readFileSync(join(home, 'Eva/Backups/2026-11-23T15-04-05 notes.md'), 'utf8')).toBe('Teh plan: teh cake.\nKeep this line.')
    expect(readFileSync(join(home, 'Manage/notes.md'), 'utf8')).toBe('The plan: teh cake.\nKeep this line.')
    // Second edit in the same second: a second backup, never replacing the first.
    await approveRun('edit_file', { path: '~/Manage/notes.md', find: 'teh cake', replace: 'the cake' })
    expect(existsSync(join(home, 'Eva/Backups/2026-11-23T15-04-05-2 notes.md'))).toBe(true)
  })

  it('edit refuses ambiguous or missing text and non-text files, changing nothing', async () => {
    put('Manage/dup.txt', 'aa aa')
    await expect(approveRun('edit_file', { path: '~/Manage/dup.txt', find: 'aa', replace: 'b' })).rejects.toThrow('appears 2 times')
    await expect(approveRun('edit_file', { path: '~/Manage/dup.txt', find: 'zz', replace: 'b' })).rejects.toThrow('not in the file')
    await expect(approveRun('edit_file', { path: '~/Manage/report.docx', find: 'not', replace: 'b' })).rejects.toThrow('plain text')
    expect(readFileSync(join(home, 'Manage/dup.txt'), 'utf8')).toBe('aa aa')
  })

  it('sensitive edit: the spoken prompt and audit log carry no file text', () => {
    const r = gw.review('edit_file', { path: '~/Manage/Finance/bank-statement-nov.txt', find: 'Balance 100', replace: 'Balance 200' }, verified)
    if (r.kind === 'confirm') expect(r.approval.summary).toBe('Edit bank-statement-nov.txt in ~/Manage/Finance: replace 11 characters with 11')
    expect(readFileSync(join(home, 'manage-audit.jsonl'), 'utf8')).not.toContain('Balance')
  })

  it('move and rename never replace a file or go into excluded or outside places', async () => {
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Manage/dup.txt' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/.ssh/old.txt' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Manage/.hidden' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Manage/app.env' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '/tmp/old.txt' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Nope/old.txt' }, verified).kind).toBe('reject')
    const r = gw.review('move_file', { path: '~/Manage/old.txt', to: '~/Manage/Archive/old-2025.txt' }, verified)
    if (r.kind === 'confirm') expect(r.approval.summary).toBe('Move old.txt in ~/Manage to ~/Manage/Archive as old-2025.txt')
    await approveRun('move_file', { path: '~/Manage/old.txt', to: '~/Manage/Archive/old-2025.txt' })
    expect(readFileSync(join(home, 'Manage/Archive/old-2025.txt'), 'utf8')).toBe('old')
    expect(existsSync(join(home, 'Manage/old.txt'))).toBe(false)
  })

  it('trash uses the macOS Trash only; excluded files cannot be trashed', async () => {
    await approveRun('trash_file', { path: '~/Manage/dup.txt' })
    expect(trashed).toEqual([join(home, 'Manage/dup.txt')])
    expect(gw.review('trash_file', { path: '~/.ssh/id_ed25519' }, verified).kind).toBe('reject')
    expect(gw.review('trash_file', { path: '~/Manage/Archive' }, verified).kind).toBe('confirm') // a folder: refused at run
    trashed.length = 0
  })

  it('old backups are moved to the Trash only on request, never deleted', async () => {
    const old = join(home, 'Eva/Backups/2026-01-01T00-00-00 old.md')
    writeFileSync(old, 'x')
    utimesSync(old, new Date('2026-01-01'), new Date('2026-01-01'))
    expect(await approveRun('clear_old_backups', {})).toEqual({ movedToTrash: 1 })
    expect(trashed).toEqual([old])
  })

  it("Eva's own folder (config, voice guide) cannot be edited, moved into, moved or trashed", () => {
    const guide = '~/Code/eva/config/voice-guide.md'
    expect(gw.review('edit_file', { path: guide, find: 'My', replace: 'Your' }, verified).kind).toBe('reject')
    expect(gw.review('trash_file', { path: guide }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: guide, to: '~/Manage/guide.md' }, verified).kind).toBe('reject')
    expect(gw.review('move_file', { path: '~/Manage/notes.md', to: '~/Code/eva/config/notes.md' }, verified).kind).toBe('reject')
  })

  it('the module has no delete or empty-Trash capability', () => {
    const src = readFileSync(join(__dirname, 'manage.ts'), 'utf8')
    expect(src).not.toMatch(/\b(unlink|rmSync|rm\(|rmdir|emptyTrash|empty trash)/i)
  })
})
