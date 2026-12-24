import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ScratchCard as ScratchCardModel } from './mock'

const CARD_WIDTH = 380
const CARD_HEIGHT = 181
const BRUSH_RADIUS = 18
const REVEAL_RATIO = 0.5
const SAMPLE_INTERVAL_MS = 80
const FADE_MS = 350

interface ScratchPoint {
  readonly x: number
  readonly y: number
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function paintCoating(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d')
  if (!context) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(CARD_WIDTH * ratio)
  canvas.height = Math.round(CARD_HEIGHT * ratio)
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  const gradient = context.createLinearGradient(0, 0, 0, CARD_HEIGHT)
  gradient.addColorStop(0, '#f7b900')
  gradient.addColorStop(1, '#a87e00')
  context.fillStyle = gradient
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)
  context.strokeStyle = 'rgba(255, 236, 170, 0.28)'
  context.lineWidth = 1
  for (let y = 10; y < CARD_HEIGHT; y += 16) {
    for (let x = 10; x < CARD_WIDTH; x += 16) {
      const cx = x + ((y / 16) % 2) * 8
      context.beginPath()
      context.moveTo(cx, y - 4)
      context.lineTo(cx, y + 4)
      context.moveTo(cx - 4, y)
      context.lineTo(cx + 4, y)
      context.moveTo(cx - 3, y - 3)
      context.lineTo(cx + 3, y + 3)
      context.moveTo(cx + 3, y - 3)
      context.lineTo(cx - 3, y + 3)
      context.stroke()
    }
  }
  context.fillStyle = 'rgba(0, 0, 0, 0.4)'
  context.font = '700 24px "DM Sans", system-ui, sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText('✦  SCRATCH  ✦', CARD_WIDTH / 2, CARD_HEIGHT / 2 + 6)
}

function clearedRatio(canvas: HTMLCanvasElement): number {
  const context = canvas.getContext('2d')
  if (!context) return 0
  const { width, height } = canvas
  const pixels = context.getImageData(0, 0, width, height).data
  let cleared = 0
  let sampled = 0
  for (let index = 3; index < pixels.length; index += 16) {
    sampled += 1
    if (pixels[index] < 128) cleared += 1
  }
  return sampled === 0 ? 0 : cleared / sampled
}

function canvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number): ScratchPoint {
  const box = canvas.getBoundingClientRect()
  return {
    x: ((clientX - box.left) / box.width) * CARD_WIDTH,
    y: ((clientY - box.top) / box.height) * CARD_HEIGHT
  }
}

function scratchStroke(context: CanvasRenderingContext2D, from: ScratchPoint, to: ScratchPoint) {
  context.save()
  context.globalCompositeOperation = 'destination-out'
  context.strokeStyle = '#000'
  context.fillStyle = '#000'
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.lineWidth = BRUSH_RADIUS * 2
  context.beginPath()
  context.moveTo(from.x, from.y)
  context.lineTo(to.x, to.y)
  context.stroke()
  context.beginPath()
  context.arc(to.x, to.y, BRUSH_RADIUS, 0, Math.PI * 2)
  context.fill()
  context.restore()
}

function pointerSamples(event: ReactPointerEvent<HTMLCanvasElement>): readonly PointerEvent[] {
  const native = event.nativeEvent
  const coalesced = native.getCoalescedEvents?.()
  return coalesced && coalesced.length > 0 ? coalesced : [native]
}

function PrizeFace({ card }: { readonly card: ScratchCardModel }) {
  if (card.prize.kind === 'win') {
    return (
      <div>
        <p className="text-[28px] font-bold leading-[1.2] text-[#ffbf00]">
          {card.prize.amountLabel}
        </p>
        <p className="!mt-2 text-sm font-light leading-[1.5] text-[#00d18a]">
          ✓ Sent to your Noir Wallet
        </p>
      </div>
    )
  }
  return (
    <div>
      <p className="text-base font-semibold leading-[1.2] tracking-wide text-[#d9d9d9] uppercase">
        NOT THIS TIME
      </p>
      <p className="!mt-2 text-sm font-light leading-[1.5] text-[#9f9f9f]">Better luck next time</p>
    </div>
  )
}

