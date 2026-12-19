// Voice controller: wires mic frames, the listening loop, whisper, speaker check and speech.
// Audio lives in memory only. Nothing here writes audio to disk or logs it.
import { app, safeStorage, systemPreferences } from 'electron'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Line, OrbState, SpeechCommand, VoiceInfo } from '../../shared/ipc'
import type { VoiceConfig } from '../config'
import {
  SAMPLE_RATE,
  createEmbedder,
  createKokoro,
  createParakeet,
  parakeetFiles,
  type Transcriber,
  createSpeechDetector,
  createWakeDetector,
  kokoroFiles,
  listMacVoices,
  missingFiles,
  type Synth,
  renderSay,
  speak,
  transcribe,
  type Embedder
} from './engines'
import { createWakeDebugger } from './debug'
import { isConfirmPhrase } from '../security/gateway'
import { speakable } from '../ai/sentences'
import { concatFrames } from './wav'
import { VoiceLoop, isWakeOnly, voicedFrames, type LoopMode, type SpeechDetector } from './loop'
import { meanEmbedding, parseVoiceprint, verifySpeaker, type StoredVoiceprint } from './speaker'
import { pickVoice } from './voices'

export type SpokenAnswer = { transcript: string; verified: boolean | null }

export type VoiceUi = {
  /** Kokoro audio for the renderer to play. */
  speech(cmd: SpeechCommand): void
  state(state: OrbState): void
  mic(open: boolean): void
  line(line: Line): void
  notice(message: string | undefined): void
  info(info: VoiceInfo): void
}

const ENROLL_PROMPTS = [
  'Hey Eva, what is on my calendar today?',
  'Remind me to call the bank at three this afternoon.',
  'Play something to help me focus.',
  'Read me the latest email from my accountant.',
  'How long is the drive to the airport right now?',
  'Draft a short reply saying I will be there on Friday.',
  'What did I work out about pricing last week?',
  'Turn the volume down a little.'
]
const MIN_ENROLL_SECONDS = 1.5
const ECHO_TAIL_MS = 300

const MODE_STATE: Record<LoopMode, OrbState | null> = {
  muted: 'muted',
  waiting: 'waiting',
  listening: 'listening',
  followup: 'listening',
  busy: null // set by the controller: transcribing, thinking or speaking
}

export class Voice {
  private loop!: VoiceLoop
  private speech!: SpeechDetector
  private embedder!: Embedder
  private voiceprint: Float32Array | null = null
  private ttsVoice: string | null = null
  private current: AbortController | null = null
  private speakingJob: AbortController | null = null
  private enrollment: { embeddings: Float32Array[]; total: number } | null = null
  private ignoreUntil = 0
  private ready = false
  private debug: ((frame: Float32Array) => void) | null = null
  /** EVA_VOICE_DEBUG=1: log loop modes, scores and transcript lengths (never audio or text). */
  private readonly trace = Boolean(process.env.EVA_VOICE_DEBUG)
  private readonly voiceprintFile = join(app.getPath('userData'), 'voiceprint.bin')

  private answerWaiter: ((answer: SpokenAnswer | null) => void) | null = null
  private synth: Synth | null = null
  private cloud: ((text: string, signal: AbortSignal) => Promise<{ samples: Float32Array; sampleRate: number }>) | null = null

  /** Cloud voice (ElevenLabs) for replies; null turns it off. Ava or Kokoro remain the fallback. */
  setCloudVoice(render: typeof this.cloud): void {
    this.cloud = render
  }

  /**
   * Settings voice preview: speaks a sample with the given renderer, in the app like a reply (so
   * Stop works). Does nothing while Eva is already speaking. Returns false if it could not play.
   */
  async sample(text: string, render: NonNullable<typeof this.cloud>): Promise<boolean> {
    if (this.speakingJob) return false
    const job = new AbortController()
    this.speakingJob = job
    this.loop.setSpeaking(true)
    try {
      return await this.playInRenderer(job, async (emit) => {
        const r = await render(text, job.signal)
        if (!job.signal.aborted) emit(r.samples, r.sampleRate)
      })
    } finally {
      this.loop.setSpeaking(false)
      if (this.speakingJob === job) this.speakingJob = null
      this.ignoreUntil = Date.now() + ECHO_TAIL_MS // don't hear the sample's tail as a request
      const state = MODE_STATE[this.loop.current]
      if (state) this.ui.state(state)
    }
  }
  private transcriber: Transcriber = (samples, signal) => transcribe(this.cfg, samples, signal)
  private readonly playbacks = new Map<string, () => void>()

