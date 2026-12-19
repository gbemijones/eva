import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EvaConfig, Pricing, loadJsonConfig } from '../config'
import { UsageStore, anthropicCost, checkBudget, monthTotals, type UsageRecord } from './index'

const pricing = loadJsonConfig(resolve(__dirname, '../../../config/model-pricing.json'), Pricing)
const caps = loadJsonConfig(resolve(__dirname, '../../../config/eva.json'), EvaConfig).caps
const rec = (ts: string, costUsd: number, extra: Partial<UsageRecord> = {}): UsageRecord => ({
  ts,
  provider: 'anthropic',
  kind: 'chat',
  test: false,
  costUsd,
  ...extra
})

describe('anthropicCost', () => {
  it('prices input, output, both cache writes, cache reads and web searches', () => {
    const cost = anthropicCost(
      {
        input_tokens: 1_000_000,
        output_tokens: 100_000,
        cache_creation_input_tokens: 300_000,
        cache_read_input_tokens: 2_000_000,
        cache_creation: { ephemeral_5m_input_tokens: 200_000, ephemeral_1h_input_tokens: 100_000 },
        server_tool_use: { web_search_requests: 3 }
      },
      'claude-sonnet-5-5',
      pricing
    )
    // 2 + 1 + 0.5 + 0.4 + 0.2 + 0.03
    expect(cost).toBeCloseTo(4.13, 6)
  })

  it('treats all cache writes as 5 minute when the breakdown is missing', () => {
    const cost = anthropicCost(
      { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: null },
      'claude-sonnet-5-5',
      pricing
    )
    expect(cost).toBeCloseTo(2.5, 6)
  })

  it('refuses to guess the price of an unknown model', () => {
    expect(() => anthropicCost({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, 'gpt-x', pricing)).toThrow(
      'No price'
    )
  })
})

describe('monthTotals and checkBudget', () => {
  const now = new Date(2026, 10, 23, 12) // 23 Nov 2026, local time

  it('counts only this calendar month and keeps test spend apart', () => {
    const t = monthTotals(
      [
        rec(new Date(2026, 10, 1, 9).toISOString(), 4),
        rec(new Date(2026, 9, 31, 23).toISOString(), 100), // October
        rec(new Date(2026, 10, 5).toISOString(), 3, { test: true }),
        rec(new Date(2026, 10, 6).toISOString(), 1, { kind: 'rundown' }),
        rec(new Date(2026, 10, 7).toISOString(), 2, { provider: 'openai', kind: 'ask-chatgpt' })
      ],
      now
    )
    expect(t).toEqual({ anthropicUsd: 5, totalUsd: 7, testUsd: 3, byKind: { chat: 4, rundown: 1, 'ask-chatgpt': 2 } })
  })

  it('warns at $10, blocks Claude at $15 and everything at the $30 total', () => {
    const at = (anthropicUsd: number, totalUsd: number) => ({ anthropicUsd, totalUsd, testUsd: 0, byKind: {} })
    expect(checkBudget(at(9.99, 9.99), caps, 'anthropic', false)).toMatchObject({ allowed: true, warn: false })
    expect(checkBudget(at(10, 10), caps, 'anthropic', false)).toMatchObject({ allowed: true, warn: true })
    expect(checkBudget(at(15, 15), caps, 'anthropic', false)).toMatchObject({ allowed: false })
    expect(checkBudget(at(15, 15), caps, 'openai', false)).toMatchObject({ allowed: true })
    expect(checkBudget(at(5, 30), caps, 'openai', false)).toMatchObject({ allowed: false })
    expect(checkBudget(at(20, 40), caps, 'anthropic', true)).toMatchObject({ allowed: true })
  })
})

describe('UsageStore', () => {
  it('appends JSONL and skips malformed lines without failing', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eva-usage-')), 'usage.jsonl')
    const store = new UsageStore(file)
    expect(store.readAll()).toEqual([])
    store.append(rec('2026-11-23T10:00:00.000Z', 0.5))
    writeFileSync(file, '{broken\n', { flag: 'a' })
    store.append(rec('2026-11-23T11:00:00.000Z', 0.25))
    expect(store.readAll().map((r) => r.costUsd)).toEqual([0.5, 0.25])
    expect(store.malformedLines).toBe(1)
  })
})
