import { useState } from 'react'
import type { ScratchWinner } from './api'
import { WinnersMarquee } from './WinnersMarquee'
import {
  CAMPAIGN_LOAD_ERROR,
  CAMPAIGN_MISSING,
  campaignStatusLabel,
  campaignTimeLabel,
  drawsSoFar,
  prizeTiersView,
  winnerChipView,
  type CampaignLoad,
  type ChristmasPrizeBadgeTone,
  type ChristmasPrizeIconSize,
  type ChristmasPrizeTierView
} from './view'

const DRAWS_FORMAT = new Intl.NumberFormat('en-US')

const BADGE_TONE: Record<ChristmasPrizeBadgeTone, string> = {
  gold: 'bg-[#fc0] text-black',
  green: 'bg-[#00885a] text-white',
  gray: 'bg-[#616161] text-white'
}

const GIFT_SIZE: Record<ChristmasPrizeIconSize, string> = {
  lg: 'h-[41px] w-[49px]',
  md: 'h-[39px] w-[47px]',
  sm: 'h-[30px] w-[36px]'
}

const OPEN_GIFT_SIZE: Record<ChristmasPrizeIconSize, string> = {
  lg: 'h-[54px] w-[55px]',
  md: 'h-[52px] w-[53px]',
  sm: 'h-[39px] w-[40px]'
}

const WON_SIZE: Record<ChristmasPrizeIconSize, string> = {
  lg: 'text-[12px]',
  md: 'text-[10px]',
  sm: 'text-[9px]'
}

const SKELETON = 'block animate-shield-sk bg-white/12 motion-reduce:animate-none'

