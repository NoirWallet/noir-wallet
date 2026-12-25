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
export const BONUS_REFRESH_HINT = 'Your bonus scratch card may take a moment. Refresh to check.'
export const DEFAULT_CAMPAIGN_END_UTC = 'January 8, 2027, at 12:00 PM UTC'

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
  SECOND: { tone: 'green', emoji: '💎' }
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
  | { readonly kind: 'ready' }
  | { readonly kind: 'lose' }
  | {
      readonly kind: 'win'
      readonly amountLabel: string
      readonly payout: PayoutStatus
      readonly txHash: string | null
    }
  | { readonly kind: 'expired' }

export interface RulesTextPart {
  readonly text: string
  readonly bold?: boolean
}

export interface RulesItem {
  readonly lead?: string
  readonly text: string | readonly RulesTextPart[]
}

export interface RulesSection {
  readonly title: string
  readonly items: readonly RulesItem[]
}

export interface RulesContent {
  readonly intro: readonly (readonly RulesTextPart[])[]
  readonly sections: readonly RulesSection[]
}

const DAY_MS = 86_400_000
const SCRATCHED_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric'
})
const SCRATCHED_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
})
const CAMPAIGN_END_UTC_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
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
    return `Starts in ${daysUntil(campaign.start_time, nowMs)} days`
  }
  return `Ends in ${daysUntil(campaign.end_time, nowMs)} days`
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
  return campaign.prizes.map((prize, index) => prizeTierView(prize, index, campaign.denom))
}

export const POST_PAGE_WARNING = "⚠️ Don't add your wallet address or a screenshot of your balance."

