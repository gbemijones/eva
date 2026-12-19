// Native engines: sherpa-onnx (wake word, VAD, speaker embedding), whisper.cpp, macOS `say`.
// Every child process gets fixed arguments; user text only ever goes in through stdin.
import { execFile, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GenerationConfig,
  KeywordSpotter,
  OfflineRecognizer,
  OfflineTts,
  SpeakerEmbeddingExtractor,
  Vad
} from 'sherpa-onnx-node'
import type { VoiceConfig } from '../config'
import type { SpeechDetector, WakeDetector } from './loop'
import { parseSayVoices, type MacVoice } from './voices'
import { decodeWav, encodeWav } from './wav'

export const SAMPLE_RATE = 16000
const KWS_DIR = 'kws/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'
const KWS_SUFFIX = 'epoch-12-avg-2-chunk-16-left-64.int8.onnx'
const VAD_MODEL = 'vad/silero_vad.onnx'
const SPEAKER_MODEL = 'speaker/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
const VAD_WINDOW = 512 // Silero window at 16 kHz

/**
 * Lists required files that are missing, so startup can fail with one clear message. Speech
 * recognition needs Parakeet or Whisper, not both: Whisper (an optional setup step) is required
 * only when it is the chosen engine or Parakeet's files are incomplete.
 */
export function missingFiles(cfg: VoiceConfig, keywordsFile: string): string[] {
  const kws = join(cfg.modelsDir, KWS_DIR)
  const absent = (files: string[]): string[] => files.filter((f) => !existsSync(f))
  const whisper = absent([whisperModelPath(cfg), cfg.whisperCli])
  const parakeet = cfg.asrEngine === 'parakeet' ? absent(parakeetFiles(cfg)) : null
  const asr = parakeet === null ? whisper : parakeet.length === 0 || whisper.length === 0 ? [] : [...parakeet, ...whisper]
  return [
    ...absent([
      ...['encoder', 'decoder', 'joiner'].map((p) => join(kws, `${p}-${KWS_SUFFIX}`)),
      join(kws, 'tokens.txt'),
      keywordsFile,
      join(cfg.modelsDir, VAD_MODEL),
      join(cfg.modelsDir, SPEAKER_MODEL)
    ]),
    ...asr
  ]
}

export function createWakeDetector(cfg: VoiceConfig, keywordsFile: string): WakeDetector {
  const dir = join(cfg.modelsDir, KWS_DIR)
  const kws = new KeywordSpotter({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(dir, `encoder-${KWS_SUFFIX}`),
        decoder: join(dir, `decoder-${KWS_SUFFIX}`),
        joiner: join(dir, `joiner-${KWS_SUFFIX}`)
      },
      tokens: join(dir, 'tokens.txt'),
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    },
    keywordsFile,
    keywordsThreshold: cfg.keywordsThreshold,
    keywordsScore: cfg.keywordsScore
  })
  let stream = kws.createStream()
  return {
    accept(frame) {
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: frame })
      let heard = false
      while (kws.isReady(stream)) {
        kws.decode(stream)
        if (kws.getResult(stream).keyword) {
          heard = true
          kws.reset(stream)
        }
      }
      return heard
    },
    reset() {
      stream = kws.createStream() // a fresh stream drops any buffered pre-wake audio
    }
  }
}

export function createSpeechDetector(cfg: VoiceConfig): SpeechDetector {
  const vad = new Vad(
    {
      sileroVad: {
        model: join(cfg.modelsDir, VAD_MODEL),
        threshold: 0.5,
        minSilenceDuration: cfg.vadMinSilenceSeconds,
        minSpeechDuration: 0.25,
        maxSpeechDuration: cfg.maxUtteranceSeconds,
        windowSize: VAD_WINDOW
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    },
    cfg.maxUtteranceSeconds + 5
  )
  let pending = new Float32Array(0)
  return {
    accept(frame) {
      const joined = new Float32Array(pending.length + frame.length)
      joined.set(pending)
      joined.set(frame, pending.length)
      let i = 0
      for (; i + VAD_WINDOW <= joined.length; i += VAD_WINDOW) vad.acceptWaveform(joined.subarray(i, i + VAD_WINDOW))
      pending = joined.slice(i)
      const segments: Float32Array[] = []
      while (!vad.isEmpty()) {
        segments.push(Float32Array.from(vad.front(false).samples)) // no external buffers in Electron
        vad.pop()
      }
      return segments
    },
    inSpeech: () => vad.isDetected(),
    reset() {
      vad.reset()
      pending = new Float32Array(0)
    }
  }
}

export type Embedder = { dim: number; embed(samples: Float32Array): Float32Array }

export function createEmbedder(cfg: VoiceConfig): Embedder {
  const extractor = new SpeakerEmbeddingExtractor({
    model: join(cfg.modelsDir, SPEAKER_MODEL),
    numThreads: 1,
    provider: 'cpu',
    debug: 0
  })
  return {
    dim: extractor.dim,
    embed(samples) {
      const stream = extractor.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
      stream.inputFinished()
      if (!extractor.isReady(stream)) throw new Error('Speech too short for a voice check')
      return Float32Array.from(extractor.compute(stream, false))
    }
  }
}

function whisperModelPath(cfg: VoiceConfig): string {
  return join(cfg.modelsDir, 'whisper', `ggml-${cfg.whisperModel}.bin`)
}

const NON_SPEECH = /^\s*[[(][^\])]*[\])]\s*$/ // "[BLANK_AUDIO]", "(music)"

