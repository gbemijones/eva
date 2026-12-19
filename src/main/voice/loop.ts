// Listening state machine. Pure: detectors and the clock are injected, so it is unit-tested
// with fakes. Audio before the wake word is fed to the wake detector and then dropped.

export type LoopMode = 'muted' | 'waiting' | 'listening' | 'busy' | 'followup'

/**
 * True when a transcript is just the wake word ("Eva.", "Hey, Eva?"). Happens when the
 * speaker pauses after the name and VAD ends the segment before the request.
 */
export function isWakeOnly(transcript: string): boolean {
  const words = transcript.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean)
  return words.length > 0 && words.length <= 2 && words[words.length - 1] === 'eva' && (words.length === 1 || words[0] === 'hey')
}

export interface WakeDetector {
  /** Feed one frame. True when the wake word was heard in it. */
  accept(frame: Float32Array): boolean
  reset(): void
}

export interface SpeechDetector {
  /** Feed one frame. Returns any speech segments completed by it. */
  accept(frame: Float32Array): Float32Array[]
  /** True while speech is in progress (a segment has started but not ended). */
  inSpeech(): boolean
  reset(): void
}

export type LoopOptions = {
  wakeWordEnabled: boolean
  listenTimeoutMs: number
  followUpMs: number
}

export type LoopEvents = {
  onMode(mode: LoopMode): void
  /** One complete utterance, captured after the wake word or in the follow-up window. */
  onUtterance(samples: Float32Array): void
  /** Wake word heard while Eva speaks (owner decision 16). Gets the last ~1.5 s for the voice check. */
  onBargeIn?(recent: Float32Array[]): void
}

/**
 * The wake detector fires a few hundred ms after the wake word ends, so the start of the request
 * is already spoken. Keep this much recent audio while waiting and replay it into the capture.
 */
export const PREROLL_FRAMES = 8 // 8 x 100 ms
/** Audio kept while Eva speaks, for the speaker check on a barge-in. Longer clip, steadier score. */
export const BARGE_FRAMES = 15
/**
 * A one-word approval answer ("approve") is short, and the VAD segment clips its first sound,
 * so recognition misheard it. The answer is taken from the raw mic audio instead: the segment
 * plus this many frames (~1 s trailing silence the VAD waited for, ~0.5 s before the onset).
 */
export const ANSWER_PAD_FRAMES = 15

/**
 * While Eva speaks, the echo canceller also softens the owner's voice (measured -22 to -32 dBFS).
 * The barge-in spotter gets a louder copy: gain up to BARGE_MAX_GAIN, peak capped at -6 dBFS.
 * Her cancelled voice is near -70 dBFS, so it stays far below anything that could fire.
 */
export const BARGE_MAX_GAIN = 10
export function boostForBarge(frame: Float32Array): Float32Array {
  let peak = 0
  for (const s of frame) peak = Math.max(peak, Math.abs(s))
  const gain = Math.min(BARGE_MAX_GAIN, peak > 0 ? 0.5 / peak : 1)
  return gain > 1 ? frame.map((s) => s * gain) : frame
}

/**
 * The frames that hold speech (peak above -45 dBFS). With echo cancellation on, most of a
 * barge-in clip is near-silence (about -70 dBFS), which drags the voiceprint score down.
 * Falls back to all frames when fewer than 4 (0.4 s) are voiced.
 */
export function voicedFrames(frames: Float32Array[]): Float32Array[] {
  const voiced = frames.filter((f) => f.some((s) => Math.abs(s) > 0.0056))
  return voiced.length >= 4 ? voiced : frames
}

export class VoiceLoop {
  private mode: LoopMode = 'muted'
  private deadline = 0
  private recent: Float32Array[] = [] // in memory only, dropped unless the wake word fires
  private hasEcho = false // an echo-cancelled stream is arriving (feedEcho)
  private answer: Float32Array[] | null = null // raw audio of an approval answer, in memory only
  private speaking = false

  constructor(
    private readonly wake: WakeDetector,
    private readonly speech: SpeechDetector,
    private readonly now: () => number,
    private readonly opts: LoopOptions,
    private readonly events: LoopEvents,
    /** More sensitive spotter used only while Eva speaks (echo-cancelled audio is quieter). */
    private readonly bargeWake: WakeDetector = wake
  ) {}

  get current(): LoopMode {
    return this.mode
  }

  unmute(): void {
    if (this.mode === 'muted') this.toWaiting()
  }

  mute(): void {
    this.wake.reset()
    this.speech.reset()
    this.set('muted')
  }

