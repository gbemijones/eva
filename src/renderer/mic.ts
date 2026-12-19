// Microphone capture. Opened and closed only when main says so (status.micOpen).
// Closing stops every track, so the macOS mic indicator turns off: muted means closed.
import { AUDIO_SAMPLE_RATE } from '../shared/ipc'

let streams: MediaStream[] = []
let level = 0

/** Loudness of the owner's voice, 0 to 1, for the orb's halo (renderer only, never sent anywhere). */
export const micLevel = (): number => level
let context: AudioContext | null = null

/** One mic stream into a worklet that posts 16 kHz frames. */
async function tap(ctx: AudioContext, stream: MediaStream, onFrame: (frame: Float32Array) => void): Promise<void> {
  const source = ctx.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(ctx, 'eva-mic')
  node.port.onmessage = (event: MessageEvent<Float32Array>) => onFrame(event.data)
  const silent = ctx.createGain()
  silent.gain.value = 0 // keeps the graph running without playing the mic back
  source.connect(node).connect(silent).connect(ctx.destination)
}

/**
 * Two streams from the same mic (owner, 2026-11-24): a clean one (no echo cancellation) for the
 * wake word, speech recognition and the voice check, as before barge-in existed; and an
 * echo-cancelled one used only to hear "Eva" while she speaks. If the second cannot open, the
 * clean stream alone still works; only barge-in is lost.
 */
export async function openMic(onFrame: (frame: Float32Array) => void, onEcho?: (frame: Float32Array) => void, onLost?: () => void): Promise<void> {
  if (streams.length) return
  // Auto-gain off (owner trial, 2026-11-23): with it on, shouted "Eva" clipped at 0 dBFS and
  // no detector fired, even with macOS input at 29%. Off: peak -2.2 dBFS, about 6 of 6 heard
  // (normal and shouted). Earlier 10-try test with it on: eva-only 7-9/10, raw mic 5-6/10.
  //
  // Order matters (Chromium 156, media_stream_constraints_util_audio.cc): once a device is open
  // with echo cancellation off, every later stream of it is pinned to off. Opened with Chromium's
  // own echo canceller on, a later echo-off stream gets its own processed source. So the
  // echo-cancelled stream opens first, then the clean one with `exact: false`, which fails
  // loudly instead of silently inheriting echo cancellation.
  let echo: MediaStream | null = null
  if (onEcho) {
    echo = await navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false }, video: false })
      .catch(() => null)
  }
  const cleanOnly = (): Promise<MediaStream> =>
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: false },
      video: false
    })
  const dropEcho = (): void => {
    echo?.getTracks().forEach((t) => t.stop())
    echo = null
  }
  let clean: MediaStream
  try {
    clean = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: { exact: false }, noiseSuppression: true, autoGainControl: false },
      video: false
    })
  } catch {
    dropEcho() // hearing comes first: lose barge-in, keep the clean stream
    clean = await cleanOnly()
  }
  if (clean.getAudioTracks()[0]?.getSettings().echoCancellation) {
    // Never hear the owner through echo cancellation (owner, 2026-11-24).
    dropEcho()
    clean.getTracks().forEach((t) => t.stop())
    clean = await cleanOnly()
  }
  streams = echo ? [clean, echo] : [clean]
  // Self-healing: if macOS ends the clean track (device change, audio service restart), say so.
  clean.getAudioTracks()[0]?.addEventListener('ended', () => onLost?.())
  context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE }) // Chromium resamples the mic to 16 kHz
  await context.audioWorklet.addModule(new URL('mic-worklet.js', document.baseURI).href)
  await tap(context, clean, (frame) => {
    let sum = 0
    for (let i = 0; i < frame.length; i += 4) sum += frame[i]! * frame[i]!
    level = Math.min(1, Math.sqrt(sum / (frame.length / 4)) * 6)
    onFrame(frame)
  })
  if (echo && onEcho) await tap(context, echo, onEcho) // Chromium's echo canceller subtracts Eva's in-app speech
}

export async function closeMic(): Promise<void> {
  streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
  streams = []
  level = 0
  const ctx = context
  context = null
  await ctx?.close()
}
