// A glass orb drawn by one WebGL fragment shader (owner's reference video, 2026-11-24): stacked
// crescent ribbons that wave inside a glass sphere, rainbow fringes where they refract, a bright
// rim and a soft outer glow. Colours, wave speed and amplitude are uniforms, so each state can
// blend into the next. The canvas is ~112 px: a few tens of thousands of pixels per frame.

export type Rgb = [number, number, number]
export type OrbLook = {
  fill: Rgb // ribbon colour
  rim: Rgb // glass rim and glow
  speed: number // tempo: one loop lasts LOOP_SECONDS / speed
  amp: number // wave height
  glow: number // outer glow strength
}

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`

/** Glass ribbons: stacked crescents waving inside glass (owner's reference video). */
export const FRAG_RIBBONS = `precision mediump float;
uniform vec2 uRes;
uniform float uPhase; // 0..1 around one seamless loop
uniform float uLvl;
uniform float uAmp;
uniform float uGlow;
uniform float uR;
uniform vec3 uFill;
uniform vec3 uRim;

// One ribbon field: x = body mask (anti-aliased), y = position across the ribbon (-1 bottom, +1 top).
// Thick crescents that bow downward, round off and taper before the rim.
vec2 ribbons(vec2 p, float shift) {
  float h = sqrt(max(1.0 - p.y * p.y, 0.0001));
  float xn = clamp(p.x / h, -1.0, 1.0);
  float amp = uAmp + uLvl * 0.22;
  float tau = 6.2831853 * uPhase;
  float wave = sin(xn * 2.3 + tau * 2.0 + p.y * 2.4) * amp + sin(xn * 3.9 - tau) * amp * 0.4;
  float v = (p.y + shift) * 2.2 + wave + uPhase; // one band per loop, so it wraps seamlessly
  float f = fract(v) - 0.5;
  float centre = 0.42 * xn * xn - 0.15;
  float thick = 0.34 * (1.0 - 0.78 * xn * xn);
  thick *= smoothstep(0.98, 0.72, abs(xn));
  float across = (f - centre) / max(thick, 0.001);
  float body = smoothstep(1.0, 0.86, abs(across)) * step(0.004, thick);
  return vec2(body, clamp(across, -1.0, 1.0));
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y) / uR;
  float r = length(p);
  // Gentle tilt over time, like the reference, so the bands roll.
  float a = sin(6.2831853 * uPhase) * 0.3;
  vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;

  if (r > 1.0) {
    float g = exp(-(r - 1.0) * 6.0) * (uGlow + uLvl * 0.75);
    float alpha = clamp(g, 0.0, 1.0) * 0.55;
    gl_FragColor = vec4(uRim * alpha, alpha);
    return;
  }

  // Refraction: magnify toward the centre and split colours a little (prism fringes).
  float z = sqrt(1.0 - r * r);
  vec2 rq = q * (0.78 + 0.22 * z);
  float off = 0.03 * (1.0 - z) + 0.012;
  vec2 rg = ribbons(rq, 0.0);
  float mr = ribbons(rq, off).x;
  float mb = ribbons(rq, -off).x;
  float mg = rg.x;

  // Glass interior: deep, tinted by the rim colour.
  vec3 col = uRim * (0.035 + 0.06 * z) + vec3(0.006, 0.006, 0.018);

  // Ribbon body: rounded like a tube, pale on top, deeper colour underneath.
  float tube = sqrt(max(1.0 - rg.y * rg.y, 0.0));
  float top = smoothstep(-0.2, 0.9, rg.y);
  vec3 under = uFill * 0.62 + uRim * 0.18;
  vec3 over = mix(uFill, vec3(1.0, 0.95, 1.0), 0.55);
  vec3 body = mix(under, over, top) * (0.55 + 0.45 * tube) * (0.7 + 0.3 * z) * 0.72;
  col = mix(col, body, mg);

  // Prism fringes: blue above, warm below, where the shifted copies stick out.
  col += vec3(0.25, 0.4, 1.0) * max(mb - mg, 0.0) * 1.0;
  col += vec3(1.0, 0.4, 0.5) * max(mr - mg, 0.0) * 0.6;

  // Rim: fresnel glow and a thin bright edge; one soft highlight.
  float fres = pow(r, 4.0);
  col += uRim * fres * 0.75;
  col += mix(uRim, vec3(1.0), 0.4) * smoothstep(0.95, 0.99, r) * 0.32;
  col += vec3(exp(-pow(length(p - vec2(-0.36, 0.5)) * 3.0, 2.0)) * 0.14);

  float edge = smoothstep(1.0, 0.985, r);
  gl_FragColor = vec4(col * edge, edge);
}`

const NOISE = `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}
`

/** Plasma: swirling liquid light inside the same glass, looping seamlessly (noise on a circle). */
export const FRAG_PLASMA = `precision mediump float;
uniform vec2 uRes;
uniform float uPhase;
uniform float uLvl;
uniform float uAmp;
uniform float uGlow;
uniform float uR;
uniform vec3 uFill;
uniform vec3 uRim;
${NOISE}
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y) / uR;
  float r = length(p);
  if (r > 1.0) {
    float g = exp(-(r - 1.0) * 6.0) * uGlow;
    float alpha = clamp(g, 0.0, 1.0) * 0.55;
    gl_FragColor = vec4(uRim * alpha, alpha);
    return;
  }
  float z = sqrt(1.0 - r * r);
  vec2 q = p * (0.75 + 0.25 * z) * 1.6;
  float tau = 6.2831853 * uPhase;
  vec2 o = vec2(cos(tau), sin(tau)) * (0.7 + uAmp * 3.0); // a circle through noise space: seamless loop
  float w = fbm(q * 1.3 - o);
  float n = fbm(q + o + vec2(w * 1.6, -w * 1.2));
  vec3 col = uRim * (0.04 + 0.06 * z) + vec3(0.006, 0.006, 0.018);
  float cloud = smoothstep(0.38, 0.78, n);
  col = mix(col, uFill * (0.45 + 0.4 * z), cloud * 0.8);
  float filament = exp(-abs(n - 0.56) * 34.0);
  col += mix(uFill, vec3(1.0), 0.5) * filament * 0.55 * z;
  col += uRim * pow(r, 4.0) * 0.75;
  col += mix(uRim, vec3(1.0), 0.4) * smoothstep(0.95, 0.99, r) * 0.32;
  col += vec3(exp(-pow(length(p - vec2(-0.36, 0.5)) * 3.0, 2.0)) * 0.14);
  float edge = smoothstep(1.0, 0.985, r);
  gl_FragColor = vec4(col * edge, edge);
}`

/**
 * Symbiote (owner, 2026-11-25): a drop of glossy black liquid. The edge wobbles and pushes out
 * short tendrils, ripples run over the surface, and studio highlights slide across it. The state
 * shows as an oily coloured sheen at the edge and a faint glow.
 */
export const FRAG_SYMBIOTE = `precision mediump float;
uniform vec2 uRes;
uniform float uPhase;
uniform float uLvl;
uniform float uAmp;
uniform float uGlow;
uniform float uR;
uniform vec3 uFill;
uniform vec3 uRim;
${NOISE}
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y) / uR;
  float tau = 6.2831853 * uPhase;
  vec2 o = vec2(cos(tau), sin(tau)) * 0.7; // a circle through noise space: seamless loop
  float r = length(p);
  vec2 ac = p / max(r, 0.0001);
  // Liquid edge: a slow wobble plus a few thin tendrils reaching out and pulling back.
  float wob = (fbm(ac * 1.4 + o) - 0.5) * (0.14 + uAmp * 0.9);
  float tendril = pow(max(fbm(ac * 3.2 - o * 1.3) - 0.52, 0.0) * 2.4, 3.0) * 0.4;
  float R = 0.9 + wob + tendril;
  float d = r / R;
  if (d > 1.0) {
    float g = exp(-(d - 1.0) * 7.0) * uGlow * 0.8;
    float alpha = clamp(g, 0.0, 1.0) * 0.5;
    gl_FragColor = vec4(uRim * alpha, alpha);
    return;
  }
  float z = sqrt(1.0 - d * d);
  // Ripples: the gradient of a moving noise field tilts the dome's normal.
  vec2 q = p * 1.7 + o * 0.6;
  float h = fbm(q);
  float e = 0.05;
  vec2 grad = vec2(fbm(q + vec2(e, 0.0)) - h, fbm(q + vec2(0.0, e)) - h) / e;
  vec3 n = normalize(vec3(p / R + grad * 0.22, z + 0.15));
  vec3 L = normalize(vec3(-0.45, 0.6, 0.65));
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 60.0);
  vec3 rf = reflect(vec3(0.0, 0.0, -1.0), n);
  float softbox = smoothstep(0.5, 0.6, rf.y) * smoothstep(0.98, 0.75, rf.y) * 0.3;
  float fres = pow(1.0 - n.z, 2.5);
  vec3 col = vec3(0.01, 0.01, 0.014);
  col += vec3(softbox) + vec3(spec) * 1.1;
  col += uRim * fres * (0.45 + uGlow);
  col += mix(uFill, vec3(1.0), 0.6) * pow(max(rf.x * -rf.y, 0.0), 6.0) * 0.12; // faint cool bounce
  float edge = smoothstep(1.0, 0.96, d);
  gl_FragColor = vec4(col * edge, edge);
}`

/**
 * Draws loops of the orb with WebGL, once per state. Orb.tsx bakes one loop into a strip of
 * frames and plays it frame by frame in a 2D canvas, because drawing WebGL live in Eva's
 * transparent window cost about 22% CPU on this Mac (measured 2026-11-24).
 */
export class OrbRenderer {
  private gl: WebGLRenderingContext
  private loc: Record<string, WebGLUniformLocation | null> = {}

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly sphere: number, // sphere radius as a fraction of the canvas half-height
    frag: string
  ) {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true })
    if (!gl) throw new Error('WebGL unavailable')
    this.gl = gl
    const prog = gl.createProgram()!
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, frag]
    ] as const) {
      const sh = gl.createShader(type)!
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error')
      gl.attachShader(prog, sh)
    }
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error')
    gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const att = gl.getAttribLocation(prog, 'a')
    gl.enableVertexAttribArray(att)
    gl.vertexAttribPointer(att, 2, gl.FLOAT, false, 0, 0)
    for (const u of ['uRes', 'uPhase', 'uLvl', 'uAmp', 'uGlow', 'uR', 'uFill', 'uRim']) this.loc[u] = gl.getUniformLocation(prog, u)
  }

  /** Draws one frame at a point in the loop (phase 0..1). */
  draw(look: OrbLook, phase: number): void {
    const gl = this.gl
    const w = this.canvas.width
    const h = this.canvas.height
    gl.viewport(0, 0, w, h)
    gl.uniform2f(this.loc.uRes!, w, h)
    gl.uniform1f(this.loc.uPhase!, phase)
    gl.uniform1f(this.loc.uLvl!, 0)
    gl.uniform1f(this.loc.uAmp!, look.amp)
    gl.uniform1f(this.loc.uGlow!, look.glow)
    gl.uniform1f(this.loc.uR!, this.sphere)
    gl.uniform3fv(this.loc.uFill!, look.fill)
    gl.uniform3fv(this.loc.uRim!, look.rim)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** One loop as a horizontal strip of `frames` frames, each the size of this canvas. */
  bake(look: OrbLook, frames: number): HTMLCanvasElement {
    const size = this.canvas.width
    const strip = document.createElement('canvas')
    strip.width = size * frames
    strip.height = size
    const ctx = strip.getContext('2d')!
    for (let i = 0; i < frames; i++) {
      this.draw(look, i / frames)
      ctx.drawImage(this.canvas, i * size, 0)
    }
    return strip
  }
}

const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255]

/** Per-state looks: lavender and blue at rest, like the reference; each state its own colour. */
export const LOOKS: Record<string, OrbLook> = {
  waiting: { fill: rgb('#d9c6ff'), rim: rgb('#4f62ff'), speed: 0.94, amp: 0.09, glow: 0.33 },
  listening: { fill: rgb('#c4ffe6'), rim: rgb('#19c6ff'), speed: 2.04, amp: 0.13, glow: 0.42 },
  transcribing: { fill: rgb('#d2e8ff'), rim: rgb('#3d7bff'), speed: 3.74, amp: 0.1, glow: 0.39 },
  thinking: { fill: rgb('#ffe0b8'), rim: rgb('#ff8a2a'), speed: 2.89, amp: 0.12, glow: 0.39 },
  speaking: { fill: rgb('#ffd0dc'), rim: rgb('#ff4f7a'), speed: 1.70, amp: 0.12, glow: 0.42 },
  executing: { fill: rgb('#ffe6b0'), rim: rgb('#ff9f1a'), speed: 3.06, amp: 0.1, glow: 0.39 },
  awaiting_approval: { fill: rgb('#fff1bf'), rim: rgb('#f2b200'), speed: 1.36, amp: 0.1, glow: 0.45 },
  error: { fill: rgb('#ffc4c4'), rim: rgb('#ff2a3c'), speed: 0.85, amp: 0.06, glow: 0.36 },
  muted: { fill: rgb('#9da2ad'), rim: rgb('#454b57'), speed: 0.00, amp: 0.05, glow: 0.12 }
}
