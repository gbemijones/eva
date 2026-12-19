// Reading the room (persona/emotion.md): a cheap, code-only cue from the owner's wording. No AI
// call. It is a guess, never a diagnosis; Claude's own reading of the conversation wins. Code uses
// it for the hard rules only: no sass or yabs when the owner seems distressed or frustrated.

export type Cue = 'distressed' | 'frustrated' | 'rushed' | 'playful' | 'curious'

const DISTRESS =
  /\b(stressed|overwhelmed|anxious|anxiety|exhausted|burn(?:ed|t) out|depressed|lonely|heartbroken|grieving|crying|can'?t cope|panick(?:ing|ed)|bad day|rough day|hate my life|passed away|died|funeral|break ?up|lost my (?:job|mum|mom|dad|father|mother|brother|sister|friend))\b/i
const FRUSTRATION =
  /\b(still (?:doesn'?t|isn'?t|not|won'?t)|doesn'?t work|not working|wtf|ffs|seriously\??|ugh+|annoying|useless|for the (?:last|third|second) time|i (?:already )?told you|why (?:is|isn'?t|won'?t|does|doesn'?t|can'?t) (?:it|this|you))\b|!{2,}/i
const RUSHED = /\b(quick(?:ly)?|just tell me|tl;?dr|in short|briefly|one word|yes or no|short answer)\b/i
const PLAYFUL = /\b(lol|lmao|haha+|hehe+|jk|kidding|joking|banter|roast me)\b|[\u{1F602}\u{1F923}\u{1F61C}\u{1F60F}]/iu
const CURIOUS = /^\s*(?:eva,?\s*)?(why|how come|how does|how do|what if|i wonder)\b|\bcurious\b/i

/** Mostly capitals over at least three words reads as shouting. */
const shouting = (t: string): boolean => {
  const words = t.match(/[A-Za-z]{2,}/g) ?? []
  return words.length >= 3 && words.filter((w) => w === w.toUpperCase()).length / words.length > 0.7
}

/** Strongest cue first: support beats everything, then frustration, then the lighter ones. */
export function detectCue(text: string): Cue | null {
  if (DISTRESS.test(text)) return 'distressed'
  if (FRUSTRATION.test(text) || shouting(text)) return 'frustrated'
  if (RUSHED.test(text)) return 'rushed'
  if (PLAYFUL.test(text)) return 'playful'
  if (CURIOUS.test(text)) return 'curious'
  return null
}

export const CUE_GUIDANCE: Record<Cue, string> = {
  distressed: 'they may be stressed or upset. No sass, no jokes. Be steady and kind; listen before advising.',
  frustrated: 'they may be frustrated. No jokes, no extra explanation. Fix it.',
  rushed: 'they want it quick. The answer only.',
  playful: 'they seem playful. Play along if it fits.',
  curious: 'they seem curious. Engage, still without padding.'
}

/** True when this cue forbids sass and yabs in code (not left to the model). */
export const calming = (c: Cue | null): boolean => c === 'distressed' || c === 'frustrated'
