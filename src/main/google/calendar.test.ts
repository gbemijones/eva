import { describe, expect, it } from 'vitest'
import type { calendar_v3 } from 'googleapis'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { calendarTools, longDate, whenText, zonedInstant } from './calendar'
import { rundownRequest } from '../ai/rundown'

const TZ = 'Europe/Paris'
const NOW = new Date('2026-11-23T20:00:00Z') // Monday 23 November, 21:00 in Paris
const origin = { channel: 'text' as const, verified: null }
const signal = new AbortController().signal

function fakeCalendar(opts: { insertError?: { status?: number; message: string }; storedAfterError?: boolean } = {}) {
  const store = new Map<string, calendar_v3.Schema$Event>([
    [
      'ev1abc',
      {
        id: 'ev1abc',
        summary: 'Team sync',
        start: { dateTime: '2026-11-24T10:00:00+01:00' },
        end: { dateTime: '2026-11-24T11:00:00+01:00' },
        organizer: { self: true },
        attendees: [{ email: 'me@x.com', self: true }, { email: 'ana@x.com' }]
      }
    ],
    ['ev2abc', { id: 'ev2abc', summary: 'Lunch', start: { dateTime: '2026-11-24T13:00:00+01:00' }, end: { dateTime: '2026-11-24T14:00:00+01:00' }, transparency: 'opaque' }],
    ['ev3abc', { id: 'ev3abc', summary: 'Holiday', start: { date: '2026-11-24' }, end: { date: '2026-11-25' } }]
  ])
  const calls: string[] = []
  const notFound = (): never => {
    throw Object.assign(new Error('Not Found'), { status: 404 })
  }
  // Google resolves a local dateTime in its timeZone and stores an absolute time; doing the same
  // keeps these tests independent of the machine's time zone.
  const absolute = (t?: calendar_v3.Schema$EventDateTime): calendar_v3.Schema$EventDateTime | undefined =>
    t?.dateTime && t.timeZone && !/(Z|[+-]\d\d:\d\d)$/.test(t.dateTime)
      ? { ...t, dateTime: zonedInstant(t.dateTime.slice(0, 10), t.dateTime.slice(11, 16), t.timeZone).toISOString() }
      : t
  const stored = (b: calendar_v3.Schema$Event): calendar_v3.Schema$Event => ({
    ...b,
    ...(b.start ? { start: absolute(b.start) } : {}),
    ...(b.end ? { end: absolute(b.end) } : {})
  })
  const api = {
    events: {
      list: async (p: { maxResults?: number }) => {
        calls.push('list')
        return { data: { timeZone: TZ, items: p.maxResults === 1 ? [] : [...store.values()] } }
      },
      get: async (p: { eventId: string }) => {
        calls.push(`get:${p.eventId.slice(0, 3)}`)
        return { data: store.get(p.eventId) ?? notFound() }
      },
      insert: async (p: { sendUpdates: string; requestBody: calendar_v3.Schema$Event }) => {
        calls.push(`insert:${p.sendUpdates}`)
        if (opts.insertError) {
          if (opts.storedAfterError) store.set(p.requestBody.id!, { ...stored(p.requestBody), organizer: { self: true } })
          throw Object.assign(new Error(opts.insertError.message), { status: opts.insertError.status })
        }
        store.set(p.requestBody.id!, { ...stored(p.requestBody), organizer: { self: true } })
        return { data: store.get(p.requestBody.id!) }
      },
      patch: async (p: { eventId: string; sendUpdates: string; requestBody: calendar_v3.Schema$Event }) => {
        calls.push(`patch:${p.sendUpdates}`)
        const cur = store.get(p.eventId)!
        store.set(p.eventId, { ...cur, ...stored(p.requestBody) })
        return { data: store.get(p.eventId) }
      },
      delete: async (p: { eventId: string; sendUpdates: string }) => {
        calls.push(`delete:${p.sendUpdates}`)
        store.delete(p.eventId)
        return { data: {} }
      }
    }
  } as unknown as calendar_v3.Calendar
  const tools = calendarTools({ calendar: () => api, guard: (fn) => fn(), now: () => NOW })
  const run = (name: string, args: unknown) => (tools.find((t) => t.name === name) as unknown as ToolDef<unknown>).run(args, signal)
  const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  return { tools, run, gw, calls, store }
}

describe('calendar time handling', () => {
  it('converts wall-clock times in a time zone, across a daylight-saving change', () => {
    expect(zonedInstant('2026-11-27', '14:00', TZ).toISOString()).toBe('2026-11-27T13:00:00.000Z')
    expect(zonedInstant('2026-03-07', '09:00', 'America/New_York').toISOString()).toBe('2026-03-07T14:00:00.000Z') // EST
    expect(zonedInstant('2026-03-09', '09:00', 'America/New_York').toISOString()).toBe('2026-03-09T13:00:00.000Z') // EDT
  })

  it('shows the resolved weekday and date', () => {
    expect(longDate('2026-11-27')).toBe('Friday 27 November 2026')
    expect(whenText({ date: '2026-11-27', start: '14:00', end: '15:00' }, TZ)).toBe('Friday 27 November 2026, 14:00 to 15:00 (Europe/Paris)')
    expect(whenText({ date: '2026-12-24', allDay: true, endDate: '2026-12-26' }, TZ)).toBe('Thursday 24 December 2026 to Saturday 26 December 2026, all day')
  })
})

