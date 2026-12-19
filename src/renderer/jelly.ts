// Liquid response to touch (owner, 2026-11-24): the orb bulges toward the pointer, squishes when
// pressed, stretches along the direction it is dragged and wobbles back like jelly when let go.
// A damped spring drives one CSS transform on a wrapper. It runs only while touched or settling,
// so it costs nothing at idle; reduced motion turns it off.

type Vec = { x: number; y: number }

const STIFF = 0.16 // spring pull per frame (60 fps units)
const DAMP = 0.78 // velocity kept per frame: lower settles faster, higher wobbles longer
const MAX_STRETCH = 0.32

export class Jelly {
  private s: Vec = { x: 0, y: 0 } // stretch vector: direction and amount of elongation
  private v: Vec = { x: 0, y: 0 }
  private target: Vec = { x: 0, y: 0 }
  private offset: Vec = { x: 0, y: 0 } // bulge toward the pointer, px
  private offsetTarget: Vec = { x: 0, y: 0 }
  private squash = 0
  private squashV = 0
  private squashTarget = 0
  private raf = 0
  private last = 0
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  constructor(private readonly el: HTMLElement) {}

  /** Pointer inside the orb, relative to its centre (px): lean toward it a little. */
  hover(dx: number, dy: number): void {
    this.offsetTarget = { x: dx * 0.08, y: dy * 0.08 }
    const d = Math.hypot(dx, dy) || 1
    const m = Math.min(0.06, d / 600)
    this.target = { x: (dx / d) * m, y: (dy / d) * m }
    this.kick()
  }

  leave(): void {
    this.offsetTarget = { x: 0, y: 0 }
    this.target = { x: 0, y: 0 }
    this.kick()
  }

  press(): void {
    this.squashTarget = 1
    this.kick()
  }

  /** Let go: spring back with a wobble. */
  release(): void {
    this.squashTarget = 0
    this.target = { x: 0, y: 0 }
    this.v = { x: this.v.x - this.s.x * 0.35, y: this.v.y - this.s.y * 0.35 } // overshoot
    this.squashV -= 0.12
    this.kick()
  }

  /** Dragged by (dx, dy) screen px since the last move: stretch along the motion. */
  drag(dx: number, dy: number): void {
    const speed = Math.hypot(dx, dy)
    if (speed === 0) return
    const m = Math.min(MAX_STRETCH, speed * 0.018)
    this.target = { x: (dx / speed) * m, y: (dy / speed) * m }
    this.kick()
  }

  stop(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private kick(): void {
    if (this.still || this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.step)
  }

  private readonly step = (now: number): void => {
    const f = Math.min(3, (now - this.last) / 16.7) // frames elapsed at 60 fps
    this.last = now
    for (const k of ['x', 'y'] as const) {
      this.v[k] = (this.v[k] + (this.target[k] - this.s[k]) * STIFF * f) * Math.pow(DAMP, f)
      this.s[k] += this.v[k] * f
      this.offset[k] += (this.offsetTarget[k] - this.offset[k]) * Math.min(1, 0.2 * f)
    }
    this.squashV = (this.squashV + (this.squashTarget - this.squash) * STIFF * f) * Math.pow(DAMP, f)
    this.squash += this.squashV * f
    // Drag targets fade, so a held orb relaxes when the pointer stops moving.
    this.target = { x: this.target.x * Math.pow(0.9, f), y: this.target.y * Math.pow(0.9, f) }
    this.apply()
    const moving =
      Math.abs(this.v.x) + Math.abs(this.v.y) + Math.abs(this.squashV) > 0.0004 ||
      Math.hypot(this.s.x - this.target.x, this.s.y - this.target.y) > 0.002 ||
      Math.abs(this.squash - this.squashTarget) > 0.002 ||
      Math.hypot(this.offset.x - this.offsetTarget.x, this.offset.y - this.offsetTarget.y) > 0.05
    this.raf = moving ? requestAnimationFrame(this.step) : 0
  }

  private apply(): void {
    const m = Math.hypot(this.s.x, this.s.y)
    const a = (Math.atan2(this.s.y, this.s.x) * 180) / Math.PI
    const squash = 1 - this.squash * 0.1
    // Stretch along the motion, thin across it (volume roughly kept), then the press squash.
    this.el.style.transform =
      `translate(${this.offset.x.toFixed(2)}px, ${this.offset.y.toFixed(2)}px) ` +
      `rotate(${a.toFixed(2)}deg) scale(${(1 + m) * squash}, ${(1 - m * 0.55) * (squash + this.squash * 0.04)}) rotate(${(-a).toFixed(2)}deg)`
  }
}
