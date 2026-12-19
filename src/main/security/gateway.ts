// Approval gateway. Every tool call goes through here; the model never authorizes its own
// actions. Fails closed: unknown tools, invalid arguments and blocked categories are refused.
// Approval binds to a frozen copy of the exact arguments, is one-time, and expires.
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import type { z } from 'zod'

export type Category = 'read' | 'prepare' | 'sensitive' | 'write' | 'blocked'

export type ToolDef<A = unknown> = {
  name: string
  description: string
  category: Category
  input: z.ZodType<A>
  /** Exact, plain description of the action for the approval card and spoken prompt. */
  describe(args: A): string
  /** Full content to show on the approval card (a draft). Shown, never written to the audit log. */
  preview?(args: A): string
  /** Audit log text instead of describe() when the summary holds private content (message text). */
  auditSummary?(args: A): string
  /** Code check before anything is asked: a reason to refuse, or null. */
  check?(args: A, origin: Origin): string | null
  /** A read/prepare tool can still need confirmation for specific arguments or origins. */
  isSensitive?(args: A, origin: Origin): boolean
  run(args: A, signal: AbortSignal): Promise<unknown>
}

/**
 * Where the user's request in this turn came from. explicitMemory: the owner's own words in
 * this turn asked Eva to remember something (detected by code, never set by the model).
 * request: never from tool results, email, files or web pages.
 */
export type Origin = {
  channel: 'voice' | 'text'
  verified: boolean | null
  explicitMemory?: boolean
  /** The owner's own request text this turn (set by code), for direct-request checks. */
  request?: string
}

export type PendingApproval = { id: string; tool: string; category: Category; summary: string; preview?: string; expiresAt: number }

export type Review =
  | { kind: 'run'; id: string; summary: string }
  | { kind: 'confirm'; approval: PendingApproval }
  | { kind: 'reject'; reason: string }

export type Answer = 'approved' | 'cancelled' | 'expired' | 'unknown' | 'needs-click'

// "approve" replaces "confirm" (owner, 2026-11-24): speech recognition kept mishearing "confirm".
const CONFIRM_PHRASES = new Set(['yes', 'approve', 'go ahead'])

/** Code, not the model, decides. Only an exact confirm phrase confirms; anything else cancels. */
export function isConfirmPhrase(transcript: string): boolean {
  const norm = transcript.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
  return CONFIRM_PHRASES.has(norm)
}

type AuditEvent = {
  event: 'review' | 'answer' | 'execute' | 'result' | 'cancel-all'
  tool?: string
  category?: Category
  outcome: string
  digest?: string
  summary?: string
  channel?: string
}

/** Append-only audit log. Never receives tool arguments or results, only names and outcomes. */
export class AuditLog {
  constructor(private readonly file: string | null) {}

  write(e: AuditEvent): void {
    if (!this.file) return
    const line = { ts: new Date().toISOString(), ...e, summary: e.summary?.slice(0, 200) }
    appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: 0o600 })
  }
}

type Ticket = {
  id: string
  tool: ToolDef<unknown>
  argsJson: string // frozen copy; execution re-parses this, never the model's object
  digest: string
  summary: string
  needsApproval: boolean
  approved: boolean
  expiresAt: number
}

const digestOf = (tool: string, argsJson: string): string => createHash('sha256').update(`${tool}\n${argsJson}`).digest('hex')

export class Gateway {
  private readonly tools = new Map<string, ToolDef<unknown>>()
  private readonly tickets = new Map<string, Ticket>()
  private readonly running = new Set<AbortController>()

  constructor(
    tools: ToolDef<never>[],
    private readonly audit: AuditLog,
    private readonly now: () => number,
    private readonly confirmMs: number
  ) {
    for (const t of tools) this.tools.set(t.name, t as unknown as ToolDef<unknown>)
  }

  /** Tool definitions offered to the model. Blocked tools are never offered. */
  get offered(): ToolDef<unknown>[] {
    return [...this.tools.values()].filter((t) => t.category !== 'blocked')
  }