export function ScratchCard({
  card,
  revealed,
  locked,
  onReveal
}: {
  readonly card: ScratchCardModel
  readonly revealed: boolean
  readonly locked: boolean
  readonly onReveal: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawingRef = useRef(false)
  const revealedRef = useRef(revealed)
  const clearingRef = useRef(false)
  const lastPointRef = useRef<ScratchPoint | null>(null)
  const lastSampleAtRef = useRef(0)
  const fadeTimerRef = useRef(0)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [clearing, setClearing] = useState(false)
  revealedRef.current = revealed

  useEffect(() => {
    setReducedMotion(prefersReducedMotion())
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || revealed) return
    clearingRef.current = false
    lastPointRef.current = null
    setClearing(false)
    paintCoating(canvas)
  }, [revealed, card.id])

  useEffect(() => {
    return () => window.clearTimeout(fadeTimerRef.current)
  }, [])

  function reveal() {
    if (locked || revealedRef.current) return
    onReveal()
  }

  function startClearing() {
    if (locked || revealedRef.current || clearingRef.current) return
    clearingRef.current = true
    drawingRef.current = false
    lastPointRef.current = null
    if (reducedMotion) {
      reveal()
      return
    }
    setClearing(true)
    window.clearTimeout(fadeTimerRef.current)
    fadeTimerRef.current = window.setTimeout(() => {
      reveal()
    }, FADE_MS)
  }

  function maybeReveal(force: boolean) {
    const canvas = canvasRef.current
    if (!canvas || clearingRef.current) return
    const now = performance.now()
    if (!force && now - lastSampleAtRef.current < SAMPLE_INTERVAL_MS) return
    lastSampleAtRef.current = now
    if (clearedRatio(canvas) >= REVEAL_RATIO) startClearing()
  }

  function scratchAt(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context || locked || revealedRef.current || clearingRef.current) return
    for (const sample of pointerSamples(event)) {
      const point = canvasPoint(canvas, sample.clientX, sample.clientY)
      const from = lastPointRef.current ?? point
      scratchStroke(context, from, point)
      lastPointRef.current = point
    }
    maybeReveal(false)
  }

  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (locked || revealed || clearingRef.current) return
    if (reducedMotion) {
      reveal()
      return
    }
    drawingRef.current = true
    lastPointRef.current = null
    event.currentTarget.setPointerCapture(event.pointerId)
    scratchAt(event)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return
    scratchAt(event)
  }

  function onPointerUp(event: ReactPointerEvent<HTMLCanvasElement>) {
    drawingRef.current = false
    lastPointRef.current = null
    maybeReveal(true)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const badge = revealed ? 'bg-[#00d18a33] text-[#00d18a]' : 'bg-[#ffffff66] text-[#00000099]'
  const dateTone = revealed ? 'bg-[#ffffff14] text-[#d9d9d9]' : 'bg-[#ffffff66] text-[#00000099]'

  return (
    <article
      className={`relative h-[181px] w-full max-w-[380px] overflow-hidden rounded-[16px] bg-[#24242b] ${
        locked ? 'pointer-events-none' : ''
      }`}
    >
      <div className="grid h-full place-items-center px-4 pt-4 text-center">
        <PrizeFace card={card} />
      </div>
      {revealed ? null : (
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 size-full touch-none transition-opacity duration-[350ms] ease-out ${
            clearing ? 'opacity-0' : 'opacity-100'
          }`}
          width={CARD_WIDTH}
          height={CARD_HEIGHT}
          aria-label={locked ? 'Scratch card locked' : 'Scratch to reveal'}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
      )}
      <div className="pointer-events-none absolute top-[18px] right-[18px] left-[18px] z-[1] flex items-center justify-between gap-2">
        <span
          className={`inline-flex h-5 items-center rounded-[36px] px-2.5 text-[13px] leading-[1.2] ${badge}`}
        >
          {revealed ? 'Revealed' : 'Ready'}
        </span>
        <span
          className={`inline-flex h-5 items-center rounded-[36px] px-2.5 text-[13px] leading-[1.2] ${dateTone}`}
        >
          {card.earnedAtLabel}
        </span>
      </div>
    </article>
  )
}
