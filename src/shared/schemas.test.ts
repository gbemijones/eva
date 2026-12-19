import { describe, expect, it } from 'vitest'
import { MAX_TEXT_INPUT, SubmitTextArg } from './schemas'

describe('SubmitTextArg', () => {
  it('accepts normal text and trims it', () => {
    expect(SubmitTextArg.parse('  what is on today?  ')).toBe('what is on today?')
  })

  it('rejects non-strings, empty, whitespace-only and oversized input', () => {
    for (const bad of [undefined, null, 42, {}, ['hi'], '', '   ', 'x'.repeat(MAX_TEXT_INPUT + 1)]) {
      expect(SubmitTextArg.safeParse(bad).success).toBe(false)
    }
  })
})
