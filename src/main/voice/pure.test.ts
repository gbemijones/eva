import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { VoiceConfig, loadVoiceConfig } from '../config'
import { cosineSimilarity, meanEmbedding, parseVoiceprint, verifySpeaker } from './speaker'
import { parseSayVoices, pickVoice } from './voices'
import { concatFrames, decodeWav, encodeWav } from './wav'
import { missingFiles, parakeetFiles, sayText } from './engines'

describe('encodeWav', () => {
  it('writes a valid 16 kHz mono 16-bit header and clamps samples', () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2, -2]), 16000)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.readUInt32LE(40)).toBe(10)
    expect([0, 1, 2, 3, 4].map((i) => wav.readInt16LE(44 + i * 2))).toEqual([0, 32767, -32768, 32767, -32768])
  })

  it('concatFrames keeps order', () => {
    expect(Array.from(concatFrames([new Float32Array([1, 2]), new Float32Array([3])]))).toEqual([1, 2, 3])
  })
})

describe('speaker verification', () => {
  it('cosine similarity basics', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1)
    expect(() => cosineSimilarity([1], [1, 2])).toThrow()
  })

  it('voiceprint is the mean of normalised embeddings, and the threshold decides', () => {
    const print = meanEmbedding([
      [2, 0],
      [0, 4]
    ])
    expect(Array.from(print)).toEqual([0.5, 0.5])
    expect(verifySpeaker(print, [1, 1], 0.9).verified).toBe(true)
    expect(verifySpeaker(print, [1, -1], 0.9).verified).toBe(false)
  })

  it('rejects a corrupt stored voiceprint', () => {
    expect(() => parseVoiceprint('{"dim":2,"embedding":[1],"samples":1,"createdAt":"x"}')).toThrow()
    expect(() => parseVoiceprint('{"dim":2,"embedding":[1,null],"samples":1,"createdAt":"x"}')).toThrow()
    expect(parseVoiceprint('{"dim":2,"embedding":[1,2],"samples":1,"createdAt":"x"}').dim).toBe(2)
  })
})

describe('macOS voice choice', () => {
  const sample = [
    'Samantha            en_US    # Hello, my name is Samantha.',
    'Daniel              en_GB    # Hello, my name is Daniel.',
    'Zoe (Enhanced)      en_US    # Hello, my name is Zoe.',
    'Ava (Premium)       en_US    # Hello, my name is Ava.',
    'Amélie              fr_CA    # Bonjour, je m’appelle Amélie.',
    'garbage line'
  ].join('\n')

  it('parses names, locales and quality', () => {
    const v = parseSayVoices(sample)
    expect(v).toHaveLength(5)
    expect(v[3]).toEqual({ name: 'Ava (Premium)', locale: 'en_US', quality: 'premium' })
  })

  it('auto picks Premium English, a named voice only if installed', () => {
    const v = parseSayVoices(sample)
    expect(pickVoice(v, 'auto')?.name).toBe('Ava (Premium)')
    expect(pickVoice(v.filter((x) => x.quality === 'default'), 'auto')?.name).toBe('Samantha')
    expect(pickVoice(v, 'Daniel')?.name).toBe('Daniel')
    expect(pickVoice(v, 'Siri Voice 1')).toBeNull()
    expect(pickVoice([], 'auto')).toBeNull()
  })
})

describe('voice config', () => {
  it('the committed config/voice.json is valid and expands ~', () => {
    const c = loadVoiceConfig(resolve(__dirname, '../../../config/voice.json'))
    expect(c.whisperModel).toBe('base.en')
    expect(c.followUpSeconds).toBe(8)
    expect(c.wakeWordEnabled).toBe(true)
    expect(c.modelsDir.startsWith('~')).toBe(false)
  })

  it('rejects a whisper prompt that would bias recognition toward confirm phrases', () => {
    const c = loadVoiceConfig(resolve(__dirname, '../../../config/voice.json'))
    expect(c.whisperPrompt).toContain('tone it down')
    for (const bad of ['Eva. Yes.', 'approve', 'Go ahead please']) {
      expect(VoiceConfig.safeParse({ ...c, whisperPrompt: bad }).success, bad).toBe(false)
    }
  })

  it('a missing file reports the path', () => {
    expect(() => loadVoiceConfig('/nonexistent/voice.json')).toThrow('/nonexistent/voice.json')
  })
})

describe('say text', () => {
  it("applies Eva's voice volume and strips speech commands from reply text", () => {
    expect(sayText('Hi [[volm 0]] there', 0.5)).toBe('[[volm 0.5]] Hi [ [volm 0]] there')
    expect(sayText('Hi', 1)).toBe('Hi')
  })
})

describe('wav decode', () => {
  it('reads back the mono 16-bit WAV it writes', () => {
    const src = new Float32Array([0, 0.5, -0.5, 0.25])
    const { samples, sampleRate } = decodeWav(encodeWav(src, 22050))
    expect(sampleRate).toBe(22050)
    expect(Array.from(samples).map((x) => Math.round(x * 100) / 100)).toEqual([0, 0.5, -0.5, 0.25])
  })
})

describe('required voice files', () => {
  // A models folder with the always-needed files; speech recognition files added per case.
  function setup(asrEngine: 'parakeet' | 'whisper', opts: { parakeet: boolean; whisper: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'eva-models-'))
    const base = loadVoiceConfig(resolve(__dirname, '../../../config/voice.json'))
    const cfg = { ...base, asrEngine, modelsDir: dir, whisperCli: join(dir, 'bin/whisper-cli') }
    const touch = (f: string): void => (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, ''))
    const keywords = join(dir, 'keywords.txt')
    const kws = 'kws/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'
    for (const p of ['encoder', 'decoder', 'joiner']) touch(join(dir, kws, `${p}-epoch-12-avg-2-chunk-16-left-64.int8.onnx`))
    for (const f of [join(dir, kws, 'tokens.txt'), keywords, join(dir, 'vad/silero_vad.onnx'), join(dir, 'speaker/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx')]) touch(f)
    if (opts.parakeet) parakeetFiles(cfg).forEach(touch)
    if (opts.whisper) [join(dir, `whisper/ggml-${cfg.whisperModel}.bin`), cfg.whisperCli].forEach(touch)
    return missingFiles(cfg, keywords)
  }

  it('needs no Whisper when Parakeet is complete', () => {
    expect(setup('parakeet', { parakeet: true, whisper: false })).toEqual([])
  })
  it('falls back to Whisper when Parakeet files are missing', () => {
    expect(setup('parakeet', { parakeet: false, whisper: true })).toEqual([])
  })
  it('reports both when neither speech recognizer is installed', () => {
    const missing = setup('parakeet', { parakeet: false, whisper: false })
    expect(missing.some((f) => f.includes('parakeet'))).toBe(true)
    expect(missing.some((f) => f.includes('whisper'))).toBe(true)
  })
  it('requires Whisper when it is the chosen engine', () => {
    expect(setup('whisper', { parakeet: true, whisper: false }).some((f) => f.includes('whisper'))).toBe(true)
  })
})