  /** Stop shortcut: abandon the current exchange and wait for the wake word again. */
  reset(): void {
    if (this.mode !== 'muted') this.toWaiting()
  }

  /** Spoken confirmation mid-turn: capture one answer without the wake word. */
  listenFor(ms: number): void {
    if (this.mode === 'muted') return
    this.toCapture('listening', ms)
    this.answer = []
  }

  /** Back to busy (audio dropped) while a turn is still running. */
  hold(): void {
    if (this.mode !== 'muted') this.set('busy')
  }

  /**
   * Eva started or stopped speaking. While busy and speaking, only the wake detector hears the
   * mic (barge-in); nothing is captured or transcribed.
   */
  setSpeaking(on: boolean): void {
    if (on === this.speaking) return
    this.speaking = on
    this.wake.reset()
    this.bargeWake.reset()
    this.recent = []
  }

  /** The utterance was only the wake word: capture the actual request, with no reply. */
  relisten(): void {
    if (this.mode === 'busy') this.toCapture('listening', this.opts.listenTimeoutMs)
  }

  /** Called when the reply for an utterance is finished (spoken or failed). */
  done(): void {
    if (this.mode !== 'busy') return
    if (this.opts.followUpMs > 0) this.toCapture('followup', this.opts.followUpMs)
    else this.toWaiting()
  }

  feed(frame: Float32Array): void {
    switch (this.mode) {
      case 'muted':
        return // dropped: mic closed
      case 'busy':
        // Echo guard: never captured. While Eva speaks, the wake word alone can stop her.
        // With an echo-cancelled stream, only feedEcho does this; the raw mic is ignored here.
        if (this.hasEcho) return
        return this.barge(frame)
      case 'waiting':
        if (!this.opts.wakeWordEnabled) return this.capture(frame)
        this.recent.push(frame)
        if (this.recent.length > PREROLL_FRAMES) this.recent.shift()
        if (this.wake.accept(frame)) {
          this.wake.reset()
          const preroll = this.recent
          this.recent = []
          this.toCapture('listening', this.opts.listenTimeoutMs)
          for (const f of preroll) {
            if ((this.mode as LoopMode) !== 'listening') break // the replay already completed an utterance
            this.capture(f)
          }
        }
        return
      case 'listening':
      case 'followup':
        return this.capture(frame)
    }
  }

  /** Echo-cancelled mic frames (owner: clean audio for hearing, filtered audio for barge-in only). */
  feedEcho(frame: Float32Array): void {
    this.hasEcho = true
    if (this.mode === 'busy') this.barge(frame)
  }

  private barge(frame: Float32Array): void {
    if (!this.speaking || !this.opts.wakeWordEnabled || !this.events.onBargeIn) return
    this.recent.push(frame)
    if (this.recent.length > BARGE_FRAMES) this.recent.shift()
    if (this.bargeWake.accept(boostForBarge(frame))) {
      const heard = this.recent
      this.bargeWake.reset()
      this.recent = []
      this.events.onBargeIn(heard)
    }
  }

  private capture(frame: Float32Array): void {
    this.answer?.push(frame)
    const segments = this.speech.accept(frame)
    const first = segments[0]
    if (first) {
      const utterance = this.answer ? answerAudio(this.answer, first.length) : first
      this.speech.reset()
      this.set('busy')
      this.events.onUtterance(utterance)
      return
    }
    if (this.mode !== 'waiting' && !this.speech.inSpeech() && this.now() >= this.deadline) this.toWaiting()
  }

  private toCapture(mode: 'listening' | 'followup', windowMs: number): void {
    this.answer = null
    this.speech.reset()
    this.deadline = this.now() + windowMs
    this.set(mode)
  }

  private toWaiting(): void {
    this.wake.reset()
    this.speech.reset()
    this.recent = []
    this.set('waiting')
  }

  private set(mode: LoopMode): void {
    if (mode !== 'listening') this.answer = null
    if (mode === this.mode) return
    this.mode = mode
    this.events.onMode(mode)
  }
}

/** The tail of the raw answer audio: the segment's length plus ANSWER_PAD_FRAMES. */
export function answerAudio(frames: Float32Array[], segmentLength: number): Float32Array {
  const frameLength = frames[0]?.length || 1
  const keep = frames.slice(-(Math.ceil(segmentLength / frameLength) + ANSWER_PAD_FRAMES))
  const out = new Float32Array(keep.reduce((n, f) => n + f.length, 0))
  let at = 0
  for (const f of keep) {
    out.set(f, at)
    at += f.length
  }
  return out
}