  constructor(
    private readonly cfg: VoiceConfig,
    private readonly keywordsFile: string,
    private readonly ui: VoiceUi,
    /**
     * Handles a spoken request; returns the reply to show, or null for none. Sentences passed to
     * onSentence while Claude streams are spoken immediately, in order.
     */
    private readonly respond: (
      text: string,
      verified: boolean | null,
      onSentence: (sentence: string) => void
    ) => Promise<string | null>,
    private readonly confirmMs: number
  ) {}

  /**
   * Speaks an approval prompt, then captures one answer without the wake word. Resolves null
   * if the window times out or Eva is stopped or muted. The gateway, not this, decides.
   */
  async askSpoken(prompt: string): Promise<SpokenAnswer | null> {
    if (!this.ready || this.isMuted) return null
    const job = this.current ?? new AbortController()
    await this.say(prompt, job)
    if (job.signal.aborted || this.isMuted) return null
    this.ignoreUntil = Date.now() + ECHO_TAIL_MS
    return new Promise((resolve) => {
      this.answerWaiter = resolve
      this.loop.listenFor(this.confirmMs)
    })
  }

  /**
   * A read-only heads-up. Spoken only when Eva is idle (waiting for the wake word); otherwise the
   * caller's on-screen line is all. Saying "Eva" stops it like any reply.
   */
  async announce(text: string): Promise<boolean> {
    if (!this.ready || this.isMuted || this.current || this.answerWaiter || this.loop.current !== 'waiting') return false
    const job = new AbortController()
    this.current = job
    this.loop.hold()
    try {
      await this.say(text, job)
    } finally {
      if (this.current === job) this.current = null
      if (!job.signal.aborted) {
        this.ignoreUntil = Date.now() + ECHO_TAIL_MS
        this.loop.reset()
      }
    }
    return true
  }

  private settleAnswer(answer: SpokenAnswer | null): void {
    const waiter = this.answerWaiter
    this.answerWaiter = null
    waiter?.(answer)
  }

  /** Loads models and the voiceprint. Throws a readable error if anything is missing. */
  async init(): Promise<void> {
    const missing = missingFiles(this.cfg, this.keywordsFile)
    if (missing.length > 0) throw new Error(`Voice files missing: ${missing.join(', ')}`)
    this.speech = createSpeechDetector(this.cfg)
    this.embedder = createEmbedder(this.cfg)
    this.loop = new VoiceLoop(
      createWakeDetector(this.cfg, this.keywordsFile),
      this.speech,
      Date.now,
      {
        wakeWordEnabled: this.cfg.wakeWordEnabled,
        listenTimeoutMs: this.cfg.listenTimeoutSeconds * 1000,
        followUpMs: this.cfg.followUpSeconds * 1000
      },
      {
        onMode: (mode) => {
          if (this.trace) console.error(`[voice-trace] ${new Date().toISOString().slice(11, 23)} mode=${mode}`)
          if (this.answerWaiter && mode === 'waiting') {
            this.settleAnswer(null) // answer window timed out
            this.loop.hold()
            return
          }
          const state = this.answerWaiter && mode === 'listening' ? 'awaiting_approval' : MODE_STATE[mode]
          if (state) this.ui.state(state)
        },
        onUtterance: (samples) => void this.handleUtterance(samples),
        onBargeIn: (recent) => this.bargeIn(recent)
      },
      createWakeDetector({ ...this.cfg, keywordsThreshold: this.cfg.bargeKeywordsThreshold, keywordsScore: this.cfg.bargeKeywordsScore }, this.keywordsFile)
    )
    if (process.env.EVA_VOICE_DEBUG === 'bank') this.debug = createWakeDebugger(this.cfg)
    if (this.trace) {
      // Debug only: report main-thread stalls over 200 ms (something blocking the event loop).
      let last = Date.now()
      setInterval(() => {
        const lag = Date.now() - last - 100
        if (lag > 200) console.error(`[voice-trace] event loop stalled ${lag}ms`)
        last = Date.now()
      }, 100).unref()
    }
    this.voiceprint = await this.loadVoiceprint()
    if (this.cfg.asrEngine === 'parakeet') {
      const missingAsr = parakeetFiles(this.cfg).filter((f) => !existsSync(f))
      try {
        if (missingAsr.length > 0) throw new Error(`missing ${missingAsr.join(', ')}`)
        this.transcriber = createParakeet(this.cfg)
      } catch (err) {
        this.ui.notice(`Parakeet speech recognition unavailable (${(err as Error).message}). Using Whisper (installed with ./scripts/setup.sh --whisper).`)
      }
    }
    if (this.cfg.ttsEngine === 'kokoro') {
      const missingTts = kokoroFiles(this.cfg).filter((f) => !existsSync(f))
      try {
        if (missingTts.length > 0) throw new Error(`missing ${missingTts.join(', ')}`)
        this.synth = createKokoro(this.cfg)
      } catch (err) {
        this.ui.notice(`Kokoro voice unavailable (${(err as Error).message}). Using the Apple voice.`)
      }
    }
    const voice = pickVoice(await listMacVoices(), this.cfg.ttsVoice)
    this.ttsVoice = voice?.name ?? null
    if (!voice) this.ui.notice(`Voice "${this.cfg.ttsVoice}" is not installed. Replies are shown as text only.`)
    this.ready = true
    this.publishInfo()
  }

