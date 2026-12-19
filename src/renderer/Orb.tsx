// Eva's orb, in the style the owner picks (Settings): "nebula" (CSS colour fields), "ribbons"
// (glass ribbons after the owner's reference), "plasma" (liquid light) or "symbiote" (glossy black liquid). The shader styles
// draw one seamless loop per state once with WebGL (orbShader.ts) and play it back frame by frame
// in a small 2D canvas, because live WebGL in this transparent window cost about 22% CPU here. The halo follows the voice level through a CSS variable. Muted and waiting hold
// one still frame; reduced motion stops all loops.
import { useEffect, useRef, useState } from 'react'
import type { OrbState } from '../shared/ipc'
import { micLevel } from './mic'
import { speechLevel } from './player'
import { FRAG_PLASMA, FRAG_RIBBONS, FRAG_SYMBIOTE, LOOKS, OrbRenderer } from './orbShader'
import { Jelly } from './jelly'

export type OrbStyle = 'nebula' | 'ribbons' | 'plasma' | 'symbiote'
export const ORB_STYLES: Array<{ id: OrbStyle; name: string }> = [
  { id: 'symbiote', name: 'Symbiote' },
  { id: 'ribbons', name: 'Glass ribbons' },
  { id: 'plasma', name: 'Plasma' },
  { id: 'nebula', name: 'Nebula' }
]

type Props = {
  state: OrbState
  orbStyle: OrbStyle
  acting?: boolean
  micOpen?: boolean
  label: string
  onClick?(): void
  /** Settings previews: no dragging, no voice level. */
  preview?: boolean
}

const SPHERE = 32 / 56 // sphere radius (32 px) over the view half-height (56 px)
const FRAMES = 36
const PIXELS = 168 // frame size in device pixels (1.5x: sharp enough for a soft glowing orb)
const LOOP_SECONDS = 2.6 // one loop at speed 1; LOOKS[state].speed shortens or stretches it
const DRAG_THRESHOLD = 4 // pixels before a press becomes a drag instead of a click

// Baked loops, newest last; a few states kept so switching back is instant.
const cache = new Map<string, HTMLCanvasElement>()
type ShaderStyle = Exclude<OrbStyle, 'nebula'>
const FRAGS: Record<ShaderStyle, string> = { ribbons: FRAG_RIBBONS, plasma: FRAG_PLASMA, symbiote: FRAG_SYMBIOTE }
const bakers: Partial<Record<ShaderStyle, OrbRenderer | null>> = {}

function strip(style: ShaderStyle, state: OrbState): HTMLCanvasElement | null {
  const key = `${style}:${state}`
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  if (bakers[style] === undefined) {
    try {
      const c = document.createElement('canvas')
      c.width = PIXELS
      c.height = PIXELS
      bakers[style] = new OrbRenderer(c, SPHERE, FRAGS[style])
    } catch {
      bakers[style] = null // no WebGL: the nebula orb is used instead
    }
  }
  const baker = bakers[style]
  if (!baker) return null
  const made = baker.bake(LOOKS[state] ?? LOOKS.waiting!, FRAMES)
  cache.set(key, made)
  while (cache.size > 6) cache.delete(cache.keys().next().value!)
  return made
}

