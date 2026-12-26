import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ScratchCode } from './api'
import {
  bscScanTxUrl,
  codeIsWin,
  scratchCardBadgeLabel,
  scratchCardFace,
  scratchCardHint,
  scratchedAtLabel
} from './view'

const CARD_WIDTH = 380
const CARD_HEIGHT = 181
const BRUSH_RADIUS = 18
const REVEAL_RATIO = 0.5
const SAMPLE_INTERVAL_MS = 80
const COATING_FADE_MS = 200
const COATING_SRC = '/activities/christmas/scratch-coating.svg'
const STAR_SRC = '/activities/christmas/scratch-star.svg'
const STAR_WIDTH = 17
const STAR_HEIGHT = 18
const LEFT_STAR_X = 106
const RIGHT_STAR_X = 255
const STAR_Y = 83
const SCRATCH_Y = 92.5

interface ScratchPoint {
  readonly x: number
  readonly y: number
}

interface CoatingAssets {
  readonly coating: HTMLImageElement
  readonly star: HTMLImageElement
}

let coatingAssets: Promise<CoatingAssets> | null = null

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`Failed to load ${src}`))
    image.src = src
  })
}

function loadCoatingAssets(): Promise<CoatingAssets> {
  coatingAssets ??= Promise.all([
    loadImage(COATING_SRC),
    loadImage(STAR_SRC),
    document.fonts.load('700 24px "DM Sans"').catch(() => undefined)
  ]).then(([coating, star]) => ({ coating, star }))
  return coatingAssets
}

function fillCoatingGradient(context: CanvasRenderingContext2D) {
  const gradient = context.createLinearGradient(0, 0, 0, CARD_HEIGHT)
  gradient.addColorStop(0, '#f7b900')
  gradient.addColorStop(1, '#a87e00')
  context.fillStyle = gradient
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)
}

function prepareCoatingCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const context = canvas.getContext('2d')
  if (!context) return null
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(CARD_WIDTH * ratio)
  canvas.height = Math.round(CARD_HEIGHT * ratio)
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  fillCoatingGradient(context)
  return context
}

async function drawLoadedCoating(
  context: CanvasRenderingContext2D,
  stillValid: () => boolean
): Promise<void> {
  const { coating, star } = await loadCoatingAssets()
  if (!stillValid()) return
  fillCoatingGradient(context)
  context.drawImage(coating, 0, 0, CARD_WIDTH, CARD_HEIGHT)
  context.fillStyle = '#000'
  context.font = '700 24px "DM Sans", system-ui, sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText('SCRATCH', CARD_WIDTH / 2, SCRATCH_Y)
  context.drawImage(star, LEFT_STAR_X, STAR_Y, STAR_WIDTH, STAR_HEIGHT)
  context.drawImage(star, RIGHT_STAR_X, STAR_Y, STAR_WIDTH, STAR_HEIGHT)
}

