/**
 * Full-viewport win confetti for the Christmas campaign. Pieces are the Figma rounded
 * rectangles and capsules, launched from `origin` (viewport CSS pixels) so they can leave
 * the scratch-card area and scatter across the screen. Returns a function that stops the
 * burst early. Shield & Win keeps its own contained burst.
 */
const COLORS = [
  '#E8C08B',
  '#FFD166',
  '#E8836B',
  '#E86B9B',
  '#7C5CFC',
  '#4FA3E8',
  '#00D18A',
  '#FFFFFF'
]
const PIECES = 58
const DEFAULT_DURATION_MS = 3200

interface Piece {
  x: number
  y: number
  vx: number
  vy: number
  w: number
  h: number
  turn: number
  spin: number
  color: string
  alpha: number
  radius: number
}

function fillRoundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  const r = Math.min(radius, w / 2, h / 2)
  context.beginPath()
  context.moveTo(x + r, y)
  context.arcTo(x + w, y, x + w, y + h, r)
  context.arcTo(x + w, y + h, x, y + h, r)
  context.arcTo(x, y + h, x, y, r)
  context.arcTo(x, y, x + w, y, r)
  context.closePath()
  context.fill()
}

function fitCanvas(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  const width = window.innerWidth
  const height = window.innerHeight
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  return { width, height }
}

export function confettiBurst(
  canvas: HTMLCanvasElement,
  origin: { x: number; y: number },
  durationMs = DEFAULT_DURATION_MS
): () => void {
  const context = canvas.getContext('2d')
  if (!context) return () => undefined

  let { width, height } = fitCanvas(canvas, context)
  const reach = Math.max(width, height)
  const pieces: Piece[] = Array.from({ length: PIECES }, (_, index) => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.85
    const speed = reach * (0.009 + Math.random() * 0.007)
    const capsule = Math.random() < 0.38
    const w = capsule ? 5 + Math.random() * 4 : 8 + Math.random() * 8
    const h = capsule ? 12 + Math.random() * 7 : 5 + Math.random() * 5
    return {
      x: origin.x,
      y: origin.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      w,
      h,
      turn: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.28,
      color: COLORS[index % COLORS.length],
      alpha: 0.55 + Math.random() * 0.41,
      radius: capsule ? Math.min(w, h) / 2 : 2.2
    }
  })

  let frame = 0
  let stopped = false
  const start = performance.now()
  let last = start

  const onResize = () => {
    if (stopped) return
    ;({ width, height } = fitCanvas(canvas, context))
  }
  window.addEventListener('resize', onResize)

  const stop = () => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', onResize)
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    canvas.style.width = ''
    canvas.style.height = ''
  }

  const draw = (now: number) => {
    if (stopped) return
    const elapsed = now - start
    const step = Math.min(32, now - last) / (1000 / 60)
    last = now
    context.clearRect(0, 0, width, height)
    const fade = Math.max(0, 1 - Math.max(0, elapsed - durationMs * 0.58) / (durationMs * 0.42))
    for (const piece of pieces) {
      piece.vy += 0.12 * step
      piece.vx *= 0.985 ** step
      piece.vy *= 0.985 ** step
      piece.x += piece.vx * step
      piece.y += piece.vy * step
      piece.turn += piece.spin * step
      context.save()
      context.translate(piece.x, piece.y)
      context.rotate(piece.turn)
      context.globalAlpha = piece.alpha * fade
      context.fillStyle = piece.color
      fillRoundRect(context, -piece.w / 2, -piece.h / 2, piece.w, piece.h, piece.radius)
      context.restore()
    }
    if (elapsed < durationMs) frame = requestAnimationFrame(draw)
    else stop()
  }

  frame = requestAnimationFrame(draw)
  return stop
}