export function PrizePanel({
  load,
  now,
  winners,
  onOpenRules
}: {
  readonly load: CampaignLoad
  readonly now: number
  readonly winners: readonly ScratchWinner[]
  readonly onOpenRules: () => void
}) {
  const [openTierId, setOpenTierId] = useState<string | null>(null)
  const campaign = load.phase === 'ready' ? load.campaign : null
  const tiers = campaign ? prizeTiersView(campaign) : []
  const chips = winners.map(winnerChipView)

  function closeTier(id: string) {
    setOpenTierId(current => (current === id ? null : current))
  }

  return (
    <aside
      className={`relative isolate overflow-visible rounded-[20px] bg-[#16161d] p-[30px] px-[26px] max-[759px]:p-5 ${chips.length > 0 ? 'min-h-[422px]' : 'min-h-[350px]'}`}
      aria-label="Prize pool"
      aria-busy={load.phase === 'loading'}
    >
      <div className="flex items-center justify-between gap-3 max-[1100px]:flex-wrap">
        <div className="flex gap-2 max-[759px]:flex-wrap">
          {load.phase === 'loading' ? (
            <>
              <span className={`${SKELETON} h-6 w-[88px] rounded-[36px]`} />
              <span className={`${SKELETON} h-6 w-[120px] rounded-[36px]`} />
            </>
          ) : campaign ? (
            <>
              <span className="inline-flex h-6 items-center gap-1.5 rounded-[36px] bg-[#00d18a33] px-2.5 text-sm leading-[1.5] text-white">
                <span className="size-[5px] rounded-full bg-[#00d18a]" aria-hidden="true" />
                {campaignStatusLabel(campaign.status)}
              </span>
              <span className="inline-flex h-6 items-center gap-1.5 rounded-[36px] bg-[#7b7b7b33] px-2.5 text-sm font-light leading-[1.5] text-[#d9d9d9]">
                {campaignTimeLabel(campaign, now)}
              </span>
            </>
          ) : (
            <span className="inline-flex h-6 items-center rounded-[36px] bg-[#7b7b7b33] px-2.5 text-sm font-light leading-[1.5] text-[#d9d9d9]">
              {load.phase === 'error' ? CAMPAIGN_LOAD_ERROR : CAMPAIGN_MISSING}
            </span>
          )}
        </div>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent font-[inherit] text-sm font-medium text-[#00d18a] max-[759px]:flex-wrap"
          onClick={onOpenRules}
        >
          How It Works
          <img src="/activities/christmas/rules-arrow.svg" width={14} height={14} alt="" />
        </button>
      </div>
      <p className="!mt-9 text-sm font-light leading-[1.5] text-[#d9d9d9]">Total Scratches</p>
      {load.phase === 'loading' ? (
        <span className={`${SKELETON} !mt-2 h-[56px] w-[160px] rounded-lg`} />
      ) : (
        <p className="!mt-2 font-['Doto',ui-monospace,monospace] text-[56px] font-extrabold leading-[1.2] uppercase">
          {campaign ? DRAWS_FORMAT.format(drawsSoFar(campaign)) : '—'}
        </p>
      )}
      <p className="!mt-7 text-sm font-light leading-[1.5] text-[#d9d9d9]">Prize Breakdown</p>
      <ul className="!mt-3 flex !list-none justify-between items-end gap-2 !p-0 max-[1100px]:flex-wrap">
        {load.phase === 'loading'
          ? [0, 1, 2, 3, 4].map(index => (
              <li key={index} className="flex min-w-0 flex-1 flex-col items-center">
                <span className={`${SKELETON} h-[41px] w-[49px] rounded-lg`} />
                <span className={`${SKELETON} !mt-2 h-4 w-16 rounded`} />
              </li>
            ))
          : tiers.map(tier => (
              <PrizeTier
                key={tier.id}
                tier={tier}
                oddsOpen={openTierId === tier.id}
                onOpen={() => setOpenTierId(tier.id)}
                onClose={() => closeTier(tier.id)}
              />
            ))}
      </ul>
      {chips.length > 0 ? (
        <section
          className="animate-shield-fade motion-reduce:animate-none"
          aria-label="Recent winners"
        >
          <div className="mt-6 h-px w-full bg-white/10" />
          <p className="!mt-5 text-sm font-light leading-[1.5] text-[#d9d9d9]">Won so far</p>
          <ul className="sr-only">
            {chips.map(chip => (
              <li key={chip.id}>{chip.label}</li>
            ))}
          </ul>
          <div aria-hidden="true">
            <WinnersMarquee winners={chips} />
          </div>
        </section>
      ) : null}
    </aside>
  )
}

function PrizeTier({
  tier,
  oddsOpen,
  onOpen,
  onClose
}: {
  readonly tier: ChristmasPrizeTierView
  readonly oddsOpen: boolean
  readonly onOpen: () => void
  readonly onClose: () => void
}) {
  return (
    <li
      className="group relative flex min-w-0 flex-1 flex-col items-center outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#00d18a] max-[1100px]:flex-[1_1_88px]"
      tabIndex={0}
      aria-label={
        tier.won
          ? `${tier.amountLabel}, won, odds per scratch ${tier.oddsPercent}`
          : `${tier.amountLabel}, ${tier.remainingLabel} left, odds per scratch ${tier.oddsPercent}`
      }
      onMouseEnter={onOpen}
      onMouseLeave={onClose}
      onFocus={onOpen}
      onBlur={onClose}
    >
      <div className="relative grid min-h-[42px] cursor-pointer items-end justify-items-center">
        {tier.won ? (
          <>
            <img
              className={OPEN_GIFT_SIZE[tier.iconSize]}
              src="/activities/christmas/gift-open.svg"
              alt=""
            />
            <span
              className={`pointer-events-none absolute left-[36%] top-[68%] -translate-x-1/2 -translate-y-1/2 font-medium leading-[1.2] text-white opacity-60 ${WON_SIZE[tier.iconSize]}`}
            >
              WON
            </span>
          </>
        ) : (
          <>
            <img className={GIFT_SIZE[tier.iconSize]} src="/activities/christmas/gift.svg" alt="" />
            <span
              className={`absolute -top-2 -right-2.5 inline-flex h-4 min-w-5 items-center justify-center rounded-[6px] border border-[#16161d] px-1 text-[11px] font-medium leading-[1.2] ${BADGE_TONE[tier.badgeTone]}`}
            >
              {tier.remainingLabel}
            </span>
          </>
        )}
      </div>
      <p
        className={`!mt-2 text-center text-[13px] font-medium leading-[1.2] whitespace-nowrap ${tier.won ? 'opacity-60' : ''}`}
      >
        {tier.amountLabel}
      </p>
      {oddsOpen ? (
        <div
          className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-[2] flex h-[39px] w-max -translate-x-1/2 items-center rounded-[10px] border border-white/10 bg-[#12121c] px-3 group-first:left-0 group-first:translate-x-0 group-last:right-0 group-last:left-auto group-last:translate-x-0"
          role="tooltip"
        >
          <p className="font-[Inter,system-ui,sans-serif] text-sm whitespace-nowrap text-[#9f9f9f]">
            Odds per scratch: <span className="text-white">{tier.oddsPercent}</span>
          </p>
        </div>
      ) : null}
    </li>
  )
}
