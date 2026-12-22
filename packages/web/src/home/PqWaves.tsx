/**
 * The quantum tracker's backdrop, behind the first screen, the "Why start now?" card and the
 * closing card: a folded surface of strands and dots that flows slowly (pq-waves-motion.ts). It
 * moves only while it is on screen. With reduced motion, without WebGL2, or once the graphics
 * card drops it, the still picture takes its place (pq-waves.ts).
 */
import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from './motion'
import { drawStill, measureWaves, type WavesPlace } from './pq-waves'
import { createMotion } from './pq-waves-motion'

/** Every picture of a 60 or 90 Hz screen, every second one of a faster screen */
const FRAME_MS = 10
/** After a pause the waves go on from where they were */
const LONGEST_STEP_MS = 50

export function PqWaves({ place }: { place: WavesPlace }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [still, setStill] = useState(prefersReducedMotion)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const follow = () => setStill(query.matches)
    query.addEventListener('change', follow)
    return () => query.removeEventListener('change', follow)
  }, [])

  useEffect(() => {
    const canvas = ref.current
    const box = canvas?.parentElement
    if (!canvas || !box) return
    const motion = still ? null : createMotion(canvas)
    if (!still && !motion) {
      setStill(true)
      return
    }
    let seconds = 0
    let last = 0
    let frame = 0
    let fitting = 0
    let inView = false
    const step = (now: number) => {
      frame = requestAnimationFrame(step)
      if (now - last < FRAME_MS) return
      seconds += Math.min(now - last, LONGEST_STEP_MS) / 1000
      last = now
      motion?.draw(seconds)
    }
    const run = () => {
      cancelAnimationFrame(frame)
      if (motion && inView) frame = requestAnimationFrame(step)
    }
    const fit = () => {
      const shape = measureWaves(canvas, place)
      if (!shape) return
      if (motion) {
        motion.resize(shape)
        motion.draw(seconds)
      } else drawStill(canvas, shape)
    }
    // Runs at first, on resizing and once the fonts have moved the words
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(fitting)
      fitting = requestAnimationFrame(fit)
    })
    sizes.observe(box)
    for (const part of box.querySelectorAll('.pq-intro')) sizes.observe(part)
    const view = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      run()
    })
    view.observe(canvas)
    const lost = () => setStill(true)
    canvas.addEventListener('webglcontextlost', lost)
    return () => {
      sizes.disconnect()
      view.disconnect()
      canvas.removeEventListener('webglcontextlost', lost)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(fitting)
      motion?.stop()
    }
  }, [place, still])

  // A canvas keeps its first kind of drawing for good, so each kind has its own
  return (
    <canvas key={still ? 'still' : 'moving'} ref={ref} className="pq-waves" aria-hidden="true" />
  )
}