describe('calendar tools', () => {
  it('lists events in the calendar time zone with today resolved there', async () => {
    const c = fakeCalendar()
    const r = (await c.run('list_events', { from: '2026-11-24' })) as { timeZone: string; todayDate: string; events: Array<{ title: string; start?: string; allDay?: boolean }> }
    expect(r.timeZone).toBe(TZ)
    expect(r.todayDate).toBe('2026-11-23')
    expect(r.events.map((e) => [e.title, e.start ?? 'all day'])).toEqual([
      ['Team sync', '10:00'],
      ['Lunch', '13:00'],
      ['Holiday', 'all day']
    ])
  })

  it('finds free gaps, ignoring all-day events', async () => {
    const c = fakeCalendar()
    expect(await c.run('find_free_time', { date: '2026-11-24' })).toMatchObject({ free: ['09:00-10:00', '11:00-13:00', '14:00-18:00'] })
  })

  it('create is a Write: needs the time zone first, then a confirmation card with the resolved date and guests', async () => {
    const c = fakeCalendar()
    const args = { title: 'Dentist', date: '2026-11-27', start: '14:00', end: '15:00', attendees: ['ana@x.com'] }
    expect(c.gw.review('create_event', args, origin)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('list_events') })
    await c.run('list_events', { from: '2026-11-24' })
    const r = c.gw.review('create_event', args, origin)
    expect(r.kind).toBe('confirm')
    if (r.kind !== 'confirm') return
    expect(r.approval.summary).toBe('Create "Dentist" on Friday 27 November 2026, 14:00 to 15:00 (Europe/Paris), inviting 1 guest')
    expect(r.approval.preview).toContain('Guests: ana@x.com (Google will email them invitations)')
    expect(c.gw.review('create_event', { ...args, end: '13:00' }, origin).kind).toBe('reject') // end before start
    expect(await c.run('create_event', args)).toMatchObject({ created: true, when: 'Friday 27 November 2026, 14:00 to 15:00 (Europe/Paris)', guestsInvited: 1 })
    expect(c.calls.filter((x) => x.startsWith('insert'))).toEqual(['insert:all'])
  })

  it('an uncertain create is checked by id, never retried', async () => {
    const landed = fakeCalendar({ insertError: { message: 'socket hang up' }, storedAfterError: true })
    await landed.run('list_events', { from: '2026-11-24' })
    expect(await landed.run('create_event', { title: 'Call', date: '2026-11-27', start: '09:00', end: '09:30' })).toMatchObject({ created: true })
    expect(landed.calls.filter((x) => x.startsWith('insert'))).toHaveLength(1)

    const lost = fakeCalendar({ insertError: { status: 503, message: 'backend error' } })
    await lost.run('list_events', { from: '2026-11-24' })
    await expect(lost.run('create_event', { title: 'Call', date: '2026-11-27', start: '09:00', end: '09:30' })).rejects.toThrow('nothing was duplicated')
    expect(lost.calls.filter((x) => x.startsWith('insert'))).toHaveLength(1)

    const bad = fakeCalendar({ insertError: { status: 400, message: 'Bad Request' } })
    await bad.run('list_events', { from: '2026-11-24' })
    await expect(bad.run('create_event', { title: 'Call', date: '2026-11-27', start: '09:00', end: '09:30' })).rejects.toThrow('Bad Request')
  })

  it('update and delete only act on events Eva listed, show before and after, and notify guests', async () => {
    const c = fakeCalendar()
    expect(c.gw.review('update_event', { id: 'ev1abc', title: 'Standup' }, origin).kind).toBe('reject')
    await c.run('list_events', { from: '2026-11-24' })
    expect(c.gw.review('update_event', { id: 'ev1abc', start: '11:00' }, origin).kind).toBe('reject') // time change needs date, start, end
    const u = c.gw.review('update_event', { id: 'ev1abc', date: '2026-11-24', start: '15:00', end: '16:00' }, origin)
    expect(u.kind).toBe('confirm')
    if (u.kind === 'confirm') {
      expect(u.approval.summary).toBe('Change "Team sync" (Tuesday 24 November 2026, 10:00 to 11:00 (Europe/Paris)): time to Tuesday 24 November 2026, 15:00 to 16:00 (Europe/Paris)')
      expect(u.approval.preview).toContain('Google will email the guests')
    }
    expect(await c.run('update_event', { id: 'ev1abc', title: 'Standup' })).toMatchObject({ updated: true, title: 'Standup' })
    expect(c.calls).toContain('patch:all')
    const del = c.gw.review('delete_event', { id: 'ev2abc' }, origin)
    expect(del.kind).toBe('confirm')
    if (del.kind === 'confirm') expect(del.approval.summary).toBe('Delete "Lunch" (Tuesday 24 November 2026, 13:00 to 14:00 (Europe/Paris)).')
    expect(await c.run('delete_event', { id: 'ev2abc' })).toMatchObject({ deleted: true })
    expect(c.calls).toContain('delete:none')
  })

  it("the rundown adds today's calendar only when Google is connected", () => {
    const news = { topics: ['AI'], preferredSources: [], regions: [], spokenSentences: 6, maxSearches: 2 }
    expect(rundownRequest('my rundown', news, true)).toContain('call list_events for today')
    expect(rundownRequest('my rundown', news, false)).toContain('calendar is not connected')
  })
})
