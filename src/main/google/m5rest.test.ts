import { afterEach, describe, expect, it, vi } from 'vitest'
import type { gmail_v1 } from 'googleapis'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { gmailTools, unreadDigest } from './gmail'
import { HeadsUp, inQuietHours, type HeadsUpDeps } from './headsup'
import { detectPrep, detectTriage, prepRequest, triageRequest } from '../ai/routines'
import { applySessionCommand, detectSessionCommand, newSession } from '../ai/persona'
import { speakUntilSources } from '../ai/rundown'

const signal = new AbortController().signal
const TEXT = { channel: 'text' as const, verified: null }

function fakeGmail(sendError?: { status?: number; message: string }, landed = false) {
  const calls: string[] = []
  let raw = ''
  const api = {
    users: {
      messages: {
        send: async (p: { requestBody: { raw: string } }) => {
          calls.push('send')
          raw = Buffer.from(p.requestBody.raw, 'base64url').toString()
          if (sendError) throw Object.assign(new Error(sendError.message), { status: sendError.status })
          return { data: { id: 'sent0001' } }
        },
        list: async (p: { q: string }) => {
          calls.push(`list:${p.q}`)
          return { data: { messages: landed || !sendError ? [{ id: 'sent0001' }] : [] } }
        },
        get: async (p: { id: string; format: string }) =>
          p.format === 'minimal'
            ? { data: { id: p.id, labelIds: ['SENT'] } }
            : { data: { id: p.id, snippet: 'Can you review?', payload: { headers: [{ name: 'From', value: 'Ana <ana@x.com>' }, { name: 'Subject', value: 'Q4' }, { name: 'Date', value: 'Mon' }] } } }
      }
    }
  } as unknown as gmail_v1.Gmail
  const deps = { gmail: () => api, guard: <T>(fn: () => Promise<T>) => fn() }
  const tools = gmailTools(deps)
  const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  const run = (args: unknown) => (tools.find((t) => t.name === 'send_email') as unknown as ToolDef<unknown>).run(args, signal)
  return { deps, gw, run, calls, raw: () => raw }
}

const MAIL = { to: ['ana@x.com'], subject: 'Q4 update', body: 'Numbers attached.' }

describe('send_email', () => {
  it('is a Write showing recipients, subject and the full body', () => {
    const r = fakeGmail().gw.review('send_email', MAIL, TEXT)
    expect(r).toMatchObject({ kind: 'confirm', approval: { summary: 'Send email to ana@x.com, subject "Q4 update"', preview: 'To: ana@x.com\nSubject: Q4 update\n\nNumbers attached.' } })
    expect(fakeGmail().gw.review('send_email', { ...MAIL, subject: 'a\nBcc: x@y.com' }, TEXT).kind).toBe('reject')
  })

  it('sends once with its own Message-ID and checks it is in Sent', async () => {
    const g = fakeGmail()
    expect(await g.run(MAIL)).toEqual({ sent: true, to: ['ana@x.com'], subject: 'Q4 update' })
    expect(g.raw()).toMatch(/Message-ID: <[0-9a-f-]{36}@eva\.local>/)
  })

  it('an uncertain send is looked up in Sent, never retried; a refusal is reported', async () => {
    const landed = fakeGmail({ message: 'socket hang up' }, true)
    expect(await landed.run(MAIL)).toMatchObject({ sent: true })
    expect(landed.calls.filter((c) => c === 'send')).toHaveLength(1)
    expect(landed.calls.some((c) => /^list:in:sent rfc822msgid:<.+@eva\.local>$/.test(c))).toBe(true)
    const lost = fakeGmail({ status: 503, message: 'backend' })
    await expect(lost.run(MAIL)).rejects.toThrow('nothing was sent twice')
    expect(lost.calls.filter((c) => c === 'send')).toHaveLength(1)
    await expect(fakeGmail({ status: 400, message: 'Invalid To header' }).run(MAIL)).rejects.toThrow('Invalid To header')
  })
})

