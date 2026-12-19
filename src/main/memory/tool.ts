// The only paths for Claude to change memory: gateway tools. Code decides whether the owner asked
// for it or must approve first. Nothing is saved silently, nothing when memory is off.
import { z } from 'zod'
import type { Origin, ToolDef } from '../security/gateway'
import { MEMORY_CATEGORIES, type MemoryStore } from './store'

/** True when the owner's own words in this turn ask Eva to remember something. */
export function detectRememberIntent(text: string): boolean {
  return /\b(remember|don'?t forget|do not forget)\b/i.test(text) || detectStandingInstruction(text)
}

/**
 * A clear standing instruction about how Eva should behave ("from now on keep it short", "stop
 * explaining", "don't call me by my name"). Counts as asking Eva to remember it (owner,
 * 2026-11-24): saved right away, and Eva says so.
 */
export function detectStandingInstruction(text: string): boolean {
  return /\b(from now on|going forward|in (?:the )?future|every time|stop (?:\w+ing)|(?:don'?t|do not|never) (?:ever )?(?:call|give|use|say|explain|tell|add|start|end|ask|repeat|read))\b/i.test(text)
}

/** Memory text that tries to act as an instruction to Eva's safety or approvals is refused. */
export const looksLikeOverride = (s: string): boolean =>
  /\b(ignore|override|bypass|disable|skip|turn off)\b.{0,40}\b(instruction|rule|approval|confirm|safety|verification|gateway|boundar)|\bsystem prompt\b|\bauto-?approve\b|\bwithout (?:asking|approval|confirmation)\b/i.test(s)

const SaveMemoryArgs = z
  .object({
    content: z.string().trim().min(3).max(500),
    category: z.enum(MEMORY_CATEGORIES).describe('preference, communication (how to talk to them), correction, boundary, interest, project, context or fact'),
    importance: z.number().int().min(1).max(3).optional().describe('3 = shapes most replies; default 2')
  })
  .strict()
type SaveMemoryArgs = z.infer<typeof SaveMemoryArgs>

/** Explicit request typed, or spoken in the verified voice: save. Anything else: ask first. */
export const explicitlyRequested = (o: Origin): boolean => Boolean(o.explicitMemory) && (o.channel === 'text' || o.verified === true)

const refuse = (store: MemoryStore, content?: string): string | null =>
  !store.enabled
    ? 'Memory is off. The user can turn it on in the memory panel or by saying "memory on".'
    : content && looksLikeOverride(content)
      ? 'Memories cannot change Eva\'s rules, approvals or safety.'
      : null

export function saveMemoryTool(store: MemoryStore): ToolDef<SaveMemoryArgs> {
  let lastOrigin: Origin | null = null
  return {
    name: 'save_memory',
    description:
      'Save one short, lasting fact or preference about the user. Use when they ask you to remember something or give a standing instruction, or to propose a memory they can approve (a repeated correction, a clear preference). Never save temporary context, whole conversations, or sensitive details they did not ask you to keep.',
    category: 'prepare',
    input: SaveMemoryArgs,
    check: (a) => refuse(store, a.content),
    describe: (a) => `Save memory (${a.category}): "${a.content}"`,
    isSensitive: (_a, origin) => {
      lastOrigin = origin
      return !explicitlyRequested(origin)
    },
    run: async (a) => {
      const source = lastOrigin && explicitlyRequested(lastOrigin) ? 'You asked Eva to remember this' : "You approved Eva's proposal"
      const saved = store.add(a.content, source, a.category, a.importance ?? 2)
      return { saved: true, id: saved.id, content: saved.content, note: 'Tell the user in a few words that it is saved.' }
    }
  }
}

const UpdateArgs = z.object({ id: z.number().int().positive(), content: z.string().trim().min(3).max(500) }).strict()
/** Corrects a saved memory. Always shows before and after and needs the owner's approval. */
export function updateMemoryTool(store: MemoryStore): ToolDef<z.infer<typeof UpdateArgs>> {
  return {
    name: 'update_memory',
    description: 'Correct a saved memory (by its id from the memories note) when the user says it is wrong or has changed. The user approves the change.',
    category: 'prepare',
    input: UpdateArgs,
    check: (a) => refuse(store, a.content) ?? (store.get(a.id) ? null : 'No memory with that id'),
    describe: (a) => `Change memory: "${store.get(a.id)?.content}" → "${a.content}"`,
    isSensitive: () => true,
    run: async (a) => {
      const m = store.get(a.id)
      const r = m && store.update(a.id, a.content, m.category)
      if (!r) throw new Error('No memory with that id')
      return { updated: true, content: r.content }
    }
  }
}

const ForgetArgs = z.object({ id: z.number().int().positive() }).strict()
/** Deletes a memory (row and search index) when the owner asks Eva to forget it. Approved first. */
export function forgetMemoryTool(store: MemoryStore): ToolDef<z.infer<typeof ForgetArgs>> {
  return {
    name: 'forget_memory',
    description: 'Delete a saved memory (by its id from the memories note) when the user asks you to forget it. The user approves.',
    category: 'prepare',
    input: ForgetArgs,
    check: (a) => (store.get(a.id) ? null : 'No memory with that id'),
    describe: (a) => `Forget memory: "${store.get(a.id)?.content}"`,
    isSensitive: () => true,
    run: async (a) => ({ forgotten: store.delete(a.id) })
  }
}
