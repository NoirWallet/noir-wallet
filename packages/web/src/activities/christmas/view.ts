import type {
  CampaignStatus,
  PayoutStatus,
  ScratchCampaign,
  ScratchCode,
  ScratchPrize,
  ScratchWinner
} from './api'

export const CAMPAIGN_POLL_INTERVAL_MS = 60_000
export const WINNERS_POLL_INTERVAL_MS = 30_000
export const CODES_POLL_INTERVAL_MS = 60_000
export const PAYOUT_POLL_INTERVAL_MS = 10_000
export const UNLOCK_BONUS_POLL_INTERVAL_MS = 2_000
export const UNLOCK_BONUS_POLL_LIMIT = 10
export const UNLOCK_AFTER_POST_DELAY_MS = 3_000

export const DEFAULT_CAMPAIGN_NAME = 'Shield & Scratch'
export const DEFAULT_UNIT_USD = '44'
export const DEFAULT_GRAND_BNB = '2'
export const CAMPAIGN_LOAD_ERROR = 'The campaign could not be loaded.'
export const CAMPAIGN_MISSING = 'No campaign is available right now.'
export const BONUS_REFRESH_HINT = 'Your bonus code may take a moment. Refresh to check.'

export type CampaignLoad =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly campaign: ScratchCampaign }
  | { readonly phase: 'missing' }
  | { readonly phase: 'error' }

export type ChristmasPrizeTone = 'gold' | 'green' | 'gray'
export type ChristmasPrizeBadgeTone = ChristmasPrizeTone
export type ChristmasWinnerTone = ChristmasPrizeTone
export type ChristmasPrizeIconSize = 'lg' | 'md' | 'sm'

const PRIZE_STYLE: Record<string, { readonly tone: ChristmasPrizeTone; readonly emoji: string }> = {
  GRAND: { tone: 'gold', emoji: '🎰' },
  SECOND: { tone: 'green', emoji: '💎' },
  THIRD: { tone: 'green', emoji: '💎' }
}

const DEFAULT_PRIZE_STYLE = { tone: 'gray', emoji: '🍀' } as const

export function prizeStyle(tier: string): {
  readonly tone: ChristmasPrizeTone
  readonly emoji: string
} {
  return PRIZE_STYLE[tier] ?? DEFAULT_PRIZE_STYLE
}

export interface ChristmasPrizeTierView {
  readonly id: string
  readonly amountLabel: string
  readonly remainingLabel: string
  readonly won: boolean
  readonly badgeTone: ChristmasPrizeBadgeTone
  readonly iconSize: ChristmasPrizeIconSize
  readonly oddsPercent: string
}

export type ScratchCardFace =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'lose' }
  | {
      readonly kind: 'win'
      readonly amountLabel: string
      readonly payout: PayoutStatus
      readonly txHash: string | null
    }
  | { readonly kind: 'expired' }

const DAY_MS = 86_400_000
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
})

export function campaignStatusLabel(status: CampaignStatus): string {
  switch (status) {
    case 'UPCOMING':
      return 'Not started'
    case 'ACTIVE':
      return 'Active'
    case 'ENDED':
      return 'Ended'
  }
}

export function campaignTimeLabel(campaign: ScratchCampaign, nowMs: number): string {
  if (campaign.status === 'ENDED') return 'Ended'
  if (campaign.status === 'UPCOMING') {
    return `Starts in ${daysUntil(campaign.start_time, nowMs)} Days`
  }
  return `Ends in ${daysUntil(campaign.end_time, nowMs)} Days`
}

export function daysUntil(unixSeconds: number, nowMs: number): number {
  const remaining = unixSeconds * 1000 - nowMs
  if (remaining <= 0) return 0
  return Math.ceil(remaining / DAY_MS)
}

export function drawsSoFar(campaign: ScratchCampaign): number {
  return campaign.total_codes
}

export interface ChristmasWinnerChipView {
  readonly id: string
  readonly emoji: string
  readonly address: string
  readonly amountLabel: string
  readonly tone: ChristmasWinnerTone
  readonly label: string
}

export function winnerChipView(winner: ScratchWinner): ChristmasWinnerChipView {
  const { tone, emoji } = prizeStyle(winner.prize_tier)
  const amountLabel = `${winner.reward_amount} BNB`
  return {
    id: `${winner.wallet_address}-${winner.prize_tier}-${winner.scratched_at}-${winner.reward_amount}`,
    emoji,
    address: winner.wallet_address,
    amountLabel,
    tone,
    label: `${winner.wallet_address} won ${amountLabel}`
  }
}

export function winnersSignature(list: readonly ScratchWinner[]): string {
  return list
    .map(
      winner =>
        `${winner.wallet_address}:${winner.prize_tier}:${winner.reward_amount}:${winner.scratched_at}:${winner.payout_status}`
    )
    .join('|')
}

export function oddsPercent(slots: number, denom: number): string {
  if (denom <= 0) return '0%'
  const percent = (slots / denom) * 100
  const text = percent.toFixed(6).replace(/\.?0+$/, '')
  return `${text}%`
}

export function grandPrizeAmount(campaign: ScratchCampaign): string {
  const grand = campaign.prizes.find(prize => prize.tier === 'GRAND')
  if (grand) return grand.amount
  let best = campaign.prizes[0]
  for (const prize of campaign.prizes) {
    if (Number(prize.amount) > Number(best?.amount ?? '0')) best = prize
  }
  return best?.amount ?? DEFAULT_GRAND_BNB
}

export function prizeTiersView(campaign: ScratchCampaign): readonly ChristmasPrizeTierView[] {
  const highest = grandPrizeAmount(campaign)
  return campaign.prizes.map((prize, index) => prizeTierView(prize, index, highest, campaign.denom))
}

