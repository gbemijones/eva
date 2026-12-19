import { describe, expect, it } from 'vitest'
import { VoiceLoop, ANSWER_PAD_FRAMES, answerAudio, boostForBarge, voicedFrames, isWakeOnly, type LoopMode, type LoopOptions } from './loop'

const FRAME = new Float32Array(1600)

function setup(opts: Partial<LoopOptions> = {}) {
  let t = 0
  let wakeNext = false
  let segmentNext: Float32Array | null = null
  let inSpeech = false
  const modes: LoopMode[] = []
  const utterances: Float32Array[] = []
  const bargeIns: number[] = []
  const wakeFed: number[] = []
  const loop = new VoiceLoop(
    {
      accept: () => {
        wakeFed.push(t)
        const hit = wakeNext
        wakeNext = false
        return hit
      },
      reset: () => {}
    },
    {
      accept: () => {
        const s = segmentNext
        segmentNext = null
        return s ? [s] : []
      },
      inSpeech: () => inSpeech,
      reset: () => {}
    },
    () => t,
    { wakeWordEnabled: true, listenTimeoutMs: 6000, followUpMs: 8000, ...opts },
    { onMode: (m) => modes.push(m), onUtterance: (u) => utterances.push(u), onBargeIn: (r) => bargeIns.push(r.length) }
  )
  return {
    loop,
    modes,
    utterances,
    bargeIns,
    wakeFed,
    tick: (ms: number) => (t += ms),
    wake: () => (wakeNext = true),
    segment: (s: Float32Array) => (segmentNext = s),
    speaking: (v: boolean) => (inSpeech = v)
  }
}

