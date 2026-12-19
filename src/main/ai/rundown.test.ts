import type Anthropic from '@anthropic-ai/sdk'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EvaConfig, NewsConfig, Pricing, loadJsonConfig } from '../config'
import { AuditLog, Gateway } from '../security/gateway'
import { UsageStore, monthTotals } from '../usage'
import { ClaudeChat } from './claude'
import { detectRundown, rundownRequest, speakUntilSources } from './rundown'

const root = resolve(__dirname, '../../..')
const news = loadJsonConfig(join(root, 'config/news.json'), NewsConfig)
const cfg = loadJsonConfig(join(root, 'config/eva.json'), EvaConfig)
const pricing = loadJsonConfig(join(root, 'config/model-pricing.json'), Pricing)

describe('news rundown', () => {
  it('runs only when asked by name', () => {
    for (const t of ['Eva, give me my rundown', 'news rundown please', "what's the run down", 'my morning run-down']) expect(detectRundown(t), t).toBe(true)
    for (const t of ["I'm feeling run down", 'what is the news today', 'rundown']) expect(detectRundown(t), t).toBe(false)
  })

  it('the routine comes from the settings file', () => {
    const r = rundownRequest('my rundown', news)
    for (const topic of news.topics) expect(r).toContain(topic)
    expect(r).toContain(`at most ${news.maxSearches} searches`)
    expect(r).toContain('Start directly with the first story')
    expect(r).not.toContain('URL')
  })

  it('speaks until the Sources line, never the sources', () => {
    const spoken: string[] = []
    const speak = speakUntilSources((s) => spoken.push(s))
    for (const s of ['Reuters reports rates held.', 'BBC says otherwise.', 'Sources:', 'Reuters - https://reuters.com/x']) speak(s)
    expect(spoken).toEqual(['Reuters reports rates held.', 'BBC says otherwise.'])
    const spoken2: string[] = []
    const speak2 = speakUntilSources((s) => spoken2.push(s))
    speak2('Last story.\nSources: AP')
    expect(spoken2).toEqual(['Last story.'])
  })

  it('caps searches with max_uses and logs the cost as its own kind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eva-rundown-'))
    const store = new UsageStore(join(dir, 'usage.jsonl'))
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = []
    const chat = new ClaudeChat({
      create: async (body) => {
        requests.push(structuredClone(body))
        return {
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: cfg.model,
          content: [{ type: 'text', text: 'Done.' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
        } as unknown as Anthropic.Message
      },
      cfg: { ...cfg, webSearch: true },
      pricing,
      usage: store,
      gateway: new Gateway([], new AuditLog(null), Date.now, 60_000),
      staticPrompt: 'x',
      test: false,
      now: () => new Date()
    })
    const hooks = { state: () => {}, awaitApproval: async () => 'cancelled' as const }
    await chat.turn('my rundown', '', { channel: 'text', verified: null }, hooks, new AbortController().signal, { kind: 'news-rundown', webSearchMaxUses: 2 })
    const search = (requests[0]!.tools as Array<{ name: string; max_uses?: number }>).find((t) => t.name === 'web_search')
    expect(search?.max_uses).toBe(2)
    const t = monthTotals(store.readAll(), new Date())
    expect(t.byKind['news-rundown']).toBeGreaterThan(0)
    expect(t.byKind['chat']).toBeUndefined()
  })

  it('resumes a paused server-side search turn without adding a user message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eva-pause-'))
    const replies = [
      { content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'news' } }], stop_reason: 'pause_turn' },
      { content: [{ type: 'text', text: 'Reuters reports X.' }], stop_reason: 'end_turn' }
    ]
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = []
    const chat = new ClaudeChat({
      create: async (body) => {
        requests.push(structuredClone(body))
        const r = replies.shift()!
        return { id: 'm', type: 'message', role: 'assistant', model: cfg.model, ...r, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message
      },
      cfg: { ...cfg, webSearch: true },
      pricing,
      usage: new UsageStore(join(dir, 'usage.jsonl')),
      gateway: new Gateway([], new AuditLog(null), Date.now, 60_000),
      staticPrompt: 'x',
      test: false,
      now: () => new Date()
    })
    const hooks = { state: () => {}, awaitApproval: async () => 'cancelled' as const }
    const r = await chat.turn('my rundown', '', { channel: 'text', verified: null }, hooks, new AbortController().signal, { maxTokens: 4096 })
    expect(r.reply).toBe('Reuters reports X.')
    expect(requests).toHaveLength(2)
    expect(requests[1]!.messages.at(-1)!.role).toBe('assistant') // resumed as is
    expect(requests[1]!.max_tokens).toBe(4096)
  })
})