async function paintCoating(canvas: HTMLCanvasElement, stillValid: () => boolean = () => true) {
  const context = prepareCoatingCanvas(canvas)
  if (!context) return
  try {
    await drawLoadedCoating(context, stillValid)
  } catch {
    coatingAssets = null
    if (!stillValid()) return
    try {
      await drawLoadedCoating(context, stillValid)
    } catch {
      coatingAssets = null
    }
  }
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

function ResolvingFace() {
  return (
    <div className="relative overflow-hidden px-3 py-2">
      <p className="text-base font-semibold leading-[1.2] tracking-wide text-[#d9d9d9]">Opening…</p>
      <span
        className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-linear-to-r from-transparent via-white/15 to-transparent animate-scratch-shimmer motion-reduce:hidden"
        aria-hidden="true"
      />
    </div>
  )
}

function PrizeFace({ code, fadeIn }: { readonly code: ScratchCode; readonly fadeIn: boolean }) {
  const face = scratchCardFace(code)
  const fadeClass = fadeIn ? 'animate-scratch-fade motion-reduce:animate-none' : ''
  if (face.kind === 'ready') {
    return (
      <p className="text-sm font-light leading-[1.5] text-[#d9d9d9]">{scratchCardHint(face)}</p>
    )
  }
  if (face.kind === 'expired') {
    return (
      <p className="text-sm font-light leading-[1.5] text-[#9f9f9f]">{scratchCardHint(face)}</p>
    )
  }
  if (face.kind === 'lose') {
    return (
      <p className={`text-sm font-light leading-[1.5] text-[#9f9f9f] ${fadeClass}`}>
        {scratchCardHint(face)}
      </p>
    )
  }
  const payoutTone = face.payout === 'FAILED' ? 'text-[#ffc04d]' : 'text-[#00d18a]'
  return (
    <div className={fadeClass}>
      <p className="text-[28px] font-bold leading-[1.2] text-[#ffbf00]">{face.amountLabel}</p>
      <p className={`!mt-2 text-sm font-light leading-[1.5] ${payoutTone}`}>
        {face.payout === 'SUCCESS' ? '✓ ' : ''}
        {scratchCardHint(face)}
        {face.payout === 'SUCCESS' && face.txHash ? (
          <>
            {' · '}
            <a
              className="pointer-events-auto whitespace-nowrap text-[#00d18a] underline"
              href={bscScanTxUrl(face.txHash)}
              target="_blank"
              rel="noopener noreferrer"
            >
              View on BscScan ↗
            </a>
          </>
        ) : null}
      </p>
    </div>
  )
}

export function ScratchCard({
  code,
  locked,
  scratchable,
  onReveal,
  onFullyRevealed
}: {
  readonly code: ScratchCode
  readonly locked: boolean
  readonly scratchable: boolean
  readonly onReveal: () => Promise<boolean>
  readonly onFullyRevealed: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawingRef = useRef(false)
  const expired = code.status === 'EXPIRED'
  const openedOnLoad = code.status === 'SCRATCHED' || expired
  const openedOnLoadRef = useRef(openedOnLoad)
  const startedRef = useRef(false)
  const visuallyRevealedRef = useRef(openedOnLoad)
  const resultReadyRef = useRef(code.status === 'SCRATCHED')
  const thresholdReachedRef = useRef(openedOnLoad)
  const clearingRef = useRef(false)
  const finishedRef = useRef(openedOnLoad)
  const lastPointRef = useRef<ScratchPoint | null>(null)
  const lastSampleAtRef = useRef(0)
  const fadeTimerRef = useRef(0)
  const onRevealRef = useRef(onReveal)
  const onFullyRevealedRef = useRef(onFullyRevealed)
  const reducedMotionRef = useRef(typeof window !== 'undefined' && prefersReducedMotion())
  const [started, setStarted] = useState(false)
  const [scratching, setScratching] = useState(false)
  const [coatingFading, setCoatingFading] = useState(false)
  const [visuallyRevealed, setVisuallyRevealed] = useState(openedOnLoad)
  onRevealRef.current = onReveal
  onFullyRevealedRef.current = onFullyRevealed
  visuallyRevealedRef.current = visuallyRevealed
  const resultReady = code.status === 'SCRATCHED'
  if (resultReady) resultReadyRef.current = true
  const showCoating = !visuallyRevealed && !expired
  const interactive = !locked && !expired && !visuallyRevealed && (scratchable || started)
  const showResolving = started && !resultReady && !visuallyRevealed
  const fadeInResult = started && resultReady && !openedOnLoadRef.current

  useEffect(() => {
    reducedMotionRef.current = prefersReducedMotion()
    return () => window.clearTimeout(fadeTimerRef.current)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !showCoating) return
    if (startedRef.current) return
    clearingRef.current = false
    lastPointRef.current = null
    setCoatingFading(false)
    let cancelled = false
    void paintCoating(canvas, () => !cancelled && !startedRef.current)
    return () => {
      cancelled = true
    }
  }, [showCoating, code.code])

  useEffect(() => {
    // Submit-all and later snapshots can mark a card scratched without a local scratch.
    if (code.status !== 'SCRATCHED' || startedRef.current || visuallyRevealedRef.current) return
    finishedRef.current = true
    visuallyRevealedRef.current = true
    setVisuallyRevealed(true)
  }, [code.status])

  function resetAfterFailure() {
    const canvas = canvasRef.current
    window.clearTimeout(fadeTimerRef.current)
    startedRef.current = false
    thresholdReachedRef.current = false
    clearingRef.current = false
    finishedRef.current = false
    resultReadyRef.current = false
    drawingRef.current = false
    lastPointRef.current = null
    setStarted(false)
    setScratching(false)
    setCoatingFading(false)
    if (canvas) void paintCoating(canvas, () => !startedRef.current)
  }

  function completeReveal() {
    visuallyRevealedRef.current = true
    setVisuallyRevealed(true)
    setCoatingFading(false)
    setScratching(false)
    onFullyRevealedRef.current()
  }

  function finishReveal() {
    if (finishedRef.current || visuallyRevealedRef.current) return
    if (!resultReadyRef.current) return
    finishedRef.current = true
    clearingRef.current = true
    drawingRef.current = false
    lastPointRef.current = null
    setScratching(false)
    if (reducedMotionRef.current) {
      completeReveal()
      return
    }
    setCoatingFading(true)
    window.clearTimeout(fadeTimerRef.current)
    fadeTimerRef.current = window.setTimeout(() => {
      completeReveal()
    }, COATING_FADE_MS)
  }

  function maybeFinishReveal() {
    if (!resultReadyRef.current || visuallyRevealedRef.current) return
    if (reducedMotionRef.current || thresholdReachedRef.current) finishReveal()
  }

  async function startRevealRequest() {
    if (locked || visuallyRevealedRef.current) return
    if (startedRef.current) return
    if (!scratchable) return
    startedRef.current = true
    setStarted(true)
    const ok = await onRevealRef.current()
    if (!ok) {
      resetAfterFailure()
      return
    }
    resultReadyRef.current = true
    maybeFinishReveal()
  }

  function markThresholdReached() {
    if (thresholdReachedRef.current || visuallyRevealedRef.current) return
    thresholdReachedRef.current = true
    clearingRef.current = true
    drawingRef.current = false
    lastPointRef.current = null
    maybeFinishReveal()
  }

  function maybeReveal(force: boolean) {
    const canvas = canvasRef.current
    if (!canvas || clearingRef.current || visuallyRevealedRef.current) return
    const now = performance.now()
    if (!force && now - lastSampleAtRef.current < SAMPLE_INTERVAL_MS) return
    lastSampleAtRef.current = now
    if (clearedRatio(canvas) >= REVEAL_RATIO) markThresholdReached()
  }

  function canScratchNow(): boolean {
    if (locked || expired || visuallyRevealedRef.current || clearingRef.current) return false
    return startedRef.current || scratchable
  }

  function scratchAt(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context || !canScratchNow()) return
    for (const sample of pointerSamples(event)) {
      const point = canvasPoint(canvas, sample.clientX, sample.clientY)
      const from = lastPointRef.current ?? point
      scratchStroke(context, from, point)
      lastPointRef.current = point
    }
    maybeReveal(false)
  }

  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (locked || expired || visuallyRevealed || clearingRef.current) return
    if (!scratchable && !startedRef.current) return
    void startRevealRequest()
    if (reducedMotionRef.current) return
    drawingRef.current = true
    setScratching(true)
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
    setScratching(false)
    lastPointRef.current = null
    maybeReveal(true)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const revealedChrome = visuallyRevealed && !expired
  const won = revealedChrome && codeIsWin(code)
  const badge = won
    ? 'bg-[#00d18a33] text-[#00d18a]'
    : revealedChrome
      ? 'bg-[#ffffff14] text-[#d9d9d9]'
      : 'bg-[#ffffff66] text-[#00000099]'
  const dateTone = revealedChrome
    ? 'bg-[#ffffff14] text-[#d9d9d9]'
    : 'bg-[#ffffff66] text-[#00000099]'
  const badgeLabel = scratchCardBadgeLabel(code, visuallyRevealed)
  const dateLabel =
    revealedChrome && code.status === 'SCRATCHED' ? scratchedAtLabel(code.scratched_at) : null
  const canvasCursor = scratching ? 'cursor-grabbing' : 'cursor-grab'

  return (
    <article
      className={`relative h-[181px] w-full max-w-[380px] overflow-hidden rounded-[16px] ${
        expired ? 'bg-[#1b1b20] opacity-60' : 'bg-[#24242b]'
      } ${interactive ? '' : 'pointer-events-none'}`}
    >
      <div className="grid h-full place-items-center px-4 pt-4 text-center">
        {showResolving ? <ResolvingFace /> : <PrizeFace code={code} fadeIn={fadeInResult} />}
      </div>
      {showCoating ? (
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 size-full touch-none transition-opacity duration-200 motion-reduce:transition-none ${canvasCursor} ${
            coatingFading ? 'opacity-0' : 'opacity-100'
          }`}
          width={CARD_WIDTH}
          height={CARD_HEIGHT}
          aria-label={locked ? 'Scratch card locked' : 'Scratch to reveal'}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
      ) : null}
      {showCoating ? (
        <span
          className="pointer-events-none absolute inset-0 z-[1] rounded-[16px] border border-[#494949]"
          aria-hidden="true"
        />
      ) : null}
      <div className="pointer-events-none absolute top-[18px] right-[18px] left-[18px] z-[1] flex items-center justify-between gap-2">
        <span
          className={`inline-flex h-5 items-center rounded-[36px] px-2.5 text-[13px] leading-[1.2] ${badge}`}
        >
          {badgeLabel}
        </span>
        {dateLabel ? (
          <span
            className={`inline-flex h-5 items-center rounded-[36px] px-2.5 text-[13px] leading-[1.2] ${dateTone}`}
          >
            {dateLabel}
          </span>
        ) : null}
      </div>
    </article>
  )
}
