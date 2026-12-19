import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AuditLog, Gateway, type Origin, type ToolDef } from '../security/gateway'
import { SCRIPTS, appleTools, claudeCodeTool, clipboardTools, normHandle, recipientAllowed, spotifyTool } from './tools'
import { LauncherConfig, loadJsonConfig } from '../config'

const dir = mkdtempSync(join(tmpdir(), 'eva-apple-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type Call = { lang: string; script: string; args: string[] }
function setup(replies: Record<string, string> = {}) {
  const calls: Call[] = []
  const audit = join(dir, `audit-${Math.random()}.jsonl`)
  const gw = new Gateway(
    appleTools(async (lang, script, args) => {
      calls.push({ lang, script, args })
      const key = Object.entries(SCRIPTS).find(([, s]) => s === script)?.[0] ?? '?'
      return replies[key] ?? '{}'
    }) as ToolDef<never>[],
    new AuditLog(audit),
    Date.now,
    60_000
  )
  return { gw, calls, audit }
}
const owner: Origin = { channel: 'voice', verified: true, request: 'text Ada that I am running late' }

describe('Apple app scripts', () => {
  it('every fixed script compiles', () => {
    for (const [name, script] of Object.entries(SCRIPTS)) {
      const lang = script.startsWith('on run') ? 'AppleScript' : 'JavaScript'
      expect(() => execFileSync('/usr/bin/osacompile', ['-l', lang, '-e', script, '-o', join(dir, `${name}.scpt`)]), name).not.toThrow()
    }
  })

  it('recipients: from Contacts lookups, or a number the owner said', () => {
    const known = new Map([[normHandle('+234 801 234 5678'), 'Ada Obi']])
    expect(recipientAllowed('+2348012345678', known, owner)).toBe(true)
    expect(recipientAllowed('+447700900123', known, owner)).toBe(false)
    expect(recipientAllowed('+447700900123', known, { ...owner, request: 'text 07700 900123 saying hi' })).toBe(true)
    expect(recipientAllowed('evil@example.com', known, { ...owner, request: 'email evil@example.com' })).toBe(false)
    expect(recipientAllowed('+447700900123', known, { channel: 'text', verified: null })).toBe(false)
  })
})

describe('Apple app tools through the gateway', () => {
  it('reminders and notes run without approval; user text goes only into arguments', async () => {
    const { gw, calls } = setup({ createReminder: '{"id":"r1","list":"Reminders"}', createNote: '{"note":"Shopping","folder":"Notes"}' })
    const r = gw.review('create_reminder', { title: 'Call the bank"; do shell script "x', due: '2026-11-23T15:00' }, owner)
    expect(r.kind).toBe('run')
    if (r.kind === 'run') expect(await gw.execute(r.id)).toMatchObject({ created: 'Call the bank"; do shell script "x', id: 'r1' })
    expect(calls[0]!.script).toBe(SCRIPTS.createReminder)
    expect(calls[0]!.args).toEqual(['Call the bank"; do shell script "x', '2026-11-23T15:00', '', ''])
    expect(gw.review('create_note', { title: 'Shopping', text: 'eggs' }, owner).kind).toBe('run')
    expect(gw.review('append_to_note', { title: 'Shopping', text: 'milk' }, owner).kind).toBe('run')
    expect(gw.review('create_reminder', { title: 'x', due: 'tomorrow 3pm' }, owner).kind).toBe('reject')
  })

  it('send_message: unknown recipients refused before asking; known ones always ask, reading back recipient and text', async () => {
    const { gw, audit } = setup({ findContact: JSON.stringify([{ name: 'Ada Obi', phones: [{ label: 'mobile', value: '+234 801 234 5678' }], emails: [] }]) })
    expect(gw.review('send_message', { to: '+2348012345678', text: 'Running late' }, owner).kind).toBe('reject')
    const f = gw.review('find_contact', { name: 'Ada' }, owner)
    if (f.kind === 'run') await gw.execute(f.id)
    const s = gw.review('send_message', { to: '+2348012345678', text: 'Running late, there by 3' }, owner)
    expect(s.kind).toBe('confirm')
    if (s.kind === 'confirm') expect(s.approval.summary).toBe('Send iMessage to Ada Obi (+2348012345678): "Running late, there by 3"')
    expect(readFileSync(audit, 'utf8')).not.toContain('Running late')
    expect(readFileSync(audit, 'utf8')).toContain('Send iMessage to Ada Obi')
  })

  it('a sent message needs the approval; spoken "yes" from an unverified voice is not enough', async () => {
    const { gw, calls } = setup({ findContact: JSON.stringify([{ name: 'Ada Obi', phones: [{ label: 'mobile', value: '+2348012345678' }], emails: [] }]) })
    const f = gw.review('find_contact', { name: 'Ada' }, owner)
    if (f.kind === 'run') await gw.execute(f.id)
    const s = gw.review('send_message', { to: '+2348012345678', text: 'hi' }, owner)
    if (s.kind !== 'confirm') throw new Error('expected confirm')
    await expect(gw.execute(s.approval.id)).rejects.toThrow('Not approved')
    expect(gw.answerByVoice(s.approval.id, 'yes', false)).toBe('needs-click')
    expect(gw.answerByVoice(s.approval.id, 'yes', true)).toBe('approved')
    await gw.execute(s.approval.id)
    expect(calls.at(-1)).toEqual({ lang: 'AppleScript', script: SCRIPTS.sendMessage, args: ['+2348012345678', 'hi', 'iMessage'] })
  })
})

describe('Spotify and clipboard', () => {
  it('spotify: fixed commands, no approval, URI validated, volume only with "volume"', async () => {
    const calls: string[][] = []
    const gw = new Gateway(
      [spotifyTool(async (_l, script, args) => (calls.push(args), expect(script).toBe(SCRIPTS.spotify), '{"state":"playing"}'))] as ToolDef<never>[],
      new AuditLog(null),
      Date.now,
      60_000
    )
    const ok = async (args: unknown): Promise<unknown> => {
      const r = gw.review('spotify', args, owner)
      if (r.kind !== 'run') throw new Error(r.kind)
      return gw.execute(r.id)
    }
    expect(await ok({ command: 'pause' })).toEqual({ state: 'playing' })
    await ok({ command: 'volume', volume: 30 })
    await ok({ command: 'playUri', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' })
    expect(calls).toEqual([['pause', ''], ['volume', '30'], ['playUri', 'spotify:track:4uLU6hMCjMI75M1A2tKUQC']])
    for (const bad of [
      { command: 'playUri', uri: 'spotify:track:x"; do shell script "rm' },
      { command: 'playUri', uri: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' },
      { command: 'playUri' },
      { command: 'volume', volume: 150 },
      { command: 'pause', volume: 10 },
      { command: 'deletePlaylist' }
    ]) {
      expect(gw.review('spotify', bad, owner).kind, JSON.stringify(bad)).toBe('reject')
    }
  })

  it('clipboard: no approval only when the owner asked in their own words', async () => {
    let board = 'copied text'
    const gw = new Gateway(clipboardTools({ read: async () => board, write: async (t) => void (board = t) }) as ToolDef<never>[], new AuditLog(null), Date.now, 60_000)
    const asked: Origin = { channel: 'voice', verified: true, request: 'summarize what I copied' }
    const r = gw.review('read_clipboard', {}, asked)
    expect(r.kind).toBe('run')
    if (r.kind === 'run') expect(await gw.execute(r.id)).toEqual({ text: 'copied text', truncated: false })
    expect(gw.review('read_clipboard', {}, { ...asked, request: 'what is the weather' }).kind).toBe('confirm') // not asked
    expect(gw.review('read_clipboard', {}, { ...asked, verified: false }).kind).toBe('confirm') // another voice
    const w = gw.review('write_clipboard', { text: 'new text' }, { channel: 'text', verified: null, request: 'put that on my clipboard' })
    expect(w.kind).toBe('run')
    if (w.kind === 'run') await gw.execute(w.id)
    expect(board).toBe('new text')
    expect(gw.review('write_clipboard', { text: 'x' }, { channel: 'text', verified: null, request: 'rewrite this' }).kind).toBe('confirm')
  })
})

describe('Claude Code launcher', () => {
  it('committed config/launcher.json is valid and off by default (no binary, no projects)', () => {
    expect(loadJsonConfig(join(__dirname, '../../../config/launcher.json'), LauncherConfig)).toEqual({ claudeBinary: '', projects: {} })
    expect(LauncherConfig.safeParse({ claudeBinary: 'claude', projects: {} }).success).toBe(false) // must be absolute
  })

  it('opens only allowlisted projects, with config values as arguments, no approval', async () => {
    const calls: string[][] = []
    const tool = claudeCodeTool(async (_l, script, args) => (calls.push(args), expect(script).toBe(SCRIPTS.claudeCode), '{}'), '/Users/o', {
      claudeBinary: '/bin/claude',
      projects: { Acme: 'Code/acme' }
    })
    const gw = new Gateway([tool], new AuditLog(null), Date.now, 60_000)
    const r = gw.review('open_claude_code', { project: 'acme' }, owner)
    expect(r.kind).toBe('run')
    if (r.kind === 'run') expect(await gw.execute(r.id)).toEqual({ opened: 'Acme', folder: '~/Code/acme' })
    expect(calls).toEqual([['/Users/o/Code/acme', '/bin/claude']])
    for (const project of ['Secrets', '../..', 'Acme; rm -rf ~', '~/Code/acme']) {
      expect(gw.review('open_claude_code', { project }, owner).kind, project).toBe('reject')
    }
  })

  it('config refuses absolute, hidden or ../ project paths', () => {
    for (const p of ['/etc', '~/x', 'Code/../..', '.ssh']) {
      expect(LauncherConfig.safeParse({ claudeBinary: '/bin/claude', projects: { X: p } }).success, p).toBe(false)
    }
  })
})

