export type ChristmasPrizeBadgeTone = 'gold' | 'green' | 'gray'

export type ChristmasPrizeIconSize = 'lg' | 'md' | 'sm'

export interface ChristmasPrizeTier {
  readonly id: 'jackpot' | 'prize-0.1' | 'prize-0.01' | 'prize-0.001' | 'prize-0.0001'
  readonly amountLabel: string
  readonly remaining: number
  readonly remainingLabel: string
  readonly badgeTone: ChristmasPrizeBadgeTone
  readonly iconSize: ChristmasPrizeIconSize
  readonly oddsPercent: string
}

export interface ChristmasCampaignMock {
  readonly name: 'Shield & Scratch'
  readonly statusLabel: 'Active'
  readonly endsInDays: number
  readonly drawsSoFar: number
  readonly prizeTiers: readonly ChristmasPrizeTier[]
}

export type ChristmasWalletUi =
  | { readonly status: 'phone' }
  | { readonly status: 'detecting' }
  | { readonly status: 'install' }
  | { readonly status: 'connect' }
  | { readonly status: 'connecting' }
  | { readonly status: 'connected'; readonly address: string; readonly accountLabel: string }

export type ScratchPrize =
  | { readonly kind: 'win'; readonly amountLabel: string }
  | { readonly kind: 'lose' }

export interface ScratchCard {
  readonly id: string
  readonly earnedAtLabel: string
  readonly prize: ScratchPrize
  readonly bonus: boolean
}

export type ScratchSession =
  | { readonly phase: 'hidden' }
  | {
      readonly phase: 'locked'
      readonly address: string
      readonly shieldedUsd: number
      readonly cards: readonly ScratchCard[]
    }
  | {
      readonly phase: 'unlocked'
      readonly address: string
      readonly cards: readonly ScratchCard[]
      readonly revealedIds: readonly string[]
    }

export const POST_TEXT = `I shielded with @noir_wallet and unlocked my scratch codes 🛡️
Every $44 shielded in one transaction = 1 code. Each code can win up to 2 BNB.
Check if you already have free codes: zknoir.com/campaign/christmas
⚠️ Don't add your wallet address or a screenshot of your balance.`

export const CHRISTMAS_CAMPAIGN: ChristmasCampaignMock = {
  name: 'Shield & Scratch',
  statusLabel: 'Active',
  endsInDays: 52,
  drawsSoFar: 1796,
  prizeTiers: [
    {
      id: 'jackpot',
      amountLabel: 'Up to 2 BNB',
      remaining: 1,
      remainingLabel: 'x1',
      badgeTone: 'gold',
      iconSize: 'lg',
      oddsPercent: '0.01%'
    },
    {
      id: 'prize-0.1',
      amountLabel: '0.1 BNB',
      remaining: 5,
      remainingLabel: 'x5',
      badgeTone: 'green',
      iconSize: 'md',
      oddsPercent: '0.05%'
    },
    {
      id: 'prize-0.01',
      amountLabel: '0.01 BNB',
      remaining: 30,
      remainingLabel: 'x30',
      badgeTone: 'green',
      iconSize: 'sm',
      oddsPercent: '0.30%'
    },
    {
      id: 'prize-0.001',
      amountLabel: '0.001 BNB',
      remaining: 225,
      remainingLabel: 'x225',
      badgeTone: 'gray',
      iconSize: 'sm',
      oddsPercent: '2.25%'
    },
    {
      id: 'prize-0.0001',
      amountLabel: '0.0001 BNB',
      remaining: 9738,
      remainingLabel: 'x9738',
      badgeTone: 'gray',
      iconSize: 'sm',
      oddsPercent: '97.39%'
    }
  ]
}

const EARNED_AT = 'Dec 4, 2026, 03:31 PM'
const SHIELDED_USD = 132

const LOCKED_CARDS: readonly ScratchCard[] = [
  {
    id: 'shield-1',
    earnedAtLabel: EARNED_AT,
    prize: { kind: 'win', amountLabel: '0.1 BNB' },
    bonus: false
  },
  {
    id: 'shield-2',
    earnedAtLabel: EARNED_AT,
    prize: { kind: 'win', amountLabel: '0.01 BNB' },
    bonus: false
  },
  {
    id: 'shield-3',
    earnedAtLabel: EARNED_AT,
    prize: { kind: 'lose' },
    bonus: false
  }
]

const BONUS_CARD: ScratchCard = {
  id: 'bonus-1',
  earnedAtLabel: EARNED_AT,
  prize: { kind: 'win', amountLabel: '0.0001 BNB' },
  bonus: true
}

export function loadChristmasCampaign(): ChristmasCampaignMock {
  return {
    ...CHRISTMAS_CAMPAIGN,
    prizeTiers: CHRISTMAS_CAMPAIGN.prizeTiers.map(tier => ({ ...tier }))
  }
}

export function mockLockedSession(address: string): ScratchSession {
  return {
    phase: 'locked',
    address,
    shieldedUsd: SHIELDED_USD,
    cards: LOCKED_CARDS
  }
}

export function mockBonusCard(): ScratchCard {
  return BONUS_CARD
}
