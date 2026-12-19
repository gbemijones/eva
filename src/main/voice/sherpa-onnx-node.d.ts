// Minimal types for the parts of sherpa-onnx-node 2.0.3 Eva uses (the package ships JSDoc only).
declare module 'sherpa-onnx-node' {
  type Wave = { sampleRate: number; samples: Float32Array }
  class OnlineStream {
    acceptWaveform(wave: Wave): void
    inputFinished(): void
  }
  class KeywordSpotter {
    constructor(config: object)
    createStream(): OnlineStream
    isReady(stream: OnlineStream): boolean
    decode(stream: OnlineStream): void
    reset(stream: OnlineStream): void
    getResult(stream: OnlineStream): { keyword: string }
  }
  class Vad {
    constructor(config: object, bufferSizeInSeconds: number)
    acceptWaveform(samples: Float32Array): void
    isEmpty(): boolean
    isDetected(): boolean
    pop(): void
    front(enableExternalBuffer?: boolean): { start: number; samples: Float32Array }
    reset(): void
  }
  class OfflineStream {
    acceptWaveform(wave: Wave): void
  }
  class OfflineRecognizer {
    constructor(config: object)
    createStream(hotwords?: string): OfflineStream
    decodeAsync(stream: OfflineStream): Promise<{ text: string }>
  }
  class GenerationConfig {
    constructor(opts: { sid?: number; speed?: number; silenceScale?: number })
  }
  class OfflineTts {
    constructor(config: object)
    readonly sampleRate: number
    generateAsync(req: {
      text: string
      generationConfig: GenerationConfig
      enableExternalBuffer?: boolean
      onProgress?: (info: { samples: Float32Array; progress: number }) => number | boolean | void
    }): Promise<{ samples: Float32Array; sampleRate: number }>
  }
  class SpeakerEmbeddingExtractor {
    constructor(config: object)
    readonly dim: number
    createStream(): OnlineStream
    isReady(stream: OnlineStream): boolean
    compute(stream: OnlineStream, enableExternalBuffer?: boolean): Float32Array
  }
}