export function postText(campaign: ScratchCampaign | null): string {
  const unit = campaign?.unit_usd ?? DEFAULT_UNIT_USD
  const grand = campaign ? grandPrizeAmount(campaign) : DEFAULT_GRAND_BNB
  return `I shielded with @noir_wallet and unlocked my scratch cards 🛡️
Every $${unit} shielded in one transaction = 1 scratch card. Each card can win up to ${grand} BNB.
Check if you already have free scratch cards: zknoir.com/campaign/christmas`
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

export function campaignEndUtcLabel(campaign: ScratchCampaign | null): string {
  if (campaign === null) return DEFAULT_CAMPAIGN_END_UTC
  return formatUtcDateTime(campaign.end_time)
}

export function rulesContent(campaign: ScratchCampaign | null): RulesContent {
  const unit = campaign?.unit_usd ?? DEFAULT_UNIT_USD
  const grand = campaign ? grandPrizeAmount(campaign) : DEFAULT_GRAND_BNB
  const grandLabel = `${grand} BNB`
  const endLabel = campaignEndUtcLabel(campaign)
  return {
    intro: [
      [
        {
          text: 'Only shields from public EVM addresses through Noir Wallet qualify for this campaign.',
          bold: true
        },
        {
          text: ' Shields from non-EVM networks and third-party shielding services are not eligible.'
        }
      ],
      [
        {
          text: `Earn one scratch card for every $${unit} shielded in a single transaction, with a chance to win up to `
        },
        { text: grandLabel, bold: true },
        { text: '. Your shielded funds remain under your control.' }
      ]
    ],
    sections: [
      {
        title: 'How to Join',
        items: [
          { lead: 'Connect.', text: 'Connect your Noir Wallet on this page.' },
          {
            lead: 'Check your cards.',
            text: 'See how many scratch cards you’ve earned from past eligible EVM shields.'
          },
          {
            lead: 'Share to unlock.',
            text: 'Share the pre-written post on X to unlock your scratch cards and receive one bonus card.'
          },
          {
            lead: 'Scratch & win.',
            text: [
              {
                text: 'Scratch your cards one by one or all at once for a chance to win up to '
              },
              { text: grandLabel, bold: true },
              { text: '.' }
            ]
          },
          {
            lead: 'Shield more.',
            text: `Earn additional scratch cards for every $${unit} shielded in a single eligible transaction.`
          }
        ]
      },
      {
        title: 'Eligibility',
        items: [
          {
            lead: 'EVM only.',
            text: 'Only shielding transactions initiated from public EVM addresses through Noir Wallet qualify.'
          },
          {
            lead: `$${unit} per card.`,
            text: `Every full $${unit} shielded in a single transaction earns one scratch card. Remaining amounts do not carry over to future transactions.`
          },
          {
            lead: 'Past shields count.',
            text: 'Previously verified eligible EVM shields also qualify.'
          },
          {
            lead: 'One-time bonus.',
            text: 'Each X account can earn only one bonus scratch card during the campaign.'
          },
          {
            lead: 'Single use.',
            text: 'Each scratch card can be used only once and only by the wallet that earned it.'
          },
          {
            lead: 'No recycling.',
            text: 'Unshielding and re-shielding the same funds does not earn additional scratch cards.'
          },
          {
            lead: 'USD valuation.',
            text: 'The USD value of each transaction is determined at the time of shielding.'
          }
        ]
      },
      {
        title: 'Prizes & Rewards',
        items: [
          {
            text: [
              { text: 'Each scratch card gives you a chance to win up to ' },
              { text: grandLabel, bold: true },
              { text: '.' }
            ]
          },
          { text: 'Prizes are randomly awarded according to the published odds.' },
          { text: 'Not every scratch card wins a prize.' },
          { text: 'Prizes are sent directly to your Noir Wallet in BNB.' },
          {
            text: 'Your shielded funds remain under your control. Standard transaction and network fees apply.'
          }
        ]
      },
      {
        title: 'Privacy & Security',
        items: [
          {
            text: 'Your shared post never reveals your wallet address, balance, or transaction details.'
          },
          { text: 'Noir Wallet will never ask for your seed phrase or private key.' },
          {
            text: 'We will never DM you first or ask you to claim rewards through Telegram or external links.'
          },
          { text: 'No additional payment is required to claim your prize.' }
        ]
      },
      {
        title: 'Disclaimer',
        items: [
          {
            text: [
              { text: 'The campaign ends on ' },
              { text: endLabel, bold: true },
              { text: ', or earlier if the prize pool is exhausted.' }
            ]
          },
          { text: 'All unused scratch cards expire when the campaign ends.' },
          {
            text: 'Prize amounts, winning odds, and the total prize pool are displayed on the campaign page.'
          },
          {
            text: 'Participation is subject to applicable local laws and regulations. Void where prohibited.'
          }
        ]
      }
    ]
  }
}

export function codesFromShieldUsd(unitUsd: string, toleranceUsd: string): number {
  const unit = Number(unitUsd)
  const tolerance = Number(toleranceUsd)
  if (!Number.isFinite(unit) || unit <= 0 || !Number.isFinite(tolerance)) return 1
  return Math.floor((unit + tolerance) / unit)
}

export function scratchedAtLabel(scratchedAt: number): string {
  const date = new Date(scratchedAt)
  return `${SCRATCHED_DATE_FORMAT.format(date)} · ${formatClockTime(date)}`
}

export function scratchCardFace(code: ScratchCode): ScratchCardFace {
  if (code.status === 'EXPIRED') return { kind: 'expired' }
  if (code.status !== 'SCRATCHED') return { kind: 'ready' }
  if (!('reward_amount' in code)) return { kind: 'lose' }
  return {
    kind: 'win',
    amountLabel: `${code.reward_amount} BNB`,
    payout: code.payout_status,
    txHash: code.tx_hash ?? null
  }
}

export function scratchCardBadgeLabel(code: ScratchCode, revealed: boolean): string {
  if (code.status === 'EXPIRED') return 'Expired'
  if (!revealed || code.status !== 'SCRATCHED') return 'Ready to Scratch'
  return codeIsWin(code) ? '🎉 You Won!' : 'No Win'
}

export function scratchCardHint(face: ScratchCardFace): string | null {
  switch (face.kind) {
    case 'ready':
      return 'Scratch to reveal your prize'
    case 'lose':
      return 'Better luck next time!'
    case 'expired':
      return 'This scratch card has expired.'
    case 'win':
      return payoutCopy(face.payout)
  }
}

export function payoutCopy(payout: PayoutStatus): string {
  switch (payout) {
    case 'PENDING':
    case 'SENDING':
      return 'Sending your reward...'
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

function prizeTierView(prize: ScratchPrize, index: number, denom: number): ChristmasPrizeTierView {
  const remaining = Math.max(0, prize.max_winners - prize.revealed_count)
  return {
    id: prize.tier,
    amountLabel: `${prize.amount} BNB`,
    remainingLabel: `x${remaining}`,
    won: remaining < 1,
    badgeTone: prizeStyle(prize.tier).tone,
    iconSize: index === 0 ? 'lg' : index === 1 ? 'md' : 'sm',
    oddsPercent: oddsPercent(prize.slots, denom)
  }
}

function formatUtcDateTime(unixSeconds: number): string {
  const parts = CAMPAIGN_END_UTC_FORMAT.formatToParts(new Date(unixSeconds * 1000))
  return `${partValue(parts, 'month')} ${partValue(parts, 'day')}, ${partValue(parts, 'year')}, at ${partValue(parts, 'hour')}:${partValue(parts, 'minute')} ${partValue(parts, 'dayPeriod')} UTC`
}

function formatClockTime(date: Date): string {
  const parts = SCRATCHED_TIME_FORMAT.formatToParts(date)
  return `${partValue(parts, 'hour')}:${partValue(parts, 'minute')} ${partValue(parts, 'dayPeriod')}`
}

function partValue(
  parts: readonly Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes
): string {
  return parts.find(part => part.type === type)?.value ?? ''
}
