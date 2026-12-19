import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UsageStore } from '../usage'
import { ElevenLabsVoice, checkElevenLabsKey, elevenLabsCost } from './elevenlabs'
import { encodeWav } from './wav'

const caps = { anthropicWarnUsd: 10, anthropicCapUsd: 15, totalCapUsd: 30 }
const voices = { voices: [{ voice_id: 'v-ava', name: 'Ava' }, { voice_id: 'v-bella', name: 'Bella - warm' }] }
const wav = encodeWav(new Float32Array([0, 0.5, -0.5]), 24000)

function setup(cfgVoice = 'bella', spentUsd = 0) {
  const usage = new UsageStore(join(mkdtempSync(join(tmpdir(), 'eva-11-')), 'usage.jsonl'))
  if (spentUsd) usage.append({ ts: new Date().toISOString(), provider: 'anthropic', kind: 'chat', test: false, costUsd: spentUsd })
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    if (url.includes('/v2/voices')) return new Response(JSON.stringify(voices))
    if (url.includes('/v1/text-to-speech/')) return new Response(new Uint8Array(wav))
    return new Response('nope', { status: 404 })
  }) as typeof globalThis.fetch
  const v = new ElevenLabsVoice({ key: 'k1', cfg: { voice: cfgVoice, model: 'eleven_v4_turbo', usdPer1kChars: 0.04 }, caps, usage, now: () => new Date(), fetch })
  return { v, calls, usage }
}

describe('ElevenLabs voice', () => {
  it('picks the named voice, renders WAV and logs cost without the text', async () => {
    const { v, calls, usage } = setup()
    const audio = await v.render('Hello there!', new AbortController().signal)
    expect(audio.sampleRate).toBe(24000)
    expect(audio.samples).toHaveLength(3)
    const tts = calls.find((c) => c.url.includes('/v1/text-to-speech/'))!
    expect(tts.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/v-bella?output_format=wav_24000')
    expect((tts.init.headers as Record<string, string>)['xi-api-key']).toBe('k1')
    expect(JSON.parse(tts.init.body as string)).toEqual({ text: 'Hello there!', model_id: 'eleven_v4_turbo' })
    const rec = usage.readAll().at(-1)!
    expect(rec).toMatchObject({ provider: 'elevenlabs', kind: 'voice', costUsd: elevenLabsCost(12, 0.04) })
    expect(JSON.stringify(rec)).not.toContain('Hello')
    await v.render('Again.', new AbortController().signal)
    expect(calls.filter((c) => c.url.includes('/v2/voices'))).toHaveLength(1) // voice looked up once
  })

  it('lists voices, samples one by id (logged as a sample) and switches voice', async () => {
    const { v, calls, usage } = setup()
    expect(await v.listVoices()).toEqual([
      { id: 'v-ava', name: 'Ava', category: '' },
      { id: 'v-bella', name: 'Bella - warm', category: '' }
    ])
    await v.render('Sample.', new AbortController().signal, 'v-ava')
    expect(calls.at(-1)!.url).toContain('/v1/text-to-speech/v-ava?')
    expect(usage.readAll().at(-1)).toMatchObject({ kind: 'voice-sample' })
    v.useVoice({ voice_id: 'v-ava', name: 'Ava' })
    expect(v.current).toBe('Ava')
    await v.render('Reply.', new AbortController().signal)
    expect(calls.at(-1)!.url).toContain('/v1/text-to-speech/v-ava?')
  })

  it('fails (so Ava takes over) for an unknown voice, an HTTP error or the monthly cap', async () => {
    await expect(setup('nobody').v.render('Hi', new AbortController().signal)).rejects.toThrow('no voice named')
    await expect(setup('bella', 30).v.render('Hi', new AbortController().signal)).rejects.toThrow('cap')
    const bad = (async () => new Response('{"detail":"invalid key"}', { status: 401 })) as typeof fetch
    await expect(checkElevenLabsKey('bad', bad)).rejects.toThrow('ElevenLabs 401')
  })
})