export const POST_PAGE_WARNING = "⚠️ Don't add your wallet address or a screenshot of your balance."

export function postText(campaign: ScratchCampaign | null): string {
  const unit = campaign?.unit_usd ?? DEFAULT_UNIT_USD
  const grand = campaign ? grandPrizeAmount(campaign) : DEFAULT_GRAND_BNB
  return `I shielded with @noir_wallet and unlocked my scratch codes 🛡️
Every $${unit} shielded in one transaction = 1 code. Each code can win up to ${grand} BNB.
Check if you already have free codes: zknoir.com/campaign/christmas`
}

export function postPreviewText(campaign: ScratchCampaign | null): string {
  return `${postText(campaign)}\n${POST_PAGE_WARNING}`
}

export function heroCopy(campaign: ScratchCampaign | null): {
  readonly name: string
  readonly unitUsd: string
  readonly grandBnb: string
} {
  if (campaign === null) {
    return { name: DEFAULT_CAMPAIGN_NAME, unitUsd: DEFAULT_UNIT_USD, grandBnb: DEFAULT_GRAND_BNB }
  }
  return {
    name: campaign.name,
    unitUsd: campaign.unit_usd,
    grandBnb: grandPrizeAmount(campaign)
  }
}

export function rulesSections(campaign: ScratchCampaign | null): readonly {
  readonly title: string
  readonly items: readonly string[]
}[] {
  const unit = campaign?.unit_usd ?? DEFAULT_UNIT_USD
  const endLabel = campaign ? DATE_FORMAT.format(new Date(campaign.end_time * 1000)) : null
  return [
    {
      title: 'How to Join',
      items: [
        'Connect your Noir Wallet on this page.',
        'See the codes from your past verified shields.',
        'Share the ready-made post to unlock them (+1 bonus).',
        'Scratch each code, or submit all at once.',
        `Every further $${unit} shielded in one transaction adds a code.`
      ]
    },
    {
      title: 'Eligibility',
      items: [
        `Every full $${unit} in a single shield earns one code; leftovers don't carry over.`,
        'Each code works once, only for the wallet that earned it.',
        "Shielding, unshielding, and re-shielding the same funds doesn't earn new codes.",
        'Dollar value is fixed at the time of each shield.'
      ]
    },
    {
      title: 'Privacy & Security',
      items: [
        'Your post never reveals your wallet address or balance.',
        'Noir never asks for your seed phrase or private key.',
        'We never DM you first, and never ask you to "claim" via Telegram or a link.'
      ]
    },
    {
      title: 'Disclaimer',
      items: [
        endLabel
          ? `Codes expire when the campaign ends on ${endLabel}, or earlier if the pool runs out.`
          : 'Codes expire when the campaign ends, or earlier if the pool runs out.',
        'Odds and the total prize pool are published above.',
        'Random prizes tied to deposits may fall under lottery rules in some countries.'
      ]
    }
  ]
}

export function codesFromShieldUsd(unitUsd: string, toleranceUsd: string): number {
  const unit = Number(unitUsd)
  const tolerance = Number(toleranceUsd)
  if (!Number.isFinite(unit) || unit <= 0 || !Number.isFinite(tolerance)) return 1
  return Math.floor((unit + tolerance) / unit)
}

export function scratchedAtLabel(scratchedAt: number): string {
  return DATE_FORMAT.format(new Date(scratchedAt))
}

export function scratchCardFace(code: ScratchCode): ScratchCardFace {
  if (code.status === 'EXPIRED') return { kind: 'expired' }
  if (code.status !== 'SCRATCHED') return { kind: 'hidden' }
  if (!('reward_amount' in code)) return { kind: 'lose' }
  return {
    kind: 'win',
    amountLabel: `${code.reward_amount} BNB`,
    payout: code.payout_status,
    txHash: code.tx_hash ?? null
  }
}

export function payoutCopy(payout: PayoutStatus): string {
  switch (payout) {
    case 'PENDING':
    case 'SENDING':
      return 'Sending prize…'
    case 'SUCCESS':
      return 'Sent to your Noir Wallet'
    case 'FAILED':
      return 'Payout failed. Contact support.'
  }
}

export function bscScanTxUrl(txHash: string): string {
  return `https://bscscan.com/tx/${txHash}`
}

export function codeIsWin(code: ScratchCode): boolean {
  return code.status === 'SCRATCHED' && 'reward_amount' in code
}

export function codeNeedsPayoutPoll(code: ScratchCode): boolean {
  return (
    code.status === 'SCRATCHED' &&
    'payout_status' in code &&
    (code.payout_status === 'PENDING' || code.payout_status === 'SENDING')
  )
}

export function campaignActionsOpen(load: CampaignLoad): boolean {
  return load.phase === 'ready' && load.campaign.status === 'ACTIVE'
}

function prizeTierView(
  prize: ScratchPrize,
  index: number,
  highestAmount: string,
  denom: number
): ChristmasPrizeTierView {
  const highest = prize.amount === highestAmount
  const remaining = Math.max(0, prize.max_winners - prize.revealed_count)
  return {
    id: prize.tier,
    amountLabel: highest ? `Up to ${prize.amount} BNB` : `${prize.amount} BNB`,
    remainingLabel: `x${remaining}`,
    won: remaining < 1,
    badgeTone: prizeStyle(prize.tier).tone,
    iconSize: index === 0 ? 'lg' : index === 1 ? 'md' : 'sm',
    oddsPercent: oddsPercent(prize.slots, denom)
  }
}
