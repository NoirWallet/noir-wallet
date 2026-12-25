import { useLayoutEffect, useRef, useState } from 'react'
import type { ChristmasWinnerChipView, ChristmasWinnerTone } from './view'

const CHIP_TONE: Record<ChristmasWinnerTone, string> = {
  gold: 'border-[#f7b900] bg-[#f7b9001a]',
  green: 'border-[#00d18a] bg-[#00d18a1a]',
  gray: 'border-[#ffffff33] bg-[#ffffff1a]'
}

const AMOUNT_TONE: Record<ChristmasWinnerTone, string> = {
  gold: 'text-[#fc0]',
  green: 'text-[#00d18a]',
  gray: 'text-white'
}

const MARQUEE_SPEED_PX_PER_S = 40

export function WinnersMarquee({
  winners
}: {
  readonly winners: readonly ChristmasWinnerChipView[]
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef<HTMLDivElement>(null)
  const [copies, setCopies] = useState(1)
  const [durationSec, setDurationSec] = useState(20)
  const sequence = repeatChips(winners, copies)

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const copy = copyRef.current
    if (!viewport || !copy) return

    const measure = () => {
      const viewWidth = viewport.clientWidth
      const copyWidth = copy.scrollWidth
      if (viewWidth <= 0 || copyWidth <= 0) return
      const nextCopies = Math.max(1, Math.ceil(viewWidth / (copyWidth / copies)))
      if (nextCopies !== copies) {
        setCopies(nextCopies)
        return
      }
      setDurationSec(Math.max(8, copyWidth / MARQUEE_SPEED_PX_PER_S))
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(copy)
    return () => observer.disconnect()
  }, [winners, copies])

  return (
    <div
      ref={viewportRef}
      className="relative mt-2.5 h-7 overflow-hidden motion-reduce:overflow-x-auto"
    >
      <div
        className="flex w-max animate-christmas-marquee motion-reduce:animate-none"
        style={{ animationDuration: `${durationSec}s` }}
      >
        <div ref={copyRef} className="flex gap-2.5 pr-2.5">
          {sequence.map((chip, index) => (
            <WinnerChip key={`${chip.id}-${index}`} chip={chip} />
          ))}
        </div>
        <div className="flex gap-2.5 pr-2.5 motion-reduce:hidden" aria-hidden="true">
          {sequence.map((chip, index) => (
            <WinnerChip key={`loop-${chip.id}-${index}`} chip={chip} />
          ))}
        </div>
      </div>
      <div
        className="pointer-events-none absolute inset-y-0 left-0 z-[1] w-7 bg-gradient-to-r from-[#16161d] to-transparent motion-reduce:hidden"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-y-0 right-0 z-[1] w-7 bg-gradient-to-l from-[#16161d] to-transparent motion-reduce:hidden"
        aria-hidden="true"
      />
    </div>
  )
}

function WinnerChip({ chip }: { readonly chip: ChristmasWinnerChipView }) {
  return (
    <span
      className={`inline-flex h-7 shrink-0 items-center rounded-[20px] border px-2.5 text-[13px] leading-[1.2] whitespace-nowrap text-[#ffffff99] ${CHIP_TONE[chip.tone]}`}
    >
      <span>
        {chip.emoji} {chip.address} Won{' '}
      </span>
      <span className={`font-semibold ${AMOUNT_TONE[chip.tone]}`}>{chip.amountLabel}</span>
    </span>
  )
}

function repeatChips(
  winners: readonly ChristmasWinnerChipView[],
  copies: number
): readonly ChristmasWinnerChipView[] {
  if (winners.length === 0 || copies <= 1) return winners
  const sequence: ChristmasWinnerChipView[] = []
  for (let index = 0; index < copies; index += 1) sequence.push(...winners)
  return sequence
}