/**
 * Transcribes one utterance with whisper-cli. The WAV goes through stdin; nothing is
 * written to disk. ponytail: one process per utterance reloads the model each time;
 * switch to whisper-server kept warm during the follow-up window if the benchmark shows
 * model load dominates.
 */
export function transcribe(cfg: VoiceConfig, samples: Float32Array, signal: AbortSignal): Promise<string> {
  // -f - reads stdin and sets the output file to "-" (stdout); -otxt selects plain text for it.
  const args = ['-m', whisperModelPath(cfg), '-f', '-', '-l', 'en', '-t', String(cfg.whisperThreads), '-nt', '-np', '-otxt']
  // Vocabulary hint (Eva's name, session commands). Passed as one argument, never through a shell.
  if (cfg.whisperPrompt) args.push('--prompt', cfg.whisperPrompt)
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.whisperCli, args, { stdio: ['pipe', 'pipe', 'pipe'], signal, timeout: 60_000 })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-2000)))
    child.on('error', (e) => reject(signal.aborted ? new Error('Cancelled') : new Error(`whisper.cpp did not start: ${e.message}`)))
    child.on('close', (code) => {
      if (signal.aborted) return reject(new Error('Cancelled'))
      if (code !== 0) {
        const last = err.trim().split('\n').pop() ?? ''
        return reject(new Error(`whisper.cpp failed (exit ${code}): ${last}`))
      }
      const text = out.replace(/\s+/g, ' ').trim()
      resolve(NON_SPEECH.test(text) ? '' : text)
    })
    child.stdin.on('error', () => {}) // the close handler reports the real failure
    child.stdin.end(encodeWav(samples, SAMPLE_RATE))
  })
}

const PARAKEET_DIR = 'asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'

export function parakeetFiles(cfg: VoiceConfig): string[] {
  const d = join(cfg.modelsDir, PARAKEET_DIR)
  return ['encoder', 'decoder', 'joiner'].map((p) => join(d, `${p}.int8.onnx`)).concat(join(d, 'tokens.txt'))
}

export type Transcriber = (samples: Float32Array, signal: AbortSignal) => Promise<string>

/**
 * Parakeet TDT 0.6B v2 (NVIDIA, CC-BY-4.0) via sherpa-onnx. decodeAsync runs off the main
 * thread. Hotwords bias recognition toward Eva's name and session commands.
 */
export function createParakeet(cfg: VoiceConfig): Transcriber {
  const dir = join(cfg.modelsDir, PARAKEET_DIR)
  // The release ships no bpe.vocab; the official example derives one from tokens.txt.
  const bpeVocab = join(dir, 'bpe.vocab')
  if (!existsSync(bpeVocab)) {
    const tokens = readFileSync(join(dir, 'tokens.txt'), 'utf8')
    const vocab = tokens.split('\n').filter((l) => l.trim()).map((l) => `${l.split(' ')[0]}\t-1.0`)
    writeFileSync(bpeVocab, `${vocab.join('\n')}\n`)
  }
  const recognizer = new OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(dir, 'encoder.int8.onnx'),
        decoder: join(dir, 'decoder.int8.onnx'),
        joiner: join(dir, 'joiner.int8.onnx')
      },
      tokens: join(dir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
      modelType: 'nemo_transducer',
      modelingUnit: 'bpe',
      bpeVocab
    },
    decodingMethod: 'modified_beam_search', // required for hotwords
    hotwordsScore: 2.0
  })
  return async (samples, signal) => {
    const stream = recognizer.createStream(cfg.asrHotwords || undefined)
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
    const result = await recognizer.decodeAsync(stream)
    if (signal.aborted) throw new Error('Cancelled')
    return result.text.replace(/\s+/g, ' ').trim()
  }
}

