import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// Minimal browser stand-ins: a manual animation-frame clock.
let queue: Array<(t: number) => void> = []
let now = 0
beforeEach(() => {
  queue = []
  now = 0
  Object.assign(globalThis, {
    window: { matchMedia: () => ({ matches: false }) },
    performance: { now: () => now },
    requestAnimationFrame: (f: (t: number) => void) => (queue.push(f), queue.length),
    cancelAnimationFrame: () => {}
  })
})
afterEach(() => {
  queue = []
})
const frames = (n: number): void => {
  for (let i = 0; i < n; i++) {
    now += 16.7
    const q = queue
    queue = []
    q.forEach((f) => f(now))
  }
}
const scaleOf = (t: string): [number, number] => {
  const m = /scale\(([-\d.]+), ([-\d.]+)\)/.exec(t)!
  return [Number(m[1]), Number(m[2])]
}

describe('liquid touch', () => {
  it('stretches along a drag, squishes on press, wobbles back and stops when settled', async () => {
    const { Jelly } = await import('./jelly')
    const el = { style: { transform: '' } } as unknown as HTMLElement
    const j = new Jelly(el)
    j.press()
    frames(10)
    const [px, py] = scaleOf(el.style.transform)
    expect(px).toBeLessThan(1) // squished
    expect(py).toBeLessThan(1)
    for (let i = 0; i < 6; i++) {
      j.drag(14, 0) // fast drag to the right
      frames(1)
    }
    const [sx, sy] = scaleOf(el.style.transform)
    expect(sx).toBeGreaterThan(1.05) // longer along the motion
    expect(sy).toBeLessThan(0.97) // thinner across it
    j.release()
    frames(4)
    frames(400)
    expect(queue).toHaveLength(0) // the spring stopped: no idle cost
    const [ex, ey] = scaleOf(el.style.transform)
    expect(Math.abs(ex - 1)).toBeLessThan(0.01)
    expect(Math.abs(ey - 1)).toBeLessThan(0.01)
  })
})
