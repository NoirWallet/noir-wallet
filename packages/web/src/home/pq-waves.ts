/**
 * The quantum tracker's backdrop: fine strands and dots that trace a folded surface. This is the
 * still picture, on a 2D canvas, for people who ask for less motion and browsers without WebGL2.
 * pq-waves-motion.ts draws the same surface moving. The numbers are the design's.
 */
export type WavesPlace = 'hero' | 'card' | 'closing'

/** Below this width the first screen stacks, and the waves fill the gap between its two parts */
const STACKED = 800
/** From this width on, the first screen's surface lies flatter */
const WIDE = 996
/** Three sheets, each of this many strands and rows of dots */
export const STRANDS = 53
export const DOT_ROWS = 40
/** Stars, for each CSS pixel of the width */
export const STARS = 5

/** What the picture depends on, in CSS pixels */
export interface WavesShape {
  readonly w: number
  readonly h: number
  /** Device pixels to a CSS pixel */
  readonly scale: number
  /** The first screen, the first screen stacked, or a card */
  readonly kind: 0 | 1 | 2
  readonly flat: boolean
  /** The width the surface is stretched over, its height, and the line it stands on */
  readonly span: number
  readonly rise: number
  readonly floor: number
  /** Between two dots of a row */
  readonly gap: number
  /** How far down the picture has faded in, 0 to 1: just below the words */
  readonly start: number
}

/** Sizes the canvas to its box and measures it; null while it is hidden */
export function measureWaves(canvas: HTMLCanvasElement, place: WavesPlace): WavesShape | null {
  const box = canvas.parentElement
  if (!box || !canvas.clientWidth || !canvas.clientHeight) return null
  const hero = place === 'hero'
  const stacked = hero && window.innerWidth <= STACKED
  // Down to a little below the top of the board
  const board = hero ? box.querySelector('.pq-board') : null
  canvas.style.height =
    stacked && board
      ? `${board.getBoundingClientRect().top - box.getBoundingClientRect().top + 28}px`
      : ''
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const note = hero ? box.querySelector('.pq-notice') : null
  const clear = note
    ? note.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top
    : h - 125
  return {
    w,
    h,
    scale: Math.min(2, window.devicePixelRatio || 1),
    kind: hero ? (stacked ? 1 : 0) : 2,
    flat: hero && window.innerWidth >= WIDE,
    span: hero && !stacked ? w * 0.62 : w,
    rise: hero
      ? stacked
        ? 79
        : Math.max(94, Math.min(135, h * 0.185))
      : place === 'card'
        ? 92
        : 123,
    floor: h - (stacked ? 46 : hero ? 63 : 32),
    gap: stacked ? 4.2 : 4.6,
    start: Math.max(0.33, Math.min(0.9, clear / h))
  }
}

const bell = (x: number, middle: number, spread: number) =>
  Math.exp(-(((x - middle) / spread) ** 2))

/**
 * The height of the surface at x, for the strand at depth t (0 to 1) of sheet k. SURFACE in
 * pq-waves-motion.ts is the same surface with time added; a test compares the two.
 */
export function surface(shape: WavesShape, x: number, t: number, k: number): number {
  const { kind, flat, span, rise, floor } = shape
  const u = x / span
  let y: number
  if (kind === 2) {
    y =
      0.26 +
      0.34 * Math.cos(2 * Math.PI * u + 1.8 * t + k * 0.55) +
      0.27 * Math.cos(12 * u + 0.9 * k - 1.1 * t) +
      0.08 * Math.cos(22 * u + 1.4 * t) -
      0.3 * t
  } else if (k === 0) {
    y =
      0.19 +
      0.78 * bell(u, 0.07 + 0.12 * t, 0.13 + 0.04 * t) -
      0.31 * bell(u, 0.36 - 0.04 * t, 0.17) +
      1.17 * bell(u, 0.73 - 0.13 * t, 0.13 + 0.06 * t) +
      0.12 * Math.sin(16 * u + 3 * t) +
      0.23 * t
  } else if (k === 1) {
    y =
      0.27 +
      0.41 * Math.cos(2.8 * Math.PI * u + 1.7 * t - 0.45) +
      0.16 * Math.sin(17 * u - 2 * t) -
      0.29 * t +
      0.27 * bell(u, 0.48, 0.12)
  } else {
    y =
      0.34 + 0.62 * Math.sin(8 * u - 1.53 * t + 3.84) + 0.25 * Math.cos(14 * u + 1.2 * t) + 0.25 * t
  }
  if (kind === 0) {
    // Past the headline it turns into a calmer slope that runs on behind the board
    const mix = Math.min(1, Math.max(0, (u - 0.86) / 0.34))
    const slope =
      0.16 + 1.62 * bell(u, 1.47 + 0.06 * t, 0.22) + 0.29 * Math.sin(9 * u - t * 2) + k * 0.38
    y = y * (1 - mix) + slope * mix
    if (flat) y = 0.57 * y + 0.04 + 0.36 * t
  }
  if (kind === 1) y *= 0.63
  return floor - rise * (y - 0.65 * t) + k * 5
}

