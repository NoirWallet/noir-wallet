/**
 * The quantum tracker's backdrop in motion: the surface of pq-waves.ts, drawn on the graphics
 * card (WebGL2) with time added, so that it can move at the speed of the screen. At zero seconds
 * it is the still picture; from there the folds drift, the dots run along them and the stars
 * float. Nothing is kept between two frames: the shaders work every point out from its number.
 */
import { DOT_ROWS, STARS, STRANDS, type WavesShape } from './pq-waves'

export interface WavesMotion {
  resize(shape: WavesShape): void
  draw(seconds: number): void
  stop(): void
}

/** Between two points of a strand, in CSS pixels */
const STEP = 4
const SHEETS = 3

const SHARED = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uSize;     // the canvas, in CSS pixels
uniform float uScale;   // device pixels to a CSS pixel
uniform int uKind;      // 0 the first screen, 1 stacked, 2 a card
uniform bool uFlat;
uniform float uSpan;
uniform float uRise;
uniform float uFloor;
uniform float uGap;
uniform int uColumns;
uniform float uStart;
uniform float uTime;    // seconds
const float PI = 3.14159265;
`

/** The surface() of pq-waves.ts with time added: at uTime 0 the two are the same */
export const SURFACE = `
float bell(float x, float middle, float spread) {
  float d = (x - middle) / spread;
  return exp(-d * d);
}
float surface(float x, float t, float k) {
  float u = x / uSpan;
  float y;
  if (uKind == 2) {
    // The large folds sway around where the design has them: running on, they pile up into hills
    y = 0.26
      + 0.34 * cos(2.0 * PI * u + 1.8 * t + k * 0.55 - 0.75 * sin(0.34 * uTime))
      + 0.27 * cos(12.0 * u + 0.9 * k - 1.1 * t - 1.1 * (sin(0.25 * uTime + 0.8 * k) - sin(0.8 * k)))
      + 0.08 * cos(22.0 * u + 1.4 * t - 0.8 * uTime)
      - 0.3 * t;
  } else if (k < 0.5) {
    y = 0.19
      + 0.78 * bell(u, 0.07 + 0.12 * t + 0.045 * sin(0.33 * uTime), 0.13 + 0.04 * t)
      - 0.31 * bell(u, 0.36 - 0.04 * t + 0.04 * sin(0.26 * uTime), 0.17)
      + 1.17 * bell(u, 0.73 - 0.13 * t + 0.05 * sin(0.29 * uTime), 0.13 + 0.06 * t)
      + 0.12 * sin(16.0 * u + 3.0 * t - 0.7 * uTime)
      + 0.23 * t;
  } else if (k < 1.5) {
    y = 0.27
      + 0.41 * cos(2.8 * PI * u + 1.7 * t - 0.45 - 0.36 * uTime)
      + 0.16 * sin(17.0 * u - 2.0 * t - 0.62 * uTime)
      - 0.29 * t
      + 0.27 * bell(u, 0.48 + 0.05 * sin(0.24 * uTime), 0.12);
  } else {
    y = 0.34
      + 0.62 * sin(8.0 * u - 1.53 * t + 3.84 - 0.3 * uTime)
      + 0.25 * cos(14.0 * u + 1.2 * t - 0.52 * uTime)
      + 0.25 * t;
  }
  if (uKind == 0) {
    float turn = min(1.0, max(0.0, (u - 0.86) / 0.34));
    float slope = 0.16
      + 1.62 * bell(u, 1.47 + 0.06 * t, 0.22)
      + 0.29 * sin(9.0 * u - t * 2.0 - 0.4 * uTime)
      + k * 0.38;
    y = y * (1.0 - turn) + slope * turn;
    if (uFlat) y = 0.57 * y + 0.04 + 0.36 * t;
  }
  if (uKind == 1) y *= 0.63;
  return uFloor - uRise * (y - 0.65 * t) + k * 5.0;
}
`

const POINTS = `${SHARED}${SURFACE}
vec4 place(vec2 at) {
  return vec4(at.x / uSize.x * 2.0 - 1.0, 1.0 - at.y / uSize.y * 2.0, 0.0, 1.0);
}
/** Green from left to right */
vec3 tint(float x) {
  float u = x / uSize.x;
  vec3 c = mix(vec3(0.216, 0.835, 0.569), vec3(0.094, 0.722, 0.553), clamp(u / 0.18, 0.0, 1.0));
  c = mix(c, vec3(0.2, 0.875, 0.741), clamp((u - 0.18) / 0.2, 0.0, 1.0));
  c = mix(c, vec3(0.188, 0.796, 0.616), clamp((u - 0.38) / 0.12, 0.0, 1.0));
  return mix(c, vec3(0.125, 0.486, 0.4), clamp((u - 0.5) / 0.5, 0.0, 1.0));
}
/** Fainter under the buttons */
float fade(float x) {
  return uKind == 0 ? 0.89 - 0.53 * bell(x / uSpan, 0.39, 0.14) : 1.0;
}
/** The next random number, 0 to 1, from a point's own seed */
float random(inout uint seed) {
  seed = seed * 747796405u + 2891336453u;
  uint word = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return float((word >> 22u) ^ word) / 4294967295.0;
}
`

const STRAND_VS = `${POINTS}
out vec4 vInk;          // colour times strength, and the strength
out vec2 vAcross;       // from the middle of the strand, and half its width, in device pixels
void main() {
  int strand = gl_InstanceID % ${STRANDS};
  float k = float(gl_InstanceID / ${STRANDS});
  float t = float(strand) / ${STRANDS - 1}.0;
  float x = float(gl_VertexID / 2 - 1) * ${STEP}.0;
  float side = float(gl_VertexID % 2) * 2.0 - 1.0;
  float lean = (surface(x + 1.0, t, k) - surface(x - 1.0, t, k)) * 0.5;
  float width = (strand % 7 == 0 ? 0.95 : 0.57) * uScale * 0.5;
  // One pixel wider on both sides, for soft edges
  vAcross = vec2(side * (width + 1.0), width);
  gl_Position =
    place(vec2(x, surface(x, t, k)) + normalize(vec2(-lean, 1.0)) * vAcross.x / uScale);
  vInk = vec4(tint(x), 1.0) * (k < 0.5 ? 0.22 : k < 1.5 ? 0.13 : 0.08) * (1.0 - 0.67 * t);
}`

const DOT_VS = `${POINTS}
flat out vec4 vInk;
flat out vec3 vBox;     // the middle and half the side, in device pixels
void main() {
  int row = gl_VertexID / uColumns;
  float k = float(row / ${DOT_ROWS});
  float t = float(row % ${DOT_ROWS}) / ${DOT_ROWS}.0;
  uint seed = uint(gl_VertexID);
  random(seed);
  // The dots run along the strands and come in again on the left
  float x = mod(float(gl_VertexID % uColumns) * uGap + 7.0 * uTime, float(uColumns) * uGap);
  float at = x + 5.0 * cos(t * PI + x * 0.01);
  float size = (0.33 + 0.8 * random(seed)) * (1.0 - t * 0.5) * 1.4;
  vec2 middle = vec2(at, surface(at, t, k)) + size * 0.5;
  gl_Position = place(middle);
  gl_PointSize = size * uScale + 2.0;
  vBox = vec3(middle.x, uSize.y - middle.y, size * 0.5) * uScale;
  vInk = vec4(tint(at), 1.0) * (k < 0.5 ? 0.82 : k < 1.5 ? 0.5 : 0.34)
    * (0.52 + random(seed) * 0.48) * fade(x);
}`

const STAR_VS = `${POINTS}
flat out vec4 vInk;
flat out vec3 vBox;
void main() {
  uint seed = uint(gl_VertexID) + 7919u;
  random(seed);
  float from = random(seed) * uSize.x;
  float pace = 2.0 + 6.0 * random(seed);
  float phase = random(seed) * 2.0 * PI;
  float x = mod(from + pace * uTime, uSize.x);
  float y = surface(x, random(seed), 0.0);
  y += (random(seed) - 0.5) * uRise * 1.55;
  y += (random(seed) - 0.5) * uRise * 1.55;
  y += 5.0 * (sin(phase + 0.5 * uTime) - sin(phase));
  float size = pow(random(seed), 4.0) * 1.55 + 0.34;
  vec2 middle = vec2(x, y) + size * 0.5;
  gl_Position = y < uFloor - uRise * 2.0 ? vec4(2.0, 2.0, 2.0, 1.0) : place(middle);
  gl_PointSize = size * uScale + 2.0;
  vBox = vec3(middle.x, uSize.y - middle.y, size * 0.5) * uScale;
  float light = random(seed) * 0.55 * fade(x) * (1.0 + 0.45 * sin(phase * 3.0 + 1.1 * uTime));
  vec3 star = random(seed) > 0.15 ? vec3(0.216, 0.835, 0.682) : vec3(0.792, 1.0, 0.933);
  vInk = vec4(star, 1.0) * light;
}`

const GLOW_VS = `${SHARED}
void main() {
  gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4.0 - 1.0, 0.0, 1.0);
}`

const INK = `${SHARED}
out vec4 color;
/** Keeps the picture clear of the words, and lets it go at the foot; the still one's own mask */
float shown() {
  float v = 1.0 - gl_FragCoord.y / (uSize.y * uScale);
  float full = min(uStart + 0.069, 0.969);
  if (v < uStart) return 0.267 * clamp((v - uStart) / 0.12 + 1.0, 0.0, 1.0);
  if (v < full) return mix(0.267, 1.0, (v - uStart) / (full - uStart));
  if (v < 0.974) return mix(1.0, 0.6, (v - full) / (0.974 - full));
  return 0.6 * (1.0 - v) / 0.026;
}
`

const STRAND_FS = `${INK}
in vec4 vInk;
in vec2 vAcross;
void main() {
  float d = vAcross.x;
  float cover = min(d + 0.5, vAcross.y) - max(d - 0.5, -vAcross.y);
  color = vInk * clamp(cover, 0.0, 1.0) * shown();
}`

const BOX_FS = `${INK}
flat in vec4 vInk;
flat in vec3 vBox;
void main() {
  // How much of this pixel the little square covers
  vec2 cover = min(gl_FragCoord.xy + 0.5, vBox.xy + vBox.z)
    - max(gl_FragCoord.xy - 0.5, vBox.xy - vBox.z);
  cover = clamp(cover, 0.0, 1.0);
  color = vInk * cover.x * cover.y * shown();
}`

const GLOW_FS = `${INK}
void main() {
  vec2 at = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  float d = distance(at, vec2(uSpan * 0.65, uFloor - 16.0));
  float away = clamp((d - 10.0) / (uSpan * 0.41 - 10.0), 0.0, 1.0);
  vec3 green = mix(vec3(0.0, 0.659, 0.494), vec3(0.0, 0.522, 0.396), away);
  color = vec4(green, 1.0) * 0.105 * (1.0 - away) * shown();
}`

/** Takes the canvas over; null, and the canvas is spent, when it cannot draw there */
export function createMotion(canvas: HTMLCanvasElement): WavesMotion | null {
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    depth: false,
    // Drawing this without a graphics card would keep the processor busy: better the still picture
    failIfMajorPerformanceCaveat: true
  })
  if (!gl) return null

  const shader = (type: number, source: string) => {
    const made = gl.createShader(type)
    if (!made) return null
    gl.shaderSource(made, source)
    gl.compileShader(made)
    return made
  }
  const programs: WebGLProgram[] = []
  const program = (vertex: string, fragment: string) => {
    const made = gl.createProgram()
    const parts = [shader(gl.VERTEX_SHADER, vertex), shader(gl.FRAGMENT_SHADER, fragment)]
    for (const part of parts) if (part) gl.attachShader(made, part)
    gl.linkProgram(made)
    for (const part of parts) gl.deleteShader(part)
    programs.push(made)
    return made
  }
  const glow = program(GLOW_VS, GLOW_FS)
  const strands = program(STRAND_VS, STRAND_FS)
  const dots = program(DOT_VS, BOX_FS)
  const stars = program(STAR_VS, BOX_FS)
  const stop = () => {
    programs.forEach(made => gl.deleteProgram(made))
    // Browsers keep about 16 of these at a time, and drop the oldest for the next. One that is still
    // in the page may start again (React's strict mode), and a lost one would not
    if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  if (!programs.every(made => gl.getProgramParameter(made, gl.LINK_STATUS))) {
    stop()
    return null
  }

  const clocks = programs.map(made => gl.getUniformLocation(made, 'uTime'))
  gl.enable(gl.BLEND)
  // Light on light, as the still picture's 'lighter'
  gl.blendFunc(gl.ONE, gl.ONE)
  let shape: WavesShape | null = null
  let columns = 0
  return {
    resize(next) {
      shape = next
      columns = Math.ceil(next.w / next.gap)
      const width = Math.round(next.w * next.scale)
      const height = Math.round(next.h * next.scale)
      canvas.width = width
      canvas.height = height
      gl.viewport(0, 0, width, height)
      // Nothing shows above the point where the picture starts to fade in
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(0, 0, width, Math.ceil(height * Math.min(1, 1.12 - next.start)))
      for (const made of programs) {
        const at = (name: string) => gl.getUniformLocation(made, name)
        gl.useProgram(made)
        gl.uniform2f(at('uSize'), next.w, next.h)
        gl.uniform1f(at('uScale'), next.scale)
        gl.uniform1i(at('uKind'), next.kind)
        gl.uniform1i(at('uFlat'), next.flat ? 1 : 0)
        gl.uniform1f(at('uSpan'), next.span)
        gl.uniform1f(at('uRise'), next.rise)
        gl.uniform1f(at('uFloor'), next.floor)
        gl.uniform1f(at('uGap'), next.gap)
        gl.uniform1i(at('uColumns'), columns)
        gl.uniform1f(at('uStart'), next.start)
      }
    },
    draw(seconds) {
      if (!shape) return
      gl.clear(gl.COLOR_BUFFER_BIT)
      programs.forEach((made, index) => {
        gl.useProgram(made)
        gl.uniform1f(clocks[index], seconds)
        if (made === glow) gl.drawArrays(gl.TRIANGLES, 0, 3)
        if (made === strands) {
          const points = Math.ceil((shape?.w ?? 0) / STEP) + 3
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, points * 2, STRANDS * SHEETS)
        }
        if (made === dots) gl.drawArrays(gl.POINTS, 0, columns * DOT_ROWS * SHEETS)
        if (made === stars) gl.drawArrays(gl.POINTS, 0, Math.ceil((shape?.w ?? 0) * STARS))
      })
    },
    stop
  }
}