  get isReady(): boolean {
    return this.ready
  }

  get isMuted(): boolean {
    return !this.ready || this.loop.current === 'muted'
  }

  /** Opens the microphone. Returns false (and stays muted) if macOS denies access. */
  async unmute(): Promise<boolean> {
    if (!this.ready) return false
    let access = systemPreferences.getMediaAccessStatus('microphone')
    if (access === 'not-determined') access = (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied'
    if (access !== 'granted') {
      this.ui.notice('Microphone access is off. Turn it on in System Settings > Privacy & Security > Microphone. Text input still works.')
      this.ui.state('error')
      return false
    }
    this.ui.mic(true)
    this.loop.unmute()
    this.ui.notice(this.cfg.wakeWordEnabled ? undefined : WAKE_OFF_WARNING)
    return true
  }

  /** Closes the microphone and cancels anything in progress. */
  mute(): void {
    if (!this.ready) return
    this.cancelCurrent()
    this.enrollment = null
    this.loop.mute()
    this.ui.mic(false)
    this.publishInfo()
  }

  /** The renderer could not open the mic (device missing, getUserMedia failed). */
  micFailed(reason: string): void {
    this.mute()
    this.ui.notice(`Microphone failed: ${reason}. Text input still works.`)
    this.ui.state('error')
  }

  /** Stop shortcut: silence speech, cancel transcription, wait for the wake word. */
  stop(): void {
    if (!this.ready) return
    this.cancelCurrent()
    this.loop.reset()
  }

  frame(frame: Float32Array): void {
    if (!this.ready) return
    this.debug?.(frame)
    if (Date.now() < this.ignoreUntil) return
    if (this.enrollment) return this.enrollFrame(frame)
    if (this.trace && this.speakingJob) this.traceSpeakingLevel(frame, 'raw')
    this.loop.feed(frame)
  }

  /** Echo-cancelled copy of the mic: only the barge-in spotter hears it, only while Eva speaks. */
  echoFrame(frame: Float32Array): void {
    if (!this.ready || this.enrollment) return
    if (this.trace && this.speakingJob) this.traceSpeakingLevel(frame, 'echo')
    this.loop.feedEcho(frame)
  }

  startEnrollment(): void {
    if (!this.ready || this.isMuted) {
      this.ui.notice('Unmute first, then set up your voice.')
      return
    }
    this.cancelCurrent()
    this.loop.reset()
    this.speech.reset()
    this.enrollment = { embeddings: [], total: this.cfg.enrollmentPhrases }
    this.ui.state('listening')
    this.publishInfo()
  }

  cancelEnrollment(): void {
    if (!this.enrollment) return
    this.enrollment = null // embeddings are dropped with it
    this.speech.reset()
    this.loop.reset()
    this.ui.state('waiting')
    this.publishInfo()
  }

  private enrollFrame(frame: Float32Array): void {
    const enrollment = this.enrollment!
    for (const segment of this.speech.accept(frame)) {
      if (segment.length / SAMPLE_RATE < MIN_ENROLL_SECONDS) {
        this.ui.notice('That was too short. Please read the whole sentence.')
        continue
      }
      try {
        enrollment.embeddings.push(this.embedder.embed(segment))
      } catch (err) {
        this.ui.notice(`Could not use that recording: ${(err as Error).message}`)
        continue
      }
      this.ui.notice(undefined)
      if (enrollment.embeddings.length >= enrollment.total) {
        void this.finishEnrollment(enrollment.embeddings)
        return
      }
      this.publishInfo()
    }
  }

  private async finishEnrollment(embeddings: Float32Array[]): Promise<void> {
    this.enrollment = null
    const print = meanEmbedding(embeddings)
    try {
      await this.saveVoiceprint(print, embeddings.length)
      this.voiceprint = print
      this.ui.line({ role: 'eva', text: 'Voice saved. I will check it after each wake word.' })
    } catch (err) {
      this.ui.line({ role: 'eva', text: `Voice not saved: ${(err as Error).message}` })
      this.ui.state('error')
    }
    this.speech.reset()
    this.loop.reset()
    this.publishInfo()
  }

  /** The answer to a pending approval. Never touches the running turn's job. */
  private async handleAnswer(samples: Float32Array): Promise<void> {
    const waiter = this.answerWaiter
    this.answerWaiter = null
    this.ui.state('transcribing')
    try {
      const heard = await this.transcriber(samples, new AbortController().signal)
      const v = this.verify(samples)
      if (this.trace) console.error(`[voice-trace] approval answer heard=${JSON.stringify(heard.slice(0, 24))} confirmPhrase=${isConfirmPhrase(heard)} audio=${(samples.length / SAMPLE_RATE).toFixed(1)}s`)
      this.ui.line({ role: 'you', text: heard, ...v })
      waiter?.({ transcript: heard, verified: v.verified ?? null })
    } catch {
      waiter?.(null)
    } finally {
      this.loop.hold() // the turn is still running
    }
  }

  private async handleUtterance(samples: Float32Array): Promise<void> {
    if (this.answerWaiter) return this.handleAnswer(samples)
    const job = new AbortController()
    this.current = job
    this.ui.state('transcribing')
    try {
      this.t0 = Date.now()
      const text = this.transcriber(samples, job.signal) // Parakeet off-thread, or whisper in its own process
      const verified = this.verify(samples) // runs here while whisper works
      const heard = await text
      this.stage('transcribed')
      const wakeOnly = isWakeOnly(heard)
      if (this.trace) {
        console.error(`[voice-trace] transcript chars=${heard.length} audio=${(samples.length / SAMPLE_RATE).toFixed(1)}s wakeOnly=${wakeOnly}`)
      }
      if (job.signal.aborted) return
      if (wakeOnly) {
        this.loop.relisten() // "Eva," then a pause: wait for the actual request, say nothing
        return
      }
      if (!heard) {
        await this.say("Sorry, I didn't catch that.", job)
        return
      }
      this.ui.line({ role: 'you', text: heard, ...verified })
      this.ui.state('thinking')
      this.stage('ui updated')
      let spoken = 0
      let queue: Promise<void> = Promise.resolve()
      const onSentence = (sentence: string): void => {
        if (spoken++ === 0) {
          this.stage('first sentence')
          this.holdSpeaking = true
          this.speakingJob = job
          this.loop.setSpeaking(true)
        }
        queue = queue.then(() => (job.signal.aborted ? undefined : this.say(sentence, job)))
      }
      const reply = await this.respond(heard, verified.verified ?? null, onSentence)
      this.stage('reply ready')
      if (job.signal.aborted || !reply) return
      this.ui.line({ role: 'eva', text: reply })
      if (spoken > 0) await queue // already being spoken sentence by sentence
      else await this.say(reply, job)
    } catch (err) {
      if (job.signal.aborted) return
      this.ui.line({ role: 'eva', text: `I couldn't transcribe that. ${(err as Error).message}` })
    } finally {
      if (this.holdSpeaking) this.releaseSpeaking()
      if (this.current === job) this.current = null
      if (!job.signal.aborted) {
        this.ignoreUntil = Date.now() + ECHO_TAIL_MS
        this.loop.done()
      }
    }
  }

  private verify(samples: Float32Array, threshold = this.cfg.speakerThreshold): Pick<Line, 'verified' | 'score'> {
    if (!this.voiceprint) return { verified: null }
    try {
      const v = verifySpeaker(this.voiceprint, this.embedder.embed(samples), threshold)
      if (this.trace) console.error(`[voice-trace] verify score=${v.score.toFixed(3)} seconds=${(samples.length / SAMPLE_RATE).toFixed(1)}`)
      return { verified: v.verified, score: Math.round(v.score * 100) / 100 }
    } catch {
      return { verified: false } // too short or failed: treat as not verified, never as verified
    }
  }

  private t0 = 0

  /** Debug trace only: milliseconds since the utterance ended (VAD silence excluded). */
  private stage(name: string): void {
    if (this.trace) console.error(`[voice-trace] +${Date.now() - this.t0}ms ${name}`)
  }

  /** The renderer finished (or stopped) playing a Kokoro reply. */
  playDone(id: string): void {
    this.playbacks.get(id)?.()
  }

  /** Streams Kokoro audio to the renderer. Returns false if generation failed (caller falls back). */
  private sayKokoro(synth: Synth, text: string, job: AbortController): Promise<boolean> {
    return this.playInRenderer(job, (emit) => synth.synthesize(text, (samples) => emit(samples, synth.sampleRate), job.signal))
  }

  /**
   * Plays speech inside the app (Web Audio). Chromium's echo canceller only subtracts audio the
   * app itself plays, so this is what lets "Eva" be heard over her own voice. Returns false if
   * producing audio failed (caller falls back).
   */
  private async playInRenderer(
    job: AbortController,
    produce: (emit: (samples: Float32Array, sampleRate: number) => void) => Promise<unknown>
  ): Promise<boolean> {
    const id = randomUUID()
    let seconds = 0
    const done = new Promise<void>((resolve) => this.playbacks.set(id, resolve))
    const onAbort = (): void => {
      this.ui.speech({ kind: 'stop', id })
      this.playbacks.get(id)?.()
    }
    job.signal.addEventListener('abort', onAbort)
    this.ui.state('speaking')
    try {
      await produce((samples, sampleRate) => {
        if (seconds === 0) this.stage('first audio chunk')
        seconds += samples.length / sampleRate
        const v = this.cfg.ttsVolume
        this.ui.speech({ kind: 'chunk', id, samples: v < 1 ? samples.map((x) => x * v) : samples, sampleRate })
      })
      if (job.signal.aborted) return true
      this.ui.speech({ kind: 'end', id })
      // Safety net if the renderer never answers (window gone): audio length plus 5 s.
      await Promise.race([done, new Promise((r) => setTimeout(r, seconds * 1000 + 5000))])
      return true
    } catch (err) {
      this.ui.speech({ kind: 'stop', id })
      if (this.trace) console.error(`[voice-trace] in-app speech failed: ${(err as Error).message}`)
      return false
    } finally {
      job.signal.removeEventListener('abort', onAbort)
      this.playbacks.delete(id)
    }
  }

  private async say(raw: string, job: AbortController): Promise<void> {
    const text = speakable(raw)
    if (!text) return
    this.speakingJob = job
    this.loop.setSpeaking(true)
    try {
      const cloud = this.cloud
      if (cloud && (await this.playInRenderer(job, async (emit) => {
        const r = await cloud(text, job.signal)
        if (!job.signal.aborted) emit(r.samples, r.sampleRate)
      }))) return
      if (job.signal.aborted) return
      if (this.synth && (await this.sayKokoro(this.synth, text, job))) return
      if (!this.ttsVoice) return
      const voice = this.ttsVoice
      if (await this.playInRenderer(job, async (emit) => {
        const r = await renderSay(text, voice, this.cfg.ttsRate, job.signal)
        if (!job.signal.aborted) emit(r.samples, r.sampleRate)
      })) return
      this.ui.state('speaking')
      await speak(text, voice, this.cfg.ttsRate, job.signal, this.cfg.ttsVolume) // fallback: plays outside the app, no echo cancelling
    } catch (err) {
      if (!job.signal.aborted) this.ui.line({ role: 'eva', text: `${(err as Error).message}. The reply is shown above.` })
    } finally {
      // A multi-sentence reply holds "speaking" across sentences (see the reply flow), so the
      // wake detector is not reset between sentences and "Eva" can land in any gap.
      if (!this.holdSpeaking) {
        this.loop.setSpeaking(false)
        if (this.speakingJob === job) this.speakingJob = null
      }
    }
  }

  private holdSpeaking = false
  private levelPeak = 0
  private levelFrames = 0
  private echoPeak = 0

  /** Debug only: mic peak level once a second while Eva speaks (barge-in tuning). */
  private traceSpeakingLevel(frame: Float32Array, kind: 'raw' | 'echo'): void {
    if (kind === 'echo') {
      for (const s of frame) this.echoPeak = Math.max(this.echoPeak, Math.abs(s))
      return
    }
    for (const s of frame) this.levelPeak = Math.max(this.levelPeak, Math.abs(s))
    if (++this.levelFrames < 10) return
    const db = (p: number): string => (20 * Math.log10(p || 1e-9)).toFixed(1)
    console.error(`[voice-trace] speaking mic peak raw=${db(this.levelPeak)}dBFS echo=${db(this.echoPeak)}dBFS mode=${this.loop.current}`)
    this.echoPeak = 0
    this.levelPeak = 0
    this.levelFrames = 0
  }

  private releaseSpeaking(): void {
    this.holdSpeaking = false
    this.loop.setSpeaking(false)
    this.speakingJob = null
  }

  /**
   * "Eva" while Eva speaks (owner decision 16): stop talking and drop the turn, like the stop
   * shortcut. With a voiceprint, only the owner's voice counts, so her own voice saying "Eva"
   * through the speakers cannot stop her.
   */
  private bargeIn(recent: Float32Array[]): void {
    if (!this.speakingJob) return
    // Echo-cancelled audio scores lower against the voiceprint (enrolled on clean audio), so barge-in
    // has its own, lower threshold. It only stops Eva, like the stop shortcut.
    const v = this.voiceprint ? this.verify(concatFrames(voicedFrames(recent)), this.cfg.bargeSpeakerThreshold) : { verified: null }
    if (this.trace) console.error(`[voice-trace] barge-in verified=${v.verified}`)
    if (v.verified === false) return
    this.speakingJob.abort()
    this.stop()
  }

  private cancelCurrent(): void {
    this.current?.abort()
    this.current = null
    this.settleAnswer(null)
  }

  private publishInfo(): void {
    const e = this.enrollment
    this.ui.info({
      ready: this.ready,
      enrolled: this.voiceprint !== null,
      wakeWordEnabled: this.cfg.wakeWordEnabled,
      enrolling: e
        ? { done: e.embeddings.length, total: e.total, prompt: ENROLL_PROMPTS[e.embeddings.length % ENROLL_PROMPTS.length]! }
        : null
    })
  }

  private async loadVoiceprint(): Promise<Float32Array | null> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.voiceprintFile)
    } catch {
      return null // not enrolled yet
    }
    try {
      const { result } = await safeStorage.decryptStringAsync(encrypted)
      return Float32Array.from(parseVoiceprint(result).embedding)
    } catch (err) {
      this.ui.notice(`Saved voice could not be read (${(err as Error).message}). Set up your voice again.`)
      return null
    }
  }

  private async saveVoiceprint(print: Float32Array, samples: number): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Keychain encryption is unavailable, so nothing was stored.')
    }
    const stored: StoredVoiceprint = {
      dim: print.length,
      embedding: Array.from(print),
      samples,
      createdAt: new Date().toISOString()
    }
    await writeFile(this.voiceprintFile, await safeStorage.encryptStringAsync(JSON.stringify(stored)), { mode: 0o600 })
  }
}

export const WAKE_OFF_WARNING =
  'Wake word is off: everything said near the Mac goes to Eva, including other people, calls and videos. More false actions, more cost, less privacy.'
