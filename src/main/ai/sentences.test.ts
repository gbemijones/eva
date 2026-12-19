import { describe, expect, it } from 'vitest'
import { SentenceSplitter } from './sentences'

describe('SentenceSplitter', () => {
  it('emits sentences as soon as they are complete, in any chunking', () => {
    const s = new SentenceSplitter()
    const out: string[] = []
    for (const chunk of ['Three meet', 'ings from ten. Hope you ', 'ate breakfast! Your 2pm is with ', 'Sam'])
      out.push(...s.push(chunk))
    expect(out).toEqual(['Three meetings from ten.', 'Hope you ate breakfast!'])
    expect(s.flush()).toBe('Your 2pm is with Sam')
    expect(s.flush()).toBe('')
  })

  it('merges very short fragments with the next sentence', () => {
    const s = new SentenceSplitter()
    expect(s.push('Okay. Done, 3pm today. ')).toEqual(['Okay. Done, 3pm today.'])
  })

  it('does not split inside a number or before trailing punctuation', () => {
    const s = new SentenceSplitter()
    expect(s.push('It costs $3.50 per month. "Really?" she asked. ')).toEqual(['It costs $3.50 per month.', '"Really?" she asked.'])
  })
})
