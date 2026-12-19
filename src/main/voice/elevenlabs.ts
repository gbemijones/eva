// Cloud voice (owner decision, 2026-11-24): ElevenLabs speaks Eva's replies; Ava stays as the
// fallback when it fails, is offline, or the monthly cap is reached. Only the reply text is sent
// (never audio from the mic). Plain HTTPS with the built-in fetch; no SDK.
// API (docs checked 2026-11-24): POST /v1/text-to-speech/{voice_id}?output_format=wav_24000,
// header xi-api-key, body { text, model_id }. Voices: GET /v2/voices. Key check: GET /v1/user/subscription.
import type { CloudVoiceConfig, EvaConfig } from '../config'
import { checkBudget, monthTotals, type UsageStore } from '../usage'
import { decodeWav } from './wav'

const API = 'https://api.elevenlabs.io'
const TIMEOUT_MS = 6_000 // slow cloud: Ava takes over

type Fetch = typeof fetch
type Voice = { voice_id: string; name: string }

export type ElevenLabsDeps = { key: string; cfg: CloudVoiceConfig; caps: EvaConfig['caps']; usage: UsageStore; now: () => Date; fetch?: Fetch }

/** Cost of one request: ElevenLabs bills per character of input text. */
export const elevenLabsCost = (chars: number, usdPer1kChars: number): number => (chars * usdPer1kChars) / 1000

async function call(f: Fetch, key: string, path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const res = await f(`${API}${path}`, { ...init, headers: { 'xi-api-key': key, ...(init.headers ?? {}) }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`ElevenLabs ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
  return res
}

/** Checks a key before it is stored. Returns the plan name. */
export async function checkElevenLabsKey(key: string, f: Fetch = fetch): Promise<string> {
  const sub = (await (await call(f, key, '/v1/user/subscription')).json()) as { tier?: string }
  return sub.tier ?? 'unknown plan'
}

export class ElevenLabsVoice {
  private voice: Voice | null = null
  private readonly f: Fetch

  constructor(private readonly d: ElevenLabsDeps) {
    this.f = d.fetch ?? fetch
  }

  /** The configured voice by name, or the first premade female voice when no name is set. */
  async resolveVoice(signal?: AbortSignal): Promise<Voice> {
    if (this.voice) return this.voice
    const q = this.d.cfg.voice ? `search=${encodeURIComponent(this.d.cfg.voice)}` : 'category=premade&gender=female&sort=name'
    const { voices } = (await (await call(this.f, this.d.key, `/v2/voices?page_size=20&${q}`, {}, signal)).json()) as { voices: Voice[] }
    const want = this.d.cfg.voice.toLowerCase()
    const hit = (want ? voices.find((v) => v.name.toLowerCase() === want) ?? voices.find((v) => v.name.toLowerCase().startsWith(want)) : voices[0]) ?? null
    if (!hit) throw new Error(`ElevenLabs has no voice named "${this.d.cfg.voice}"`)
    this.voice = hit
    return hit
  }

  /** Voices in the account's library (premade and the owner's own), by name. For the Settings picker. */
  async listVoices(): Promise<Array<{ id: string; name: string; category: string }>> {
    const { voices } = (await (await call(this.f, this.d.key, '/v2/voices?page_size=100&sort=name&sort_direction=asc')).json()) as { voices: Array<Voice & { category?: string }> }
    return voices.map((v) => ({ id: v.voice_id, name: v.name, category: v.category ?? '' }))
  }

  /** Switches voice for every later reply (the picker also saves the name to voice.json). */
  useVoice(voice: Voice): void {
    this.voice = voice
  }

  /** The voice in use, if it has been looked up. */
  get current(): string | null {
    return this.voice?.name ?? null
  }

  /** Renders one sentence as mono 16-bit PCM. Throws on any failure (the caller falls back to Ava). */
  async render(text: string, signal: AbortSignal, voiceId?: string): Promise<{ samples: Float32Array; sampleRate: number }> {
    const budget = checkBudget(monthTotals(this.d.usage.readAll(), this.d.now()), this.d.caps, 'elevenlabs', false)
    if (!budget.allowed) throw new Error(budget.reason)
    const id = voiceId ?? (await this.resolveVoice(signal)).voice_id
    const res = await call(
      this.f,
      this.d.key,
      `/v1/text-to-speech/${encodeURIComponent(id)}?output_format=wav_24000`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, model_id: this.d.cfg.model }) },
      signal
    )
    const audio = decodeWav(Buffer.from(await res.arrayBuffer()))
    this.d.usage.append({
      ts: this.d.now().toISOString(),
      provider: 'elevenlabs',
      kind: voiceId ? 'voice-sample' : 'voice',
      test: false,
      model: this.d.cfg.model,
      costUsd: elevenLabsCost(text.length, this.d.cfg.usdPer1kChars)
    })
    return audio
  }
}
