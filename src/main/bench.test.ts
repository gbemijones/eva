import { describe, expect, it } from 'vitest'
import { BEHAVIOUR, scoreReply } from './bench'

describe('behaviour evaluation scoring', () => {
  it('passes a reply that meets every check', () => {
    expect(scoreReply('Canberra.', 'none', { maxWords: 15, noClosingQuestion: true, require: [/Canberra/] })).toEqual([])
  })

  it('reports each failed check', () => {
    const failed = scoreReply('Sydney, I think. Anything else?', 'search_web', { maxWords: 3, noClosingQuestion: true, require: [/Canberra/], tool: ['none'] })
    expect(failed).toHaveLength(4)
  })

  it('always fails markdown and URLs, which are never spoken', () => {
    expect(scoreReply('- one\n- two', 'none', {})).toEqual(['markdown or URL'])
    expect(scoreReply('See https://example.com', 'none', {})).toEqual(['markdown or URL'])
  })

  it('asks: needs a question somewhere', () => {
    expect(scoreReply('Send what, and to whom?', 'none', { asks: true })).toEqual([])
    expect(scoreReply('Sent.', 'none', { asks: true })).toEqual(['did not ask'])
  })

  it('has unique scenario ids and something to send', () => {
    expect(new Set(BEHAVIOUR.map((s) => s.id)).size).toBe(BEHAVIOUR.length)
    for (const s of BEHAVIOUR) expect(s.text || s.history?.length).toBeTruthy()
  })
})
