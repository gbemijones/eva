// Plays Kokoro speech streamed from main, sentence by sentence, without gaps. In memory only.
import type { SpeechCommand } from '../shared/ipc'

let ctx: AudioContext | null = null
let analyser: AnalyserNode | null = null
const scratch = new Float32Array(512)

/** Loudness of Eva's voice as it plays, 0 to 1, for the orb. */
export function speechLevel(): number {
  if (!analyser || playing.size === 0) return 0
  analyser.getFloatTimeDomainData(scratch)
  let sum = 0
  for (const v of scratch) sum += v * v
  return Math.min(1, Math.sqrt(sum / scratch.length) * 4)
}
let nextStart = 0
const playing = new Map<string, Set<AudioBufferSourceNode>>()
const ended = new Set<string>()

function finish(id: string, done: (id: string) => void): void {
  playing.delete(id)
  ended.delete(id)
  done(id)
}

export function handleSpeech(cmd: SpeechCommand, done: (id: string) => void): void {
  if (cmd.kind === 'chunk') {
    if (!ctx) {
      ctx = new AudioContext()
      analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      analyser.connect(ctx.destination)
    }
    const buffer = ctx.createBuffer(1, cmd.samples.length, cmd.sampleRate)
    buffer.copyToChannel(new Float32Array(cmd.samples), 0)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(analyser!)
    const start = Math.max(ctx.currentTime + 0.03, nextStart)
    source.start(start)
    nextStart = start + buffer.duration
    const set = playing.get(cmd.id) ?? new Set()
    set.add(source)
    playing.set(cmd.id, set)
    source.onended = () => {
      set.delete(source)
      if (set.size === 0 && ended.has(cmd.id)) finish(cmd.id, done)
    }
    return
  }
  if (cmd.kind === 'end') {
    ended.add(cmd.id)
    if ((playing.get(cmd.id)?.size ?? 0) === 0) finish(cmd.id, done)
    return
  }
  // stop: silence immediately
  for (const s of playing.get(cmd.id) ?? []) {
    s.onended = null
    s.stop()
  }
  nextStart = 0
  finish(cmd.id, done)
}