  review(name: string, rawArgs: unknown, origin: Origin): Review {
    const tool = this.tools.get(name)
    if (!tool) return this.reject(name, 'Unknown tool', origin)
    if (tool.category === 'blocked') return this.reject(name, 'This action is blocked', origin, tool.category)
    const parsed = tool.input.safeParse(rawArgs)
    if (!parsed.success) return this.reject(name, 'Invalid arguments', origin, tool.category)

    const refused = tool.check?.(parsed.data, origin)
    if (refused) return this.reject(name, refused, origin, tool.category)
    const argsJson = JSON.stringify(parsed.data)
    const summary = tool.describe(parsed.data)
    const needsApproval =
      tool.category === 'sensitive' || tool.category === 'write' || Boolean(tool.isSensitive?.(parsed.data, origin))
    const ticket: Ticket = {
      id: randomUUID(),
      tool,
      argsJson,
      digest: digestOf(name, argsJson),
      summary,
      needsApproval,
      approved: false,
      expiresAt: this.now() + this.confirmMs
    }
    this.tickets.set(ticket.id, ticket)
    this.audit.write({
      event: 'review',
      tool: name,
      category: tool.category,
      outcome: needsApproval ? 'confirm' : 'run',
      digest: ticket.digest.slice(0, 16),
      summary: tool.auditSummary?.(parsed.data) ?? summary,
      channel: origin.channel
    })
    if (!needsApproval) return { kind: 'run', id: ticket.id, summary }
    const preview = tool.preview?.(parsed.data)
    return {
      kind: 'confirm',
      approval: { id: ticket.id, tool: name, category: tool.category, summary, ...(preview ? { preview } : {}), expiresAt: ticket.expiresAt }
    }
  }

  answerByClick(id: string, approved: boolean): Answer {
    return this.answer(id, approved, 'click')
  }

  /** Spoken answer. A confirm phrase only counts from a verified voice; anyone can cancel. */
  answerByVoice(id: string, transcript: string, verified: boolean | null): Answer {
    const confirm = isConfirmPhrase(transcript)
    if (confirm && verified !== true) {
      const t = this.live(id)
      if (!t) return this.tickets.has(id) ? this.expire(id) : 'unknown'
      this.audit.write({ event: 'answer', tool: t.tool.name, outcome: 'needs-click', channel: 'voice' })
      return 'needs-click'
    }
    return this.answer(id, confirm, 'voice')
  }

  /** Runs an approved (or approval-free) ticket exactly once. */
  async execute(id: string, signal?: AbortSignal): Promise<unknown> {
    const t = this.live(id)
    if (!t) throw new Error(this.tickets.has(id) ? 'Approval expired' : 'Unknown or already used action')
    if (t.needsApproval && !t.approved) throw new Error('Not approved')
    if (digestOf(t.tool.name, t.argsJson) !== t.digest) throw new Error('Action changed after review')
    this.tickets.delete(id) // one-time, before running
    const args = t.tool.input.parse(JSON.parse(t.argsJson))
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort)
    this.running.add(controller)
    this.audit.write({ event: 'execute', tool: t.tool.name, category: t.tool.category, outcome: 'start', digest: t.digest.slice(0, 16) })
    try {
      const result = await t.tool.run(args, controller.signal)
      this.audit.write({ event: 'result', tool: t.tool.name, outcome: 'ok' })
      return result
    } catch (err) {
      this.audit.write({ event: 'result', tool: t.tool.name, outcome: controller.signal.aborted ? 'aborted' : 'error' })
      throw err
    } finally {
      this.running.delete(controller)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Emergency stop: abort every running tool and drop every pending approval. */
  cancelAll(): void {
    for (const c of this.running) c.abort()
    this.tickets.clear()
    this.audit.write({ event: 'cancel-all', outcome: 'stopped' })
  }

  private answer(id: string, approved: boolean, channel: 'click' | 'voice'): Answer {
    const t = this.live(id)
    if (!t) return this.tickets.has(id) ? this.expire(id) : 'unknown'
    if (approved) t.approved = true
    else this.tickets.delete(id)
    this.audit.write({ event: 'answer', tool: t.tool.name, outcome: approved ? 'approved' : 'cancelled', channel })
    return approved ? 'approved' : 'cancelled'
  }

  private live(id: string): Ticket | null {
    const t = this.tickets.get(id)
    return t && this.now() < t.expiresAt ? t : null
  }

  private expire(id: string): Answer {
    const t = this.tickets.get(id)
    this.tickets.delete(id)
    this.audit.write({ event: 'answer', tool: t?.tool.name, outcome: 'expired' })
    return 'expired'
  }

  private reject(name: string, reason: string, origin: Origin, category?: Category): Review {
    this.audit.write({ event: 'review', tool: name, category, outcome: `rejected: ${reason}`, channel: origin.channel })
    return { kind: 'reject', reason }
  }
}
