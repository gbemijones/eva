// Usage and spending caps. Records are append-only JSONL: one line per paid request,
// token counts and cost only, never content. Caps are checked before every request.
import { appendFileSync, readFileSync } from 'node:fs'
import type { EvaConfig, Pricing } from '../config'

export type Provider = 'anthropic' | 'openai' | 'elevenlabs'

export type UsageRecord = {
  ts: string
  provider: Provider
  kind: string // chat, rundown, meeting-prep, triage, ...
  test: boolean // test runs are reported separately and never count toward caps
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheWriteTokens?: number
  cacheReadTokens?: number
  webSearches?: number
  costUsd: number
}

export type AnthropicUsage = {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number | null
  cache_read_input_tokens: number | null
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null
  server_tool_use?: { web_search_requests?: number } | null
}

/** Estimated cost of one Messages API response. Unknown model: throws (never guess a price). */
export function anthropicCost(usage: AnthropicUsage, model: string, pricing: Pricing): number {
  const p = pricing.models[model]
  if (!p) throw new Error(`No price for model ${model} in config/model-pricing.json`)
  const write = usage.cache_creation_input_tokens ?? 0
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
  const write5m = usage.cache_creation ? usage.cache_creation.ephemeral_5m_input_tokens : write - write1h
  const searches = usage.server_tool_use?.web_search_requests ?? 0
  const perTok =
    usage.input_tokens * p.inputPerMTok +
    usage.output_tokens * p.outputPerMTok +
    write5m * p.cacheWrite5mPerMTok +
    write1h * p.cacheWrite1hPerMTok +
    (usage.cache_read_input_tokens ?? 0) * p.cacheReadPerMTok
  return perTok / 1_000_000 + (searches * pricing.webSearchPer1000) / 1000
}

export type MonthTotals = { anthropicUsd: number; totalUsd: number; testUsd: number; byKind: Record<string, number> }

/** Totals for the calendar month (local time) containing `now`. */
export function monthTotals(records: UsageRecord[], now: Date): MonthTotals {
  const totals: MonthTotals = { anthropicUsd: 0, totalUsd: 0, testUsd: 0, byKind: {} }
  for (const r of records) {
    const t = new Date(r.ts)
    if (t.getFullYear() !== now.getFullYear() || t.getMonth() !== now.getMonth()) continue
    if (r.test) {
      totals.testUsd += r.costUsd
      continue
    }
    totals.totalUsd += r.costUsd
    if (r.provider === 'anthropic') totals.anthropicUsd += r.costUsd
    totals.byKind[r.kind] = (totals.byKind[r.kind] ?? 0) + r.costUsd
  }
  return totals
}

export type BudgetDecision = { allowed: boolean; warn: boolean; reason?: string; totals: MonthTotals }

/** Checked before every paid request. Test runs are never blocked by the daily-use caps. */
export function checkBudget(totals: MonthTotals, caps: EvaConfig['caps'], provider: Provider, test: boolean): BudgetDecision {
  const warn = totals.anthropicUsd >= caps.anthropicWarnUsd
  if (test) return { allowed: true, warn, totals }
  if (totals.totalUsd >= caps.totalCapUsd) {
    return { allowed: false, warn, totals, reason: `The monthly total cap of $${caps.totalCapUsd} is reached.` }
  }
  if (provider === 'anthropic' && totals.anthropicUsd >= caps.anthropicCapUsd) {
    return { allowed: false, warn, totals, reason: `The monthly Claude cap of $${caps.anthropicCapUsd} is reached.` }
  }
  return { allowed: true, warn, totals }
}

export class UsageStore {
  private badLines = 0

  constructor(private readonly file: string) {}

  append(record: UsageRecord): void {
    appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  }

  /** All readable records. Malformed lines are counted and skipped, never fatal. */
  readAll(): UsageRecord[] {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return []
    }
    const records: UsageRecord[] = []
    this.badLines = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line) as UsageRecord
        if (typeof r.costUsd === 'number' && typeof r.ts === 'string') records.push(r)
        else this.badLines++
      } catch {
        this.badLines++
      }
    }
    return records
  }

  get malformedLines(): number {
    return this.badLines
  }
}
