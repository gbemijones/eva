// Claude client: one model, Messages API, prompt caching, client-side tools through the gateway.
// The static system prompt is the cached prefix (tools come before it in cache order); the
// per-reply note, history and tool results come after it.
import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import type { EvaConfig, Pricing } from '../config'
import type { Answer, Gateway, Origin, PendingApproval } from '../security/gateway'
import { anthropicCost, checkBudget, monthTotals, type UsageStore } from '../usage'

export type CreateMessage = (
  body: Anthropic.MessageCreateParamsNonStreaming,
  options: { signal: AbortSignal; timeout: number; onText?: (delta: string) => void }
) => Promise<Anthropic.Message>

export type TurnHooks = {
  state(state: 'thinking' | 'executing' | 'awaiting_approval'): void
  /** Shows the approval card / spoken prompt and resolves with the user's answer. */
  awaitApproval(approval: PendingApproval): Promise<Answer>
  /** Streamed reply text, as it arrives (used to start speaking early). */
  text?(delta: string): void
}

export type TurnResult = { reply: string; costUsd: number; cacheReadTokens: number }

/** Per-turn options set by Eva's code (routines): usage kind and web search limit. */
export type TurnOptions = { kind?: string; webSearchMaxUses?: number; maxTokens?: number }

export class BudgetError extends Error {}

/** Marks tool output as data. A closing tag inside the content cannot end the wrapper. */
export function wrapUntrusted(source: string, value: unknown): string {
  const body = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/<\/untrusted_content/gi, '<\\/untrusted_content')
  return `<untrusted_content source="${source}">\n${body}\n</untrusted_content>`
}

const isPlainUserTurn = (m: Anthropic.MessageParam): boolean => m.role === 'user' && typeof m.content === 'string'

/**
 * Owner decision 13: after a turn, web search results would be re-sent (and billed) on every
 * later turn. Replace them with a one-line list of sources: drop the search blocks, strip
 * citations that point at them, keep the answer text. Returns the compacted history and how
 * many characters were removed (for the savings report).
 */
export function compactWebSearch(history: Anthropic.MessageParam[]): { history: Anthropic.MessageParam[]; removedChars: number } {
  let removedChars = 0
  const out = history.map((m) => {
    if (m.role !== 'assistant' || typeof m.content === 'string') return m
    const blocks = m.content as unknown as Array<Record<string, unknown>>
    const urls: string[] = []
    const kept: Array<Record<string, unknown>> = []
    for (const b of blocks) {
      if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        // Finished turns only. A kept thinking block in an edited history fails validation
        // (live 400: "Invalid signature ... bound to a different conversation. Remove the block").
        removedChars += JSON.stringify(b).length
      } else if (b.type === 'web_search_tool_result') {
        const results = Array.isArray(b.content) ? (b.content as Array<{ url?: string }>) : []
        for (const r of results) if (r.url && !urls.includes(r.url)) urls.push(r.url)
        removedChars += JSON.stringify(b).length
      } else if (b.type === 'server_tool_use' && b.name === 'web_search') {
        removedChars += JSON.stringify(b).length
      } else if (b.type === 'text' && Array.isArray(b.citations) && b.citations.length > 0) {
        removedChars += JSON.stringify(b.citations).length
        const { citations: _dropped, ...rest } = b
        kept.push(rest)
      } else {
        kept.push(b)
      }
    }
    if (kept.length === blocks.length && urls.length === 0 && removedChars === 0) return m
    if (urls.length > 0) kept.push({ type: 'text', text: `(Sources consulted by web search: ${urls.slice(0, 8).join(', ')})` })
    return { ...m, content: kept as unknown as Anthropic.ContentBlockParam[] }
  })
  return { history: out, removedChars }
}

/** Keeps the last `turns` user turns, cutting only at a plain user message (never mid tool exchange). */
export function trimHistory(history: Anthropic.MessageParam[], turns: number): Anthropic.MessageParam[] {
  const starts = history.flatMap((m, i) => (isPlainUserTurn(m) ? [i] : []))
  if (starts.length <= turns) return history
  return history.slice(starts[starts.length - turns])
}

