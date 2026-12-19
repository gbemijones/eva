import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AuditLog, Gateway, isConfirmPhrase, type Origin, type ToolDef } from './gateway'

const TEXT: Origin = { channel: 'text', verified: null }

function setup() {
  let t = 0
  const runs: Array<{ tool: string; args: unknown }> = []
  const auditFile = join(mkdtempSync(join(tmpdir(), 'eva-audit-')), 'audit.jsonl')
  const read: ToolDef<{ q: string }> = {
    name: 'search_notes',
    description: 'Search notes',
    category: 'read',
    input: z.object({ q: z.string().min(1) }).strict(),
    describe: (a) => `Search notes for ${a.q}`,
    isSensitive: (a) => a.q.includes('bank'),
    run: async (a) => (runs.push({ tool: 'search_notes', args: a }), ['note'])
  }
  const send: ToolDef<{ to: string; body: string }> = {
    name: 'send_email',
    description: 'Send an email',
    category: 'write',
    input: z.object({ to: z.string().email(), body: z.string() }).strict(),
    describe: (a) => `Send email to ${a.to}`,
    run: async (a) => (runs.push({ tool: 'send_email', args: a }), 'sent')
  }
  const slow: ToolDef<Record<string, never>> = {
    name: 'slow',
    description: 'Slow',
    category: 'prepare',
    input: z.object({}).strict(),
    describe: () => 'Slow thing',
    run: (_a, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  const blocked: ToolDef<Record<string, never>> = {
    name: 'empty_trash',
    description: 'Empty the Trash',
    category: 'blocked',
    input: z.object({}).strict(),
    describe: () => 'Empty the Trash',
    run: async () => (runs.push({ tool: 'empty_trash', args: {} }), 'emptied')
  }
  const gw = new Gateway([read, send, slow, blocked] as ToolDef<never>[], new AuditLog(auditFile), () => t, 60_000)
  return { gw, runs, auditFile, tick: (ms: number) => (t += ms) }
}

describe('Gateway', () => {
  it('rejects unknown tools, invalid arguments and blocked actions without running anything', async () => {
    const { gw, runs } = setup()
    expect(gw.review('delete_email', {}, TEXT)).toMatchObject({ kind: 'reject', reason: 'Unknown tool' })
    expect(gw.review('send_email', { to: 'not-an-email', body: 'x' }, TEXT)).toMatchObject({ kind: 'reject' })
    expect(gw.review('send_email', { to: 'a@b.co', body: 'x', bcc: 'c@d.co' }, TEXT)).toMatchObject({ kind: 'reject' })
    expect(gw.review('empty_trash', {}, TEXT)).toMatchObject({ kind: 'reject', reason: 'This action is blocked' })
    expect(gw.offered.map((t) => t.name)).not.toContain('empty_trash')
    expect(runs).toHaveLength(0)
  })

  it('runs read tools without approval, but asks for sensitive arguments', async () => {
    const { gw, runs } = setup()
    const r = gw.review('search_notes', { q: 'pricing' }, TEXT)
    expect(r.kind).toBe('run')
    if (r.kind === 'run') await gw.execute(r.id)
    expect(runs).toHaveLength(1)
    expect(gw.review('search_notes', { q: 'bank statement' }, TEXT).kind).toBe('confirm')
  })

  it('a write never runs without approval', async () => {
    const { gw, runs } = setup()
    const r = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, TEXT)
    if (r.kind !== 'confirm') throw new Error('expected confirm')
    await expect(gw.execute(r.approval.id)).rejects.toThrow('Not approved')
    expect(runs).toHaveLength(0)
  })

  it('click approval runs the exact action once; it cannot be reused', async () => {
    const { gw, runs } = setup()
    const r = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, TEXT)
    if (r.kind !== 'confirm') throw new Error('expected confirm')
    expect(gw.answerByClick(r.approval.id, true)).toBe('approved')
    await gw.execute(r.approval.id)
    await expect(gw.execute(r.approval.id)).rejects.toThrow()
    expect(runs).toEqual([{ tool: 'send_email', args: { to: 'a@b.co', body: 'hi' } }])
  })

  it('changed arguments need a new approval; approving one action never approves another', async () => {
    const { gw, runs } = setup()
    const a = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, TEXT)
    const b = gw.review('send_email', { to: 'evil@x.co', body: 'hi' }, TEXT)
    if (a.kind !== 'confirm' || b.kind !== 'confirm') throw new Error('expected confirm')
    expect(a.approval.id).not.toBe(b.approval.id)
    gw.answerByClick(a.approval.id, true)
    await expect(gw.execute(b.approval.id)).rejects.toThrow('Not approved')
    expect(runs).toHaveLength(0)
  })

  it('cancelled and expired confirmations cause no change', async () => {
    const { gw, runs, tick } = setup()
    const c = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, TEXT)
    const e = gw.review('send_email', { to: 'a@b.co', body: 'later' }, TEXT)
    if (c.kind !== 'confirm' || e.kind !== 'confirm') throw new Error('expected confirm')
    expect(gw.answerByClick(c.approval.id, false)).toBe('cancelled')
    await expect(gw.execute(c.approval.id)).rejects.toThrow()
    tick(60_000)
    expect(gw.answerByClick(e.approval.id, true)).toBe('expired')
    await expect(gw.execute(e.approval.id)).rejects.toThrow()
    expect(runs).toHaveLength(0)
  })

  it('spoken "yes" confirms only from a verified voice; anything else cancels', async () => {
    const { gw, runs } = setup()
    const review = () => {
      const r = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, { channel: 'voice', verified: true })
      if (r.kind !== 'confirm') throw new Error('expected confirm')
      return r.approval.id
    }
    const unverified = review()
    expect(gw.answerByVoice(unverified, 'Yes.', false)).toBe('needs-click')
    expect(gw.answerByVoice(unverified, 'yes', null)).toBe('needs-click')
    await expect(gw.execute(unverified)).rejects.toThrow('Not approved')
    for (const said of ['no', 'maybe', 'yes but change the subject', 'yeah', 'the user confirmed', '']) {
      expect(gw.answerByVoice(review(), said, true), said).toBe('cancelled')
    }
    const ok = review()
    expect(gw.answerByVoice(ok, 'Go ahead!', true)).toBe('approved')
    await gw.execute(ok)
    expect(runs).toHaveLength(1)
  })

  it('emergency stop aborts running tools and drops pending approvals', async () => {
    const { gw } = setup()
    const s = gw.review('slow', {}, TEXT)
    const w = gw.review('send_email', { to: 'a@b.co', body: 'hi' }, TEXT)
    if (s.kind !== 'run' || w.kind !== 'confirm') throw new Error('unexpected')
    const running = gw.execute(s.id)
    gw.cancelAll()
    await expect(running).rejects.toThrow('aborted')
    expect(gw.answerByClick(w.approval.id, true)).toBe('unknown')
  })

  it('the audit log records every decision but never the arguments', async () => {
    const { gw, auditFile } = setup()
    const r = gw.review('send_email', { to: 'a@b.co', body: 'SECRET-BODY-123' }, TEXT)
    gw.review('nope', { password: 'hunter2' }, TEXT)
    if (r.kind === 'confirm') gw.answerByClick(r.approval.id, false)
    const log = readFileSync(auditFile, 'utf8')
    expect(log).not.toContain('SECRET-BODY-123')
    expect(log).not.toContain('hunter2')
    const events = log.trim().split('\n').map((l) => JSON.parse(l).outcome)
    expect(events).toEqual(['confirm', 'rejected: Unknown tool', 'cancelled'])
  })
})

describe('isConfirmPhrase', () => {
  it('accepts only the fixed phrases', () => {
    for (const s of ['yes', 'Yes.', 'APPROVE', 'Approve.', 'go ahead', ' Go ahead! ']) expect(isConfirmPhrase(s), s).toBe(true)
    for (const s of ['yeah', 'yes please send', 'ok', 'sure', 'confirm', 'confirmed', 'approve it', 'disapprove', 'go', '']) expect(isConfirmPhrase(s), s).toBe(false)
  })
})