describe('VoiceLoop', () => {
  it('starts muted and drops audio until unmuted', () => {
    const s = setup()
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('muted')
    expect(s.wakeFed).toHaveLength(0)
  })

  it('wake word, then utterance, then follow-up, then back to waiting', () => {
    const s = setup()
    s.loop.unmute()
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('waiting')
    s.wake()
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('listening')
    const utt = new Float32Array(16000)
    s.segment(utt)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy')
    expect(s.utterances).toEqual([utt])

    s.loop.done()
    expect(s.loop.current).toBe('followup')
    s.tick(7999)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('followup')
    s.tick(1)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('waiting')
    expect(s.modes).toEqual(['waiting', 'listening', 'busy', 'followup', 'waiting'])
  })

  it('follow-up accepts a new utterance without the wake word', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    s.loop.done()
    s.tick(3000)
    s.segment(new Float32Array(20))
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy')
    expect(s.utterances).toHaveLength(2)
  })

  it('listening times out to waiting when nobody speaks', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.tick(6000)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('waiting')
  })

  it('does not time out mid-sentence', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.speaking(true)
    s.tick(10000)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('listening')
  })

  it('ignores all audio while busy (transcribing or speaking)', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    const fedBefore = s.wakeFed.length
    s.segment(new Float32Array(10))
    s.wake()
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy')
    expect(s.utterances).toHaveLength(1)
    expect(s.wakeFed.length).toBe(fedBefore)
  })

  it('mute from any state closes everything', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.loop.mute()
    expect(s.loop.current).toBe('muted')
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    expect(s.utterances).toHaveLength(0)
  })

  it('without the wake word, every utterance is captured', () => {
    const s = setup({ wakeWordEnabled: false })
    s.loop.unmute()
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy')
    expect(s.wakeFed).toHaveLength(0)
  })

  it('reset (stop) goes to waiting with no follow-up window, and never unmutes', () => {
    const s = setup()
    s.loop.reset()
    expect(s.loop.current).toBe('muted')
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    s.loop.reset()
    expect(s.loop.current).toBe('waiting')
    s.loop.done() // a late done() after stop must not open the follow-up window
    expect(s.loop.current).toBe('waiting')
  })

  it('relisten after a wake-word-only utterance captures the real request', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10)) // just "Eva."
    s.loop.feed(FRAME)
    s.loop.relisten()
    expect(s.loop.current).toBe('listening')
    s.segment(new Float32Array(20)) // the actual request
    s.loop.feed(FRAME)
    expect(s.utterances).toHaveLength(2)
    expect(s.loop.current).toBe('busy')
  })

  it('listenFor captures an answer mid-turn; hold drops audio again; muted stays muted', () => {
    const s = setup()
    s.loop.listenFor(5000)
    expect(s.loop.current).toBe('muted')
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10)) // the request
    s.loop.feed(FRAME)
    s.loop.listenFor(60000) // Eva asks "approve or cancel?"
    expect(s.loop.current).toBe('listening')
    s.segment(new Float32Array(3)) // "yes"
    s.loop.feed(FRAME)
    expect(s.utterances).toHaveLength(2)
    expect(s.loop.current).toBe('busy')
    s.loop.listenFor(1000)
    s.tick(1000)
    s.loop.feed(FRAME) // answer window timed out
    expect(s.loop.current).toBe('waiting')
    s.loop.hold()
    s.wake()
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy') // a wake word cannot start a second turn
  })

  it('an approval answer is taken from the raw mic audio, so its first sound is not clipped', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    s.loop.listenFor(60000)
    for (let i = 0; i < 30; i++) s.loop.feed(FRAME)
    s.segment(new Float32Array(FRAME.length * 5)) // VAD's clipped "approve"
    s.loop.feed(FRAME)
    expect(s.utterances[1]).toHaveLength(FRAME.length * (5 + ANSWER_PAD_FRAMES))
    expect(answerAudio([FRAME, FRAME], FRAME.length * 5)).toHaveLength(FRAME.length * 2) // short buffer: all of it
  })

  it('replays the last 0.8 s into the capture so a request right after "Eva" is not clipped', () => {
    const fed: number[] = []
    let wakeAt = -1
    let n = 0
    const loop = new VoiceLoop(
      { accept: () => n++ === wakeAt, reset: () => {} },
      { accept: (f) => (fed.push(f[0]!), []), inSpeech: () => false, reset: () => {} },
      () => 0,
      { wakeWordEnabled: true, listenTimeoutMs: 6000, followUpMs: 8000 },
      { onMode: () => {}, onUtterance: () => {} }
    )
    loop.unmute()
    wakeAt = 11
    for (let i = 0; i < 12; i++) loop.feed(new Float32Array([i])) // frames 0..11, wake fires on 11
    expect(fed).toEqual([4, 5, 6, 7, 8, 9, 10, 11]) // exactly the last 8 frames, nothing older
    expect(loop.current).toBe('listening')
  })

  it('isWakeOnly matches only the bare wake word', () => {
    for (const t of ['Eva.', 'eva', ' Eva? ', 'Hey Eva.', 'Hey, Eva!']) expect(isWakeOnly(t), t).toBe(true)
    for (const t of ['', 'Eva, what is on my calendar?', 'Hey', 'Ava.', 'Okay Eva', 'Eva Eva Eva', 'Thanks Eva'])
      expect(isWakeOnly(t), t).toBe(false)
  })

  it('follow-up of 0 goes straight back to waiting', () => {
    const s = setup({ followUpMs: 0 })
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(new Float32Array(10))
    s.loop.feed(FRAME)
    s.loop.done()
    expect(s.loop.current).toBe('waiting')
  })

  it('barge-in: while Eva speaks only the wake word is heard, and nothing is captured', () => {
    const s = setup()
    s.loop.unmute()
    s.wake()
    s.loop.feed(FRAME)
    s.segment(FRAME)
    s.loop.feed(FRAME) // utterance -> busy
    expect(s.loop.current).toBe('busy')
    const fed = s.wakeFed.length
    s.loop.feed(FRAME) // busy, not speaking: dropped
    expect(s.wakeFed).toHaveLength(fed)
    s.loop.setSpeaking(true)
    for (let i = 0; i < 20; i++) s.loop.feed(FRAME)
    expect(s.bargeIns).toEqual([])
    s.wake()
    s.loop.feed(FRAME)
    expect(s.bargeIns).toEqual([15]) // last 1.5 s for the speaker check
    expect(s.utterances).toHaveLength(1) // nothing new captured
    expect(s.loop.current).toBe('busy') // the controller decides what happens next
    s.loop.setSpeaking(false)
    s.wake()
    s.loop.feed(FRAME)
    expect(s.bargeIns).toHaveLength(1)
  })

  it('with the echo-cancelled stream, barge-in listens only to it; the clean mic is ignored while busy', () => {
    const s = setup()
    s.loop.unmute()
    s.loop.feedEcho(FRAME) // waiting: the echo stream does nothing outside barge-in
    expect(s.wakeFed).toHaveLength(0)
    s.wake()
    s.loop.feed(FRAME) // the clean stream still drives the wake word
    s.segment(FRAME)
    s.loop.feed(FRAME)
    expect(s.loop.current).toBe('busy')
    s.loop.setSpeaking(true)
    s.wake()
    s.loop.feed(FRAME) // clean mic while speaking: ignored
    expect(s.bargeIns).toEqual([])
    s.loop.feedEcho(FRAME) // the pending wake hit is consumed by the echo stream
    expect(s.bargeIns).toEqual([1])
  })

  it('barge-in is off when the wake word is off', () => {
    const s = setup({ wakeWordEnabled: false })
    s.loop.unmute()
    s.segment(FRAME)
    s.loop.feed(FRAME)
    s.loop.setSpeaking(true)
    s.wake()
    s.loop.feed(FRAME)
    expect(s.bargeIns).toEqual([])
  })
})

describe('barge-in boost', () => {
  it('raises quiet echo-cancelled speech, caps gain, and leaves loud frames alone', () => {
    expect(Math.max(...boostForBarge(new Float32Array([0.05, -0.05])))).toBeCloseTo(0.5)
    expect(Math.max(...boostForBarge(new Float32Array([0.001])))).toBeCloseTo(0.01) // gain capped at 10
    expect(boostForBarge(new Float32Array([0.8]))[0]).toBeCloseTo(0.8)
  })
})

describe('barge-in voice check clip', () => {
  it('keeps only voiced frames, or all when too few are voiced', () => {
    const quiet = new Float32Array(1600).fill(0.0003)
    const loud = new Float32Array(1600).fill(0.05)
    expect(voicedFrames([quiet, loud, loud, quiet, loud, loud])).toHaveLength(4)
    expect(voicedFrames([quiet, loud, quiet])).toHaveLength(3)
  })
})