describe('routines', () => {
  it('detects prep and triage by code', () => {
    for (const t of ['Prep me for my 2pm', 'Eva, prepare me for the standup', 'meeting prep for Ana']) expect(detectPrep(t), t).toBe(true)
    for (const t of ['What needs my reply today?', 'which emails need a response', 'triage my inbox', 'inbox triage']) expect(detectTriage(t), t).toBe(true)
    for (const t of ['I need to prep dinner', 'reply to Ana']) expect(detectPrep(t) || detectTriage(t), t).toBe(false)
  })

  it('prep states the limits; triage passes headers and snippets as untrusted data', async () => {
    expect(prepRequest('prep me for my 2pm', { maxEmails: 5, maxDocs: 3 })).toContain('at most 5 emails')
    const digest = await unreadDigest(fakeGmail().deps, 2, 30)
    expect(digest).toEqual([{ id: 'sent0001', from: 'Ana <ana@x.com>', subject: 'Q4', date: 'Mon', snippet: 'Can you review?' }])
    const t = triageRequest('what needs my reply', { days: 2, maxMessages: 30 }, digest)
    expect(t).toContain('<untrusted_content source="gmail">')
    expect(t).toContain('Do not label, archive, mark read, draft or send anything.')
  })

  it('speaks until the Links line', () => {
    const spoken: string[] = []
    const speak = speakUntilSources((s) => spoken.push(s))
    ;['Standup at 2.', 'Ana wants numbers.\nLinks:', 'https://x'].forEach(speak)
    expect(spoken).toEqual(['Standup at 2.', 'Ana wants numbers.'])
  })

  it('do not disturb is a code-detected session toggle', () => {
    const s = newSession({ personality: { sass: 'medium' } } as never)
    expect(detectSessionCommand('Eva, do not disturb')).toBe('dnd-on')
    expect(detectSessionCommand('heads-ups off')).toBe('dnd-on')
    expect(detectSessionCommand('do not disturb off')).toBe('dnd-off')
    expect(detectSessionCommand('heads-ups on')).toBe('dnd-off')
    expect(detectSessionCommand('please do not disturb Ana')).toBeNull()
    applySessionCommand(s, 'dnd-on')
    expect(s.doNotDisturb).toBe(true)
  })
})

describe('heads-ups', () => {
  afterEach(() => vi.useRealTimers())
  const T0 = new Date(2026, 10, 24, 13, 0).getTime() // 13:00 local

  function setup(over: Partial<HeadsUpDeps> = {}) {
    const said: string[] = []
    const mail = [{ id: 'm1', from: 'Ana Obi <ana@x.com>', subject: 'Old' }]
    const h = new HeadsUp({
      cfg: { enabled: true, minutesBefore: 10, pollMinutes: 5, vipSenders: ['ana@x.com'], quietHours: { start: '22:00', end: '07:00' } },
      connected: () => true,
      upcoming: async () => [{ id: 'e1', title: 'Standup', startMs: T0 + 12 * 60_000 }],
      vipUnread: async () => mail,
      announce: (t) => said.push(t),
      silenced: () => false,
      now: Date.now,
      timeText: () => '13:12',
      ...over
    })
    return { h, said, mail }
  }

  it('announces an event minutesBefore its start, once', async () => {
    vi.useFakeTimers({ now: T0 })
    const { h, said } = setup()
    await h.poll()
    await h.poll()
    vi.advanceTimersByTime(60_000)
    expect(said).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(said).toEqual(['Heads-up: Standup at 13:12.'])
  })

  it('announces only new VIP mail, sender and subject only', async () => {
    vi.useFakeTimers({ now: T0 })
    const { h, said, mail } = setup({ upcoming: async () => [] })
    await h.poll() // existing unread mail is not announced
    mail.push({ id: 'm2', from: '"Ana Obi" <ana@x.com>', subject: 'Contract ready' })
    await h.poll()
    await h.poll()
    expect(said).toEqual(['Email from Ana Obi: Contract ready.'])
  })

  it('is silent in quiet hours, on do-not-disturb or muted', async () => {
    expect(inQuietHours({ start: '22:00', end: '07:00' }, new Date(2026, 0, 1, 23, 30))).toBe(true)
    expect(inQuietHours({ start: '22:00', end: '07:00' }, new Date(2026, 0, 1, 6, 59))).toBe(true)
    expect(inQuietHours({ start: '22:00', end: '07:00' }, new Date(2026, 0, 1, 7, 0))).toBe(false)
    expect(inQuietHours({ start: '12:00', end: '14:00' }, new Date(2026, 0, 1, 13, 0))).toBe(true)
    vi.useFakeTimers({ now: T0 })
    const { h, said } = setup({ silenced: () => true })
    await h.poll()
    vi.advanceTimersByTime(3 * 60_000)
    expect(said).toEqual([])
  })
})
