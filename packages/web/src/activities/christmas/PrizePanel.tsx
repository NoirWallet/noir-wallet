import { useState } from 'react'
import type { ChristmasCampaignMock, ChristmasPrizeBadgeTone, ChristmasPrizeTier } from './mock'

const DRAWS_FORMAT = new Intl.NumberFormat('en-US')

const BADGE_TONE: Record<ChristmasPrizeBadgeTone, string> = {
  gold: 'bg-[#fc0] text-black',
  green: 'bg-[#00885a] text-white',
  gray: 'bg-[#616161] text-white'
}

export function PrizePanel({
  campaign,
  onOpenRules
}: {
  readonly campaign: ChristmasCampaignMock
  readonly onOpenRules: () => void
}) {
  const [openTierId, setOpenTierId] = useState<ChristmasPrizeTier['id'] | null>(null)

  function closeTier(id: ChristmasPrizeTier['id']) {
    setOpenTierId(current => (current === id ? null : current))
  }

  return (
    <aside
      className="relative isolate min-h-[350px] overflow-visible rounded-[20px] p-[30px] max-[759px]:p-5"
      aria-label="Prize pool"
    >
      <img
        className="absolute inset-0 -z-10 size-full rounded-[20px] object-cover"
        src="/activities/christmas/prize-panel.png"
        alt=""
      />
      <div className="flex items-center justify-between gap-3 max-[1100px]:flex-wrap">
        <div className="flex gap-2 max-[759px]:flex-wrap">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-[36px] bg-[#00d18a33] px-2.5 text-sm leading-[1.5] text-white">
            <img src="/activities/christmas/active-dot.svg" width={5} height={5} alt="" />
            {campaign.statusLabel}
          </span>
          <span className="inline-flex h-6 items-center gap-1.5 rounded-[36px] bg-[#7b7b7b33] px-2.5 text-sm font-light leading-[1.5] text-[#d9d9d9]">
            Ends in {campaign.endsInDays} Days
          </span>
        </div>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent font-[inherit] text-sm font-medium text-[#00d18a] max-[759px]:flex-wrap"
          onClick={onOpenRules}
        >
          How it works & rules
          <img src="/activities/christmas/rules-arrow.svg" width={14} height={14} alt="" />
        </button>
      </div>
      <p className="!mt-9 text-sm font-light leading-[1.5] text-[#d9d9d9]">Draws so far</p>
      <p className="!mt-2 font-['Doto',ui-monospace,monospace] text-[56px] font-extrabold leading-[1.2] uppercase">
        {DRAWS_FORMAT.format(campaign.drawsSoFar)}
      </p>
      <ul className="!mt-7 flex !list-none justify-between gap-2 !p-0 max-[1100px]:flex-wrap">
        {campaign.prizeTiers.map(tier => {
          const oddsOpen = openTierId === tier.id
          return (
            <li
              key={tier.id}
              className="group relative flex min-w-0 flex-1 flex-col items-center outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#00d18a] max-[1100px]:flex-[1_1_88px]"
              tabIndex={0}
              aria-label={`${tier.amountLabel}, odds per draw ${tier.oddsPercent}`}
              onMouseEnter={() => setOpenTierId(tier.id)}
              onMouseLeave={() => closeTier(tier.id)}
              onFocus={() => setOpenTierId(tier.id)}
              onBlur={() => closeTier(tier.id)}
            >
              <div className="relative grid min-h-[42px] cursor-pointer items-end justify-items-center">
                <img className="h-auto w-auto" src={tier.iconSrc} alt="" />
                <span
                  className={`absolute -top-2 -right-2.5 inline-flex h-4 min-w-5 items-center justify-center rounded-[6px] border border-[#16161d] px-1 text-[11px] font-medium leading-[1.2] ${BADGE_TONE[tier.badgeTone]}`}
                >
                  {tier.remainingLabel}
                </span>
              </div>
              <p className="!mt-2 text-center text-[13px] font-medium leading-[1.2] whitespace-nowrap">
                {tier.amountLabel}
              </p>
              {oddsOpen ? (
                <div
                  className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-[2] h-[39px] w-[181px] -translate-x-1/2 group-first:left-0 group-first:translate-x-0 group-last:right-0 group-last:left-auto group-last:translate-x-0"
                  role="tooltip"
                >
                  <img
                    className="h-[39px] w-[181px] max-w-none"
                    src="/activities/christmas/odds-tip.svg"
                    alt=""
                  />
                  <p className="absolute inset-0 flex items-center px-3 font-[Inter,system-ui,sans-serif] text-sm whitespace-nowrap text-[#9f9f9f]">
                    Odds per draw: <span className="text-white">{tier.oddsPercent}</span>
                  </p>
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    </aside>
  )
}
