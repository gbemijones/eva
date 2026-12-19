// Splits streamed text into speakable sentences, so Eva can start talking before Claude finishes.

const MIN_CHARS = 12 // merge very short fragments ("Okay." "Sure!") with what follows

export class SentenceSplitter {
  private buffer = ''

  /** Adds streamed text; returns any sentences now complete. */
  push(delta: string): string[] {
    this.buffer += delta
    const out: string[] = []
    const end = /[.!?]+["')\]]*\s+/g
    let start = 0
    let m: RegExpExecArray | null
    while ((m = end.exec(this.buffer))) {
      const sentence = this.buffer.slice(start, m.index + m[0].length).trim()
      if (sentence.length >= MIN_CHARS) {
        out.push(sentence)
        start = m.index + m[0].length
      }
    }
    this.buffer = this.buffer.slice(start)
    return out
  }

  /** Whatever is left when the stream ends. */
  flush(): string {
    const rest = this.buffer.trim()
    this.buffer = ''
    return rest
  }
}

/**
 * Text as it should be heard (persona/voice.md): markdown, bullets, headings, code ticks, emoji and
 * URLs are never read aloud. A link keeps its words; a bare URL is dropped.
 */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [words](url) -> words
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '') // headings
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '') // list markers
    .replace(/(\*\*|__|\*|_|`)(?=\S)([^\n]*?\S)\1/g, '$2') // emphasis and code
    .replace(/[`*#|>]/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}
