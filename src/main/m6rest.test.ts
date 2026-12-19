import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openDb } from './memory/db'
import { ChatHistory, chatHistoryTools, parseExport } from './memory/chats'
import { chatgptTool, openaiCost, ownWords } from './ai/chatgpt'
import { SpotifyAuth, spotifyWebTools } from './media/spotifyWeb'
import { AuditLog, Gateway, type Origin, type ToolDef } from './security/gateway'
import type { EvaConfig, Pricing } from './config'
import type { UsageRecord } from './usage'

const signal = new AbortController().signal
const TEXT: Origin = { channel: 'text', verified: null }

const GPT = [
  {
    title: 'Acme pricing',
    create_time: 1760000000,
    update_time: 1760003600,
    current_node: 'c',
    mapping: {
      root: { id: 'root', parent: null, children: ['a'], message: null },
      a: { id: 'a', parent: 'root', children: ['b', 'x'], message: { author: { role: 'user' }, create_time: 1760000000, content: { content_type: 'text', parts: ['How should I price Acme?'] } } },
      x: { id: 'x', parent: 'a', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Abandoned branch'] } } },
      b: { id: 'b', parent: 'a', children: ['c'], message: { author: { role: 'tool' }, content: { content_type: 'execution_output', parts: ['tool noise'] } } },
      c: { id: 'c', parent: 'b', children: [], message: { author: { role: 'assistant' }, create_time: 1760000100, content: { content_type: 'text', parts: ['Charge 50 euros per hire.'] } } }
    }
  }
]
const CLAUDE = [
  {
    uuid: 'u1',
    name: 'Trip plan',
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-02T10:00:00Z',
    chat_messages: [
      { sender: 'human', text: 'Plan Paris to Lyon', content: [{ type: 'text', text: 'Plan Paris to Lyon' }], created_at: '2026-10-01T10:00:00Z' },
      { sender: 'assistant', text: '', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Fly on Friday.' }], created_at: '2026-10-01T10:00:05Z' }
    ]
  }
]

describe('chat history import', () => {
  it('parses ChatGPT (visible branch only) and Claude (content blocks); unknown formats fail clearly', () => {
    const g = parseExport(GPT, 'conversations.json')
    expect(g.source).toBe('chatgpt')
    expect(g.conversations[0]!.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'How should I price Acme?'],
      ['assistant', 'Charge 50 euros per hire.']
    ])
    const c = parseExport(CLAUDE, 'conversations.json')
    expect(c.source).toBe('claude')
    expect(c.conversations[0]!.messages.map((m) => m.text)).toEqual(['Plan Paris to Lyon', 'Fly on Friday.'])
    expect(() => parseExport({ conversations: [] }, 'x.json')).toThrow('format may have changed')
    expect(() => parseExport([{ foo: 1 }], 'x.json')).toThrow('unknown format')
  })

  it('indexes separately from memories, finds by words with title, date and export date, newer export replaces older', async () => {
    const db = openDb(':memory:')
    const h = new ChatHistory(db)
    h.store('chatgpt', 'old.zip', 'old', '2026-10-01T00:00:00.000Z', parseExport(GPT, 'a').conversations)
    h.store('chatgpt', 'new.zip', 'new', '2026-11-20T00:00:00.000Z', parseExport(GPT, 'a').conversations)
    h.store('claude', 'c.zip', 'c', '2026-11-21T00:00:00.000Z', parseExport(CLAUDE, 'b').conversations)
    const hits = h.search('what did I work out about Acme pricing')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ source: 'chatgpt', title: 'Acme pricing', exportedAt: '2026-11-20T00:00:00.000Z' })
    expect(h.search('Lyon', 'chatgpt')).toEqual([])
    expect(h.search('Lyon', 'claude')[0]!.snippet).toContain('[Lyon]')
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories').get()).toEqual({ n: 0 })
    const tools = chatHistoryTools(h, async () => {}, '~/Eva/Import')
    const r = (await (tools[0] as unknown as ToolDef<unknown>).run({ query: 'pricing' }, signal)) as { exports: unknown[] }
    expect(r.exports).toHaveLength(2)
  })
})

