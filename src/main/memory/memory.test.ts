import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ftsQuery, openDb } from './db'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { HistoryStore, MemoryStore } from './store'
import { detectRememberIntent, saveMemoryTool } from './tool'

describe('openDb', () => {
  it('uses WAL, enforces foreign keys and migrates once', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eva-db-')), 'eva.db')
    const db = openDb(file)
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(db.pragma('user_version', { simple: true })).toBe(3)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    db.close()
    const again = openDb(file) // reopening does not re-run migrations
    expect(again.pragma('user_version', { simple: true })).toBe(3)
    again.close()
  })
})

describe('ftsQuery', () => {
  it('quotes words and drops FTS syntax and stopwords', () => {
    expect(ftsQuery('I prefer concise reports')).toBe('"prefer" OR "concise" OR "reports"')
    expect(ftsQuery('NEAR(a b) OR "x" * -y:z')).toBe('"near"') // operators become plain quoted words
    expect(ftsQuery('the a of')).toBeNull()
  })
})

describe('MemoryStore', () => {
  it('adds, finds by relevance, edits and deletes (index entry included)', () => {
    const m = new MemoryStore(openDb(':memory:'))
    const a = m.add('I prefer concise reports', 'said "remember this"')
    m.add('Acme launches in March', 'approved proposal', 'work')
    expect(m.search('write me a concise report')[0]?.id).toBe(a.id)
    expect(m.search('when does Acme launch')[0]?.content).toBe('Acme launches in March')
    expect(m.update(a.id, 'I prefer short, concise reports', 'style')?.category).toBe('style')
    expect(m.search('short')[0]?.id).toBe(a.id)
    expect(m.delete(a.id)).toBe(true)
    expect(m.search('concise')).toEqual([])
    expect(m.list().map((x) => x.content)).toEqual(['Acme launches in March'])
  })

  it('caps retrieval and never returns the whole table', () => {
    const m = new MemoryStore(openDb(':memory:'))
    for (let i = 0; i < 20; i++) m.add(`note ${i} about pricing`, 'test')
    expect(m.search('pricing', 5)).toHaveLength(5)
    expect(m.search('')).toEqual([])
  })
})

describe('save_memory through the gateway', () => {
  const setup = () => {
    const store = new MemoryStore(openDb(':memory:'))
    const gw = new Gateway([saveMemoryTool(store) as ToolDef<never>], new AuditLog(null), Date.now, 60_000)
    return { store, gw }
  }
  const args = { content: 'I prefer concise reports', category: 'preference' }

  it('saves directly when the owner typed "remember"', async () => {
    const { store, gw } = setup()
    const r = gw.review('save_memory', args, { channel: 'text', verified: null, explicitMemory: true })
    expect(r.kind).toBe('run')
    if (r.kind === 'run') await gw.execute(r.id)
    expect(store.list()[0]).toMatchObject({ content: 'I prefer concise reports', source: 'You asked Eva to remember this' })
  })

  it('a proposal without the owner asking needs approval; nothing is saved until then', async () => {
    const { store, gw } = setup()
    const r = gw.review('save_memory', args, { channel: 'text', verified: null })
    expect(r.kind).toBe('confirm')
    expect(store.list()).toEqual([])
    if (r.kind !== 'confirm') return
    gw.answerByClick(r.approval.id, true)
    await gw.execute(r.approval.id)
    expect(store.list()[0]?.source).toBe("You approved Eva's proposal")
  })

  it('a spoken "remember" from an unverified voice still needs approval', () => {
    const { gw } = setup()
    expect(gw.review('save_memory', args, { channel: 'voice', verified: false, explicitMemory: true }).kind).toBe('confirm')
    expect(gw.review('save_memory', args, { channel: 'voice', verified: null, explicitMemory: true }).kind).toBe('confirm')
    expect(gw.review('save_memory', args, { channel: 'voice', verified: true, explicitMemory: true }).kind).toBe('run')
  })

  it('detects remember intent in the owner words only', () => {
    expect(detectRememberIntent('Remember that I prefer concise reports')).toBe(true)
    expect(detectRememberIntent("don't forget my mum's birthday is in May")).toBe(true)
    expect(detectRememberIntent('what is on my calendar')).toBe(false)
  })
})

describe('HistoryStore', () => {
  it('stores, searches, summarizes after retention and deletes', () => {
    let now = new Date('2026-10-01T10:00:00Z')
    const h = new HistoryStore(openDb(':memory:'), () => now)
    const old = h.startConversation()
    h.add(old, 'you', 'what did we decide about pricing')
    h.add(old, 'eva', 'Twenty dollars a month.')
    now = new Date('2026-11-20T10:00:00Z')
    const recent = h.startConversation()
    h.add(recent, 'you', 'remind me about the launch')
    expect(h.search('pricing').map((m) => m.conversationId)).toEqual([old])
    expect(h.dueForSummary(30).map((c) => c.id)).toEqual([old])
    h.summarize(old, 'Talked about pricing: $20 a month.')
    expect(h.messages(old)).toEqual([])
    expect(h.search('pricing')).toEqual([])
    expect(h.conversations().find((c) => c.id === old)?.summary).toContain('$20')
    expect(h.dueForSummary(30)).toEqual([])
    expect(h.deleteConversation(recent)).toBe(true)
    h.deleteAll()
    expect(h.conversations()).toEqual([])
  })
})