export type ClaudeDeps = {
  create: CreateMessage
  cfg: EvaConfig
  pricing: Pricing
  usage: UsageStore
  gateway: Gateway
  staticPrompt: string
  test: boolean
  now: () => Date
  trace?: (line: string) => void
}

/**
 * Window captures stay for the current request only (brief section 8): after the turn, every
 * image in a tool result is replaced by a short note, so it is never sent again.
 */
export function dropImages(history: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  return history.map((m) => {
    if (m.role !== 'user' || !Array.isArray(m.content)) return m
    return {
      ...m,
      content: m.content.map((b) =>
        b.type === 'tool_result' && Array.isArray(b.content)
          ? { ...b, content: b.content.map((c) => (c.type === 'image' ? { type: 'text' as const, text: '[window capture removed after use]' } : c)) }
          : b
      )
    }
  })
}

export class ClaudeChat {
  private history: Anthropic.MessageParam[] = []

  constructor(private readonly d: ClaudeDeps) {}

  clear(): void {
    this.history = []
  }

  async turn(text: string, note: string, origin: Origin, hooks: TurnHooks, signal: AbortSignal, opts: TurnOptions = {}): Promise<TurnResult> {
    const messages: Anthropic.MessageParam[] = [...trimHistory(this.history, this.d.cfg.historyTurns - 1), { role: 'user', content: text }]
    const turnStart = messages.length // replies from this turn come after here
    let costUsd = 0
    let cacheReadTokens = 0
    for (let round = 0; ; round++) {
      const budget = checkBudget(monthTotals(this.d.usage.readAll(), this.d.now()), this.d.cfg.caps, 'anthropic', this.d.test)
      if (!budget.allowed) throw new BudgetError(budget.reason)
      hooks.state('thinking')
      const res = await this.d.create(this.request(messages, note, opts), {
        signal,
        timeout: this.d.cfg.requestTimeoutSeconds * 1000,
        onText: hooks.text
      })
      costUsd += this.record(res, opts.kind)
      cacheReadTokens += res.usage.cache_read_input_tokens ?? 0
      messages.push({ role: 'assistant', content: res.content as Anthropic.ContentBlockParam[] })
      this.d.trace?.(`[claude] stop=${res.stop_reason}`)
      if (res.stop_reason === 'pause_turn') {
        // Server-side tool loop (web search) paused: send the conversation back as it is and the
        // server resumes. No extra user message. Counts toward maxToolRounds.
        if (round + 1 >= this.d.cfg.maxToolRounds) throw new Error('Stopped: too many search steps in one request.')
        continue
      }
      if (res.stop_reason !== 'tool_use') {
        const compacted = compactWebSearch(messages)
        if (compacted.removedChars > 0) this.d.trace?.(`[claude] web search compacted: removed ${compacted.removedChars} chars (~${Math.round(compacted.removedChars / 4)} tokens per later turn)`)
        this.history = dropImages(compacted.history)
        // All text Claude wrote this turn (it was all streamed and spoken), e.g. before a pause_turn.
        const reply = messages
          .slice(turnStart)
          .flatMap((m) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content : []))
          .flatMap((b) => (b.type === 'text' ? [b.text] : []))
          .join('\n')
          .trim()
        return { reply, costUsd, cacheReadTokens }
      }
      if (round + 1 >= this.d.cfg.maxToolRounds) throw new Error('Stopped: too many tool steps in one request.')
      const results: Anthropic.ToolResultBlockParam[] = []
      for (const block of res.content) {
        if (block.type === 'tool_use') results.push(await this.runTool(block, origin, hooks, signal))
      }
      messages.push({ role: 'user', content: results })
    }
  }

  private request(messages: Anthropic.MessageParam[], note: string, opts: TurnOptions = {}): Anthropic.MessageCreateParamsNonStreaming {
    const tools: Anthropic.ToolUnion[] = this.d.gateway.offered.map((t) => {
      const { $schema: _ignored, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>
      return { name: t.name, description: t.description, input_schema: schema as Anthropic.Tool.InputSchema }
    })
    if (this.d.cfg.webSearch) {
      // The only server-side tool allowed (read-only). Direct calls only: no code execution.
      tools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: opts.webSearchMaxUses ?? this.d.cfg.webSearchMaxUses, allowed_callers: ['direct'] })
    }
    return {
      model: this.d.cfg.model,
      max_tokens: opts.maxTokens ?? this.d.cfg.maxTokens,
      output_config: { effort: this.d.cfg.effort },
      system: [
        { type: 'text', text: this.d.staticPrompt, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: note }
      ],
      ...(tools.length > 0 ? { tools } : {}),
      messages
    }
  }

  private async runTool(
    block: Anthropic.ToolUseBlock,
    origin: Origin,
    hooks: TurnHooks,
    signal: AbortSignal
  ): Promise<Anthropic.ToolResultBlockParam> {
    const error = (content: string): Anthropic.ToolResultBlockParam => ({ type: 'tool_result', tool_use_id: block.id, is_error: true, content })
    const review = this.d.gateway.review(block.name, block.input, origin)
    if (review.kind === 'reject') return error(`Refused by Eva: ${review.reason}. Nothing was done.`)
    let id: string
    if (review.kind === 'confirm') {
      hooks.state('awaiting_approval')
      const answer = await hooks.awaitApproval(review.approval)
      if (answer !== 'approved') return error(`The user did not approve this action (${answer}). Nothing was done.`)
      id = review.approval.id
    } else {
      id = review.id
    }
    hooks.state('executing')
    try {
      const out = await this.d.gateway.execute(id, signal)
      const image = (out as { __image?: { mediaType: 'image/png'; data: string } } | null)?.__image
      if (image) {
        // A window capture: shown to Claude for this request only (dropImages removes it after).
        const { __image: _img, ...rest } = out as Record<string, unknown>
        return {
          type: 'tool_result',
          tool_use_id: block.id,
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } },
            { type: 'text', text: wrapUntrusted(`tool:${block.name}`, rest) }
          ]
        }
      }
      return { type: 'tool_result', tool_use_id: block.id, content: wrapUntrusted(`tool:${block.name}`, out) }
    } catch (err) {
      return error(`The action failed: ${(err as Error).message}`)
    }
  }

  /** One tool-free request outside the conversation (history summaries). Caps still apply. */
  async oneShot(instruction: string, content: string, kind: string, signal: AbortSignal): Promise<string> {
    const budget = checkBudget(monthTotals(this.d.usage.readAll(), this.d.now()), this.d.cfg.caps, 'anthropic', this.d.test)
    if (!budget.allowed) throw new BudgetError(budget.reason)
    const res = await this.d.create(
      {
        model: this.d.cfg.model,
        max_tokens: 300,
        output_config: { effort: 'low' },
        system: instruction,
        messages: [{ role: 'user', content: wrapUntrusted('conversation', content) }]
      },
      { signal, timeout: this.d.cfg.requestTimeoutSeconds * 1000 }
    )
    this.record(res, kind)
    return res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim()
  }

  private record(res: Anthropic.Message, kind = 'chat'): number {
    const costUsd = anthropicCost(res.usage, this.d.cfg.model, this.d.pricing)
    this.d.usage.append({
      ts: this.d.now().toISOString(),
      provider: 'anthropic',
      kind,
      test: this.d.test,
      model: this.d.cfg.model,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
      cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      webSearches: res.usage.server_tool_use?.web_search_requests ?? 0,
      costUsd
    })
    this.d.trace?.(
      `[claude] in=${res.usage.input_tokens} out=${res.usage.output_tokens} cacheWrite=${res.usage.cache_creation_input_tokens ?? 0} cacheRead=${res.usage.cache_read_input_tokens ?? 0} usd=${costUsd.toFixed(5)}`
    )
    return costUsd
  }
}
