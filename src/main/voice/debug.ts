// Wake-word diagnostic. Only runs when EVA_VOICE_DEBUG=1. Feeds the live mic frames to a
// bank of keyword spotters (spelling variants x thresholds) and logs which ones fire,
// plus the mic level every 5 s. Logs names and numbers only: never audio, never text.
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VoiceConfig } from '../config'
import { createWakeDetector } from './engines'
import type { WakeDetector } from './loop'

const VARIANTS: Record<string, string> = {
  'hey-eva': '▁HE Y ▁E V A',
  'hey-iva': '▁HE Y ▁I V A',
  'hay-eva': '▁HA Y ▁E V A',
  'eva-only': '▁E V A',
  'hey-only': '▁HE Y'
}
const BANK: Array<[string, number, number]> = [
  ['hey-eva', 0.15, 1.5],
  ['hey-eva', 0.1, 2],
  ['hey-eva', 0.05, 3],
  ['eva-only', 0.1, 2],
  ['eva-only', 0.05, 3],
  ['hey-only', 0.05, 3]
]

export function createWakeDebugger(cfg: VoiceConfig): (frame: Float32Array) => void {
  const detectors: Array<[string, WakeDetector]> = BANK.map(([variant, threshold, score]) => {
    const file = join(tmpdir(), `eva-kws-${variant}.txt`)
    writeFileSync(file, `${VARIANTS[variant]} @${variant}\n`)
    const name = `${variant}@${threshold}`
    return [name, createWakeDetector({ ...cfg, keywordsThreshold: threshold, keywordsScore: score }, file)]
  })
  let frames = 0
  let peak = 0
  let last = Date.now()
  let audioMs = 0 // time position in the audio stream, independent of main-thread lag
  console.error(`[voice-debug] bank: ${detectors.map(([n]) => n).join(', ')}`)
  return (frame) => {
    frames++
    audioMs += (frame.length / 16000) * 1000
    for (const s of frame) peak = Math.max(peak, Math.abs(s))
    for (const [name, d] of detectors) {
      if (d.accept(frame)) console.error(`[voice-debug] t=${(audioMs / 1000).toFixed(1)}s HIT ${name}`)
    }
    if (Date.now() - last >= 5000) {
      const db = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : '-inf'
      console.error(`[voice-debug] ${frames} frames/5s, peak ${db} dBFS`)
      frames = 0
      peak = 0
      last = Date.now()
    }
  }
}