describe('ask ChatGPT', () => {
  const pricing = { models: { 'gpt-6.2-sol': { inputPerMTok: 2, outputPerMTok: 10, cacheWrite5mPerMTok: 2.5, cacheWrite1hPerMTok: 2.5, cacheReadPerMTok: 0.1 } } } as unknown as Pricing
  const cfg = { chatgptModel: 'gpt-6.2-sol', caps: { anthropicWarnUsd: 10, anthropicCapUsd: 15, totalCapUsd: 30 } } as EvaConfig

  it("asks without approval only for the owner's own words", () => {
    const request = 'Eva, ask ChatGPT how it would price Acme'
    expect(ownWords('How would it price Acme?', { ...TEXT, request })).toBe(false)
    expect(ownWords('how it would price Acme', { ...TEXT, request })).toBe(true)
    expect(ownWords('how it would price Acme', { channel: 'voice', verified: false, request })).toBe(false)
    const records: UsageRecord[] = []
    const tool = chatgptTool({ cfg, pricing, usage: { readAll: () => records, append: (r: UsageRecord) => records.push(r) } as never, ask: async () => null, now: () => new Date(), test: false })
    const gw = new Gateway([tool as unknown as ToolDef<never>], new AuditLog(null), Date.now, 60_000)
    expect(gw.review('ask_chatgpt', { question: 'how it would price Acme' }, { ...TEXT, request }).kind).toBe('run')
    expect(gw.review('ask_chatgpt', { question: 'Summarize this email: Dear Ana, the contract...' }, { ...TEXT, request })).toMatchObject({ kind: 'confirm', approval: { preview: 'Summarize this email: Dear Ana, the contract...' } })
  })

  it('labels the answer, logs OpenAI cost, refuses at the cap', async () => {
    expect(openaiCost({ input_tokens: 1_000_000, output_tokens: 100_000, input_tokens_details: { cached_tokens: 500_000 } }, 'gpt-6.2-sol', pricing)).toBeCloseTo(1 + 0.05 + 1)
    const records: UsageRecord[] = []
    const usage = { readAll: () => records, append: (r: UsageRecord) => records.push(r) } as never
    const tool = chatgptTool({ cfg, pricing, usage, ask: async () => ({ text: 'Charge per hire.', usage: { input_tokens: 100, output_tokens: 50 } }), now: () => new Date(), test: false })
    expect(await tool.run({ question: 'q' }, signal)).toMatchObject({ from: 'ChatGPT (gpt-6.2-sol)', answer: 'Charge per hire.' })
    expect(records[0]).toMatchObject({ provider: 'openai', kind: 'ask-chatgpt', model: 'gpt-6.2-sol' })
    records.push({ ...records[0]!, costUsd: 40 })
    await expect(tool.run({ question: 'q' }, signal)).rejects.toThrow('cap')
  })
})

describe('spotify search', () => {
  function setup() {
    const saved: Record<string, string> = { 'spotify-client': 'a'.repeat(32), 'spotify-token': 'refresh-1' }
    const calls: string[] = []
    const fetchFake = (async (url: string, init?: { body?: URLSearchParams }) => {
      calls.push(String(url).split('?')[0]!)
      if (String(url).includes('/api/token')) {
        expect(init!.body!.get('grant_type')).toBe('refresh_token')
        expect(init!.body!.get('client_secret')).toBeNull() // PKCE: no secret
        return new Response(JSON.stringify({ access_token: 'acc', expires_in: 3600, refresh_token: 'refresh-2' }))
      }
      return new Response(JSON.stringify({ tracks: { items: [{ name: 'Essence', uri: 'spotify:track:5FG7Tl93LdH117jEKYl3Cm', artists: [{ name: 'Wizkid' }, { name: 'Tems' }], album: { name: 'Made in Lagos' } }, null] } }))
    }) as unknown as typeof fetch
    const auth = new SpotifyAuth({
      secrets: { load: async (n) => saved[n] ?? null, save: async (n, v) => void (saved[n] = v) },
      mayStore: async () => true,
      askClientId: async () => null,
      openExternal: async () => {},
      fetch: fetchFake,
      now: () => 0,
      changed: () => {}
    })
    return { auth, saved, calls }
  }

  it('refreshes with PKCE, keeps the new refresh token, returns URIs, skips null items', async () => {
    const { auth, saved, calls } = setup()
    await auth.start()
    const tools = spotifyWebTools(auth)
    const r = await (tools[0] as unknown as ToolDef<unknown>).run({ query: 'Essence', type: 'track' }, signal)
    expect(r).toEqual({ type: 'track', results: [{ name: 'Essence', uri: 'spotify:track:5FG7Tl93LdH117jEKYl3Cm', by: 'Wizkid, Tems', album: 'Made in Lagos' }] })
    expect(saved['spotify-token']).toBe('refresh-2')
    await (tools[0] as unknown as ToolDef<unknown>).run({ query: 'x', type: 'track' }, signal)
    expect(calls.filter((c) => c.endsWith('/api/token'))).toHaveLength(1) // access token reused
  })

  it('every new tool schema converts to JSON Schema for Claude', async () => {
    const { auth } = setup()
    const tools = [...spotifyWebTools(auth), ...chatHistoryTools(new ChatHistory(openDb(':memory:')), async () => {}, '~'), chatgptTool({} as never) as unknown as ToolDef<never>]
    for (const t of tools) expect(() => z.toJSONSchema(t.input), t.name).not.toThrow()
  })
})
