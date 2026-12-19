// Collects 16 kHz mono samples into 100 ms frames and hands them to the page.
const FRAME = 1600

class EvaMic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(FRAME)
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.filled++] = channel[i]
        if (this.filled === FRAME) {
          this.port.postMessage(this.buffer, [this.buffer.buffer])
          this.buffer = new Float32Array(FRAME)
          this.filled = 0
        }
      }
    }
    return true
  }
}

registerProcessor('eva-mic', EvaMic)
