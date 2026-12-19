// Learning from feedback (persona layer E), through memory only: Eva never retrains. Code spots
// corrections in the owner's own words; Claude fixes the reply now and, for lasting ones,
// proposes a memory the owner approves. One-off corrections are not treated as preferences.

export type Correction = 'brevity' | 'accuracy' | 'misunderstood' | 'tone'

const KINDS: Array<[Correction, RegExp]> = [
  ['brevity', /\b(too long|shorter|too much (?:info|information|detail)|stop explaining|i didn'?t ask (?:for|you)|just the answer|get to the point|straight to the point)\b/i],
  ['tone', /\b(too sassy|not funny|stop joking|tone it down|too much attitude|don'?t be rude|that was rude)\b/i],
  ['misunderstood', /\b(not what i (?:asked|said|meant)|no,? i (?:said|meant|asked)|you misunderstood|that'?s not (?:it|what i meant))\b/i],
  ['accuracy', /\b(that'?s (?:wrong|not right|incorrect|not true)|you'?re wrong|wrong answer|that'?s false)\b/i]
]

export function detectCorrection(text: string): Correction | null {
  for (const [kind, re] of KINDS) if (re.test(text)) return kind
  return null
}

/**
 * Note for this reply. `count` is how many times this kind came up this session. A repeat is a
 * pattern worth proposing as a memory; a single one is not.
 */
export function correctionNote(kind: Correction, count: number, memoryOn: boolean): string {
  const fix = 'The user is correcting you. Fix it in this reply; no defending, no long apology.'
  if (!memoryOn) return fix
  if (count >= 2 && kind !== 'accuracy') {
    return `${fix} This is correction ${count} of this kind today: propose saving the preference behind it with save_memory (category correction or communication). They approve.`
  }
  return `${fix} If it is clearly a lasting preference rather than about this answer, you may propose saving it with save_memory; otherwise don't.`
}

/** "memory on" / "memory off" / "stop remembering" as the whole utterance. */
export function detectMemoryToggle(text: string): boolean | null {
  const norm = text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const m = /^(?:hey )?(?:eva )?(?:turn )?(?:memory (on|off)|(stop|start) remembering(?: things)?)$/.exec(norm)
  if (!m) return null
  return m[1] === 'on' || m[2] === 'start'
}

/** "Eva, start dictation" / "stop dictation" as the whole utterance (brief section 8). */
export function detectDictation(text: string): 'start' | 'stop' | null {
  const norm = text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const m = /^(?:hey )?(?:eva )?(start|stop|end) dictation$/.exec(norm)
  return m ? (m[1] === 'start' ? 'start' : 'stop') : null
}
