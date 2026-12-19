// Personality: the static system prompt (cached) and a small per-reply note (not cached).
// Session commands ("tone it down", "not today", "too far") are detected by code, not Claude.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EvaConfig, SassLevel } from '../config'
import type { Origin } from '../security/gateway'
import { CUE_GUIDANCE, calming, type Cue } from './mood'

export type Session = { sass: SassLevel; yabOff: boolean; tooFar: boolean; exchanges: number; doNotDisturb: boolean; calmUntil: number }

export const newSession = (cfg: EvaConfig): Session => ({ sass: cfg.personality.sass, yabOff: false, tooFar: false, exchanges: 0, doNotDisturb: false, calmUntil: 0 })

export type SessionCommand = 'tone-down' | 'not-today' | 'too-far' | 'dnd-on' | 'dnd-off'

/**
 * "Eva, tone it down" / "Eva, not today" / "Eva, too far" as the whole utterance. Also the
 * heads-up toggle: "do not disturb (on|off)", "heads-ups (on|off)".
 */
export function detectSessionCommand(text: string): SessionCommand | null {
  const norm = text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const dnd = /^(?:hey )?(?:eva )?(?:(?:turn )?do not disturb( on| off)?|(?:turn )?heads? ups?( on| off))$/.exec(norm)
  if (dnd) return dnd[1] === ' off' || dnd[2] === ' on' ? 'dnd-off' : 'dnd-on'
  const m = /^(?:hey )?(?:eva )?(tone it down|not today|too far)$/.exec(norm)
  if (!m) return null
  return m[1] === 'tone it down' ? 'tone-down' : m[1] === 'not today' ? 'not-today' : 'too-far'
}

const LOWER: Record<SassLevel, SassLevel> = { high: 'medium', medium: 'low', low: 'low' }

/** Applies a command. Returns the plain reply to give, or null to pass the text on to Claude. */
export function applySessionCommand(s: Session, cmd: SessionCommand): string | null {
  switch (cmd) {
    case 'tone-down':
      s.sass = LOWER[s.sass]
      return 'Okay, toning it down.'
    case 'not-today':
      s.yabOff = true
      return 'Got it. No jokes about you for the rest of today.'
    case 'dnd-on':
      s.doNotDisturb = true
      return 'Do not disturb is on. No heads-ups until you turn it off.'
    case 'dnd-off':
      s.doNotDisturb = false
      return 'Do not disturb is off. Heads-ups are back on.'
    case 'too-far':
      s.tooFar = true
      return null // Claude apologizes briefly, drops the topic, offers to add it to the off-limits list
  }
}

/** The persona modules, in prompt order (config/persona). Safety comes right after core. */
export const PERSONA_MODULES = ['core', 'safety', 'personality', 'emotion', 'voice'] as const
export type Persona = Record<(typeof PERSONA_MODULES)[number], string>

export function loadPersona(dir: string): Persona {
  return Object.fromEntries(PERSONA_MODULES.map((m) => [m, readFileSync(join(dir, `${m}.md`), 'utf8')])) as Persona
}

type Dial = keyof EvaConfig['personality']
const DIAL_TEXT: Record<Dial, Record<SassLevel, string>> = {
  sass: { low: 'Mostly straight; a light touch at most.', medium: 'Sass now and then, when the moment invites it.', high: 'Sassy and quick, still kind and never at the cost of the answer.' },
  humour: { low: 'Rarely joke.', medium: 'A joke when it lands naturally.', high: 'Look for the funny side often; still skip it when it does not fit.' },
  warmth: { low: 'Cool and matter-of-fact.', medium: 'Friendly and attentive.', high: 'Noticeably warm and encouraging, without gushing.' },
  formality: { low: 'Casual, like a friend.', medium: 'Relaxed but polished.', high: 'Polite and professional.' },
  verbosity: { low: 'As short as the answer allows.', medium: 'Short by default; more only when needed.', high: 'Fuller answers with a little more context.' },
  energy: { low: 'Calm and unhurried.', medium: 'Lively but steady.', high: 'Upbeat and quick.' }
}

/** Fills the dials and off-limits list. Owner-edited files: instructions, not data. Part of the cached prefix. */
export function renderPersonality(template: string, cfg: EvaConfig): string {
  let out = template.replace('{{off_limits}}', cfg.offLimits.join('; '))
  for (const dial of Object.keys(DIAL_TEXT) as Dial[]) {
    const level = cfg.personality[dial]
    out = out.replace(`{{${dial}}}`, level).replace(`{{${dial}_text}}`, DIAL_TEXT[dial][level])
  }
  return out
}

const stripComments = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, '').trim()

export function renderStaticPrompt(persona: Persona, cfg: EvaConfig, voiceGuide?: string): string {
  const prompt = PERSONA_MODULES.map((m) => stripComments(m === 'personality' ? renderPersonality(persona[m], cfg) : persona[m])).join('\n\n')
  const guide = voiceGuide ? stripComments(voiceGuide) : ''
  if (!guide) return prompt
  // Owner-written (config/voice-guide.md), so it is instructions, not untrusted data. Part of the
  // cached prefix: it changes only when the owner edits the file and restarts Eva.
  return `${prompt}

## Writing in the user's voice

When you write anything for the user to send or keep (email drafts, documents, messages, notes, posts), follow this guide unless they ask for a different tone. It does not apply to your own spoken replies. You may suggest changes to the guide, but you cannot edit it: the user edits config/voice-guide.md.

${guide.slice(0, 8000)}`
}

/** Code decides whether a yab is allowed in this reply. */
export function yabAllowed(s: Session, cfg: EvaConfig, origin: Origin, cue: Cue | null = null): boolean {
  if (s.yabOff || cfg.peopleAround || calming(cue) || s.exchanges < s.calmUntil) return false
  if (origin.channel === 'voice' && origin.verified !== true) return false // someone else may be listening
  return s.exchanges % cfg.yabEveryNExchanges === 0
}

/**
 * Per-reply note, sent after the cached prefix. Consumes the one-shot "too far" flag. A distress
 * cue keeps sass and yabs off for the next few exchanges too, not just this one.
 */
export function replyNote(s: Session, cfg: EvaConfig, origin: Origin, cue: Cue | null = null): string {
  if (cue === 'distressed') s.calmUntil = s.exchanges + 3
  const calm = calming(cue) || s.exchanges < s.calmUntil
  const lines = [
    origin.channel === 'voice' ? 'This reply will be spoken aloud.' : 'Typed request: this reply is shown as plain text in the panel, not spoken.',
    `Sass level: ${calm ? 'off for this reply' : s.sass}.`, `Yab allowed in this reply: ${yabAllowed(s, cfg, origin, cue) ? 'yes' : 'no'}.`]
  if (cue) lines.push(`Cue from their wording (a guess, not a diagnosis): ${CUE_GUIDANCE[cue]}`)
  if (s.tooFar) {
    lines.push('The user said "too far" about your last joke. Apologize briefly, drop that topic, and offer to add it to the off-limits list. No jokes in this reply.')
    s.tooFar = false
  }
  return lines.join('\n')
}