/** Always the same stars */
function starDust() {
  let seed = 20125
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

export function drawStill(canvas: HTMLCanvasElement, shape: WavesShape) {
  const context = canvas.getContext('2d')
  if (!context) return
  const { w, h, scale, kind, span, rise, floor, gap, start } = shape
  canvas.width = w * scale
  canvas.height = h * scale
  context.scale(scale, scale)
  const random = starDust()
  /** Fainter under the buttons */
  const fade = (x: number) => (kind === 0 ? 0.89 - 0.53 * bell(x / span, 0.39, 0.14) : 1)

  const glow = context.createRadialGradient(
    span * 0.65,
    floor - 16,
    10,
    span * 0.65,
    floor - 16,
    span * 0.41
  )
  glow.addColorStop(0, 'rgba(0,168,126,.105)')
  glow.addColorStop(1, 'rgba(0,133,101,0)')
  context.fillStyle = glow
  context.fillRect(0, 0, w, h)

  context.globalCompositeOperation = 'lighter'
  const green = context.createLinearGradient(0, 0, w, 0)
  green.addColorStop(0, '#37d591')
  green.addColorStop(0.18, '#18b88d')
  green.addColorStop(0.38, '#33dfbd')
  green.addColorStop(0.5, '#30cb9d')
  green.addColorStop(1, '#207c66')
  for (const { k, line, dot } of [
    { k: 2, line: 0.08, dot: 0.34 },
    { k: 1, line: 0.13, dot: 0.5 },
    { k: 0, line: 0.22, dot: 0.82 }
  ]) {
    context.strokeStyle = green
    context.fillStyle = green
    for (let strand = 0; strand < STRANDS; strand++) {
      const t = strand / (STRANDS - 1)
      context.globalAlpha = line * (1 - 0.67 * t)
      context.lineWidth = strand % 7 === 0 ? 0.95 : 0.57
      context.beginPath()
      for (let x = -1; x < w + 4; x += 3) context.lineTo(x, surface(shape, x, t, k))
      context.stroke()
    }
    for (let row = 0; row < DOT_ROWS; row++) {
      const t = row / DOT_ROWS
      for (let x = 0; x < w; x += gap) {
        const at = x + 5 * Math.cos(t * Math.PI + x * 0.01)
        const size = (0.33 + 0.8 * random()) * (1 - t * 0.5) * 1.4
        context.globalAlpha = dot * (0.52 + random() * 0.48) * fade(x)
        context.fillRect(at, surface(shape, at, t, k), size, size)
      }
    }
  }
  for (let star = 0; star < w * STARS; star++) {
    const x = random() * w
    const y = surface(shape, x, random(), 0) + (random() + random() - 1) * rise * 1.55
    if (y < floor - rise * 2) continue
    const size = random() ** 4 * 1.55 + 0.34
    context.globalAlpha = random() * 0.55 * fade(x)
    context.fillStyle = random() > 0.15 ? '#37d5ae' : '#caffee'
    context.fillRect(x, y, size, size)
  }

  // Keep it clear of the words: it fades in below the note, or near the foot of a card
  context.globalAlpha = 1
  context.globalCompositeOperation = 'destination-in'
  const mask = context.createLinearGradient(0, 0, 0, h)
  mask.addColorStop(0, 'transparent')
  mask.addColorStop(start - 0.12, 'transparent')
  mask.addColorStop(start, '#0004')
  mask.addColorStop(Math.min(start + 0.069, 0.969), '#000')
  mask.addColorStop(0.974, '#0009')
  mask.addColorStop(1, 'transparent')
  context.fillStyle = mask
  context.fillRect(0, 0, w, h)
}