export function Orb({ state, orbStyle, acting = false, micOpen = false, label, onClick, preview = false }: Props): React.JSX.Element {
  const shell = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const jellyEl = useRef<HTMLDivElement>(null)
  const jelly = useRef<Jelly | null>(null)
  const [baked, setBaked] = useState(false)
  useEffect(() => {
    if (preview || !jellyEl.current) return
    const j = new Jelly(jellyEl.current)
    jelly.current = j
    return () => j.stop()
  }, [preview])

  // Drag to move Eva anywhere; a press without movement is a click (open or close the panel).
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>): void => {
    if (preview || e.button !== 0) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId) // keeps the drag when the pointer outruns the window
    } catch {
      // capture is a nicety; the drag still works
    }
    drag.current = { x: e.screenX, y: e.screenY, moved: false }
    jelly.current?.press()
  }
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>): void => {
    const d = drag.current
    if (!d) {
      const r = e.currentTarget.getBoundingClientRect()
      jelly.current?.hover(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2))
      return
    }
    const dx = e.screenX - d.x
    const dy = e.screenY - d.y
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    d.moved = true
    d.x = e.screenX
    d.y = e.screenY
    window.eva.moveWindow(dx, dy)
    jelly.current?.drag(dx, dy)
  }
  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>): void => {
    const d = drag.current
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    jelly.current?.release()
    if (d?.moved) {
      suppressClick.current = true // the click that follows a drag is not a click
      window.eva.moveEnd()
    }
  }
  const handleClick = (): void => {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    onClick?.()
  }

  // Shader styles: play the baked loop for this state by copying one frame at a time into a small
  // canvas (~13 fps). Measured: sliding a full frame strip with CSS cost about 6% CPU here.
  useEffect(() => {
    const el = host.current
    if (!el) return
    el.replaceChildren()
    if (orbStyle === 'nebula') return setBaked(false)
    const s = strip(orbStyle, state)
    if (!s) return setBaked(false)
    const view = document.createElement('canvas')
    view.width = PIXELS
    view.height = PIXELS
    view.className = 'orb-frame'
    el.appendChild(view)
    setBaked(true)
    const ctx = view.getContext('2d')!
    const show = (i: number): void => {
      ctx.clearRect(0, 0, PIXELS, PIXELS)
      ctx.drawImage(s, i * PIXELS, 0, PIXELS, PIXELS, 0, 0, PIXELS, PIXELS)
    }
    show(0)
    // Still while muted or waiting for "Eva" (owner, 2026-11-25): redrawing the floating window costs
    // about 8% CPU here. Settings previews keep moving so the styles can be compared.
    const still = state === 'muted' || (state === 'waiting' && !preview)
    if (still || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const frameMs = (LOOP_SECONDS / Math.max(0.2, LOOKS[state]?.speed ?? 1) / FRAMES) * 1000
    let raf = 0
    let start = 0
    let shown = -1
    const tick = (t: number): void => {
      raf = requestAnimationFrame(tick)
      if (document.hidden) return
      start ||= t
      const i = Math.floor((t - start) / frameMs) % FRAMES
      if (i !== shown) {
        shown = i
        show(i)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [orbStyle, state, preview])

  // Voice level for the halo: 30 Hz into a CSS variable, only while listening or speaking.
  useEffect(() => {
    const el = shell.current
    if (!el || preview) return
    if ((state !== 'listening' && state !== 'speaking') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.style.setProperty('--lvl', '0')
      return
    }
    let raf = 0
    let last = 0
    let smooth = 0
    const tick = (t: number): void => {
      raf = requestAnimationFrame(tick)
      if (t - last < 33) return
      last = t
      const target = state === 'speaking' ? speechLevel() : micLevel()
      smooth += (target - smooth) * (target > smooth ? 0.5 : 0.12) // quick attack, slow release
      el.style.setProperty('--lvl', smooth.toFixed(3))
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      el.style.setProperty('--lvl', '0')
    }
  }, [state, preview])

  const shader = baked && orbStyle !== 'nebula'
  return (
    <div ref={shell} className={`orb-shell s-${state}${acting ? ' is-acting' : ''}${shader ? ' gl' : ''}${preview ? ' preview' : ''}`}>
      <div ref={jellyEl} className="orb-jelly">
        <div ref={host} className="orb-view" aria-hidden="true" />
        <span className="orb-halo" aria-hidden="true" />
        <span className="orb-ring" aria-hidden="true" />
        <button
          className="orb"
          onClick={handleClick}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => !drag.current && jelly.current?.leave()}
          tabIndex={preview ? -1 : 0}
          title={preview ? label : `${label}. Drag to move.`}
          aria-label={preview ? label : `Eva, ${label}${micOpen ? ', microphone on' : ''}. Open or close the panel`}
        >
          <span className="orb-field f1" aria-hidden="true" />
          <span className="orb-field f2" aria-hidden="true" />
          <span className="orb-field f3" aria-hidden="true" />
          <span className="orb-core" aria-hidden="true" />
          <span className="orb-gloss" aria-hidden="true" />
        </button>
      </div>
      {micOpen && <span className="orb-mic" title="Microphone on" aria-hidden="true" />}
    </div>
  )
}
