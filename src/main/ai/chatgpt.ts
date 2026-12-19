// Ask ChatGPT (brief section 8): on the owner's request only, through the official OpenAI SDK.
// Claude stays Eva's only brain; nothing is routed to OpenAI automatically. Text that is not the
// owner's own words this turn (email bodies, file contents, anything Eva composed) needs the
// owner's approval first, because it would leave for another provider. Code decides this.
import { z } from 'zod'
import type { EvaConfig, Pricing } from '../config'
import type { Origin, ToolDef } from '../security/gateway'
import { checkBudget, monthTotals, type UsageStore } from '../usage'

export type ChatGptUsage = { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number } | null }

export type ChatGptDeps = {
  cfg: EvaConfig
  pricing: Pricing
  usage: UsageStore
  /** Sends one question; null when no OpenAI key is stored. */
  ask(model: string, question: string, signal: AbortSignal): Promise<{ text: string; usage: ChatGptUsage } | null>
  now(): Date
  test: boolean
}

const words = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** True when the question is the owner's own words from this turn (typed, or spoken in the verified voice). */
export function ownWords(question: string, o: Origin): boolean {
  if (!o.request || !(o.channel === 'text' || o.verified === true)) return false
  const q = words(question)
  return q.length > 0 && words(o.request).includes(q)
}

export function openaiCost(u: ChatGptUsage, model: string, pricing: Pricing): number {
  const p = pricing.models[model]
  if (!p) throw new Error(`No price for ${model} in config/model-pricing.json`)
  const cached = u.input_tokens_details?.cached_tokens ?? 0
  return ((u.input_tokens - cached) * p.inputPerMTok + cached * p.cacheReadPerMTok + u.output_tokens * p.outputPerMTok) / 1_000_000
}

export function chatgptTool(d: ChatGptDeps): ToolDef<{ question: string }> {
  const Args = z.object({ question: z.string().trim().min(1).max(8000).describe("The user's question, in their own words where possible") }).strict()
  return {
    name: 'ask_chatgpt',
    description:
      "Ask ChatGPT (OpenAI) a question, only when the user asks for ChatGPT. Relay its answer labeled as ChatGPT's, not yours. Never include email, file or other private content unless the user asked for it.",
    category: 'read',
    input: Args,
    describe: (a) => `Send this to ChatGPT (OpenAI): "${a.question.slice(0, 200)}${a.question.length > 200 ? '…' : ''}"`,
    preview: (a) => a.question,
    auditSummary: () => 'Ask ChatGPT',
    // Leaves Anthropic for OpenAI: anything beyond the owner's own words needs approval.
    isSensitive: (a, o) => !ownWords(a.question, o),
    run: async (a, signal) => {
      const model = d.cfg.chatgptModel
      if (!d.pricing.models[model]) throw new Error(`No price for ${model} in config/model-pricing.json`)
      const budget = checkBudget(monthTotals(d.usage.readAll(), d.now()), d.cfg.caps, 'openai', d.test)
      if (!budget.allowed) throw new Error(budget.reason ?? 'Monthly spending cap reached')
      const r = await d.ask(model, a.question, signal)
      if (!r) throw new Error('OpenAI is not connected. Use Connect OpenAI in the panel.')
      const costUsd = openaiCost(r.usage, model, d.pricing)
      d.usage.append({
        ts: d.now().toISOString(),
        provider: 'openai',
        kind: 'ask-chatgpt',
        test: d.test,
        model,
        inputTokens: r.usage.input_tokens,
        outputTokens: r.usage.output_tokens,
        cacheWriteTokens: 0,
        cacheReadTokens: r.usage.input_tokens_details?.cached_tokens ?? 0,
        webSearches: 0,
        costUsd
      })
      return { from: `ChatGPT (${model})`, answer: r.text, note: "This is ChatGPT's answer, not Eva's. Say so when relaying it." }
    }
  }
}