const KOKORO_DIR = 'tts/kokoro-int8-en-v0_19'
const TTS_LEXICON = 'tts/lexicon-en-us.txt'

export function kokoroFiles(cfg: VoiceConfig): string[] {
  const d = join(cfg.modelsDir, KOKORO_DIR)
  return [join(d, 'model.int8.onnx'), join(d, 'voices.bin'), join(d, 'tokens.txt'), join(cfg.modelsDir, TTS_LEXICON)]
}

export type Synth = {
  sampleRate: number
  /** Streams audio sentence by sentence. Stops generating when the signal aborts. */
  synthesize(text: string, onChunk: (samples: Float32Array) => void, signal: AbortSignal): Promise<void>
}

/** Kokoro via sherpa-onnx. Runs off the main thread (generateAsync), so Eva never freezes. */
export function createKokoro(cfg: VoiceConfig): Synth {
  const [model, voices, tokens, lexicon] = kokoroFiles(cfg) as [string, string, string, string]
  const tts = new OfflineTts({
    model: { kokoro: { model, voices, tokens, lexicon }, numThreads: 2, provider: 'cpu', debug: 0 },
    maxNumSentences: 1 // one sentence per chunk: the first sentence plays while the rest generate
  })
  return {
    sampleRate: tts.sampleRate,
    async synthesize(text, onChunk, signal) {
      await tts.generateAsync({
        text,
        generationConfig: new GenerationConfig({ sid: cfg.kokoroSpeaker, speed: 1.0, silenceScale: 0.2 }),
        enableExternalBuffer: false, // Electron forbids external buffers
        onProgress: (info) => {
          if (signal.aborted) return false
          if (info.samples.length > 0) onChunk(Float32Array.from(info.samples))
          return true
        }
      })
    }
  }
}

export function listMacVoices(): Promise<MacVoice[]> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/say', ['-v', '?'], { timeout: 10_000 }, (e, stdout) =>
      e ? reject(new Error(`Cannot list voices: ${e.message}`)) : resolve(parseSayVoices(stdout))
    )
  })
}

/** Speaks text with `say`. Resolves when done or when the signal aborts (stop shortcut). */
/** Text for `say`: reply text cannot carry its own [[...]] speech commands; volume is Eva's setting. */
export const sayText = (text: string, volume: number): string =>
  `${volume < 1 ? `[[volm ${volume}]] ` : ''}${text.replace(/\[\[/g, '[ [')}`

/**
 * Renders one sentence with the Apple voice to samples, so Eva can play it inside the app where
 * Chromium's echo canceller subtracts it from the mic (barge-in). The temp file is deleted at once.
 */
export async function renderSay(text: string, voice: string, rate: number | null, signal: AbortSignal): Promise<{ samples: Float32Array; sampleRate: number }> {
  const dir = await mkdtemp(join(tmpdir(), 'eva-say-'))
  const file = join(dir, 'speech.wav')
  try {
    await new Promise<void>((resolve, reject) => {
      const args = ['-v', voice, ...(rate === null ? [] : ['-r', String(rate)]), '-o', file, '--file-format=WAVE', '--data-format=LEI16@22050', '-f', '-']
      const child = spawn('/usr/bin/say', args, { signal })
      let err = ''
      child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
      child.on('error', (e) => reject(new Error(`Speech failed: ${e.message}`)))
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Speech failed (exit ${code}): ${err.trim()}`))))
      child.stdin.on('error', () => {})
      child.stdin.end(sayText(text, 1))
    })
    return decodeWav(await readFile(file))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function speak(text: string, voice: string, rate: number | null, signal: AbortSignal, volume = 1): Promise<void> {
  return new Promise((resolve, reject) => {
    // No -r unless set: forcing a rate makes Premium voices sound processed (owner listening test).
    const args = ['-v', voice, ...(rate === null ? [] : ['-r', String(rate)]), '-f', '-']
    const child = spawn('/usr/bin/say', args, { signal })
    let err = ''
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
    child.on('error', (e) => (signal.aborted ? resolve() : reject(new Error(`Speech failed: ${e.message}`))))
    child.on('close', (code) => {
      if (signal.aborted || code === 0) return resolve()
      reject(new Error(`Speech failed (exit ${code}): ${err.trim()}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(sayText(text, volume))
  })
}
