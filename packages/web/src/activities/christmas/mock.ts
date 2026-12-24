export type ChristmasPrizeBadgeTone = 'gold' | 'green' | 'gray'

export interface ChristmasPrizeTier {
  readonly id: 'jackpot' | 'prize-0.1' | 'prize-0.01' | 'prize-0.001' | 'prize-0.0001'
  readonly amountLabel: string
  readonly remaining: number
  readonly remainingLabel: string
  readonly badgeTone: ChristmasPrizeBadgeTone
  readonly iconSrc: string
  readonly oddsPercent: string
}

export interface ChristmasCampaignMock {
  readonly name: 'Shield & Scratch'
  readonly statusLabel: 'Active'
  readonly endsInDays: number
  readonly drawsSoFar: number
  readonly prizeTiers: readonly ChristmasPrizeTier[]
  readonly scratchCards: readonly []
}

export type ChristmasWalletUi =
  | { readonly status: 'phone' }
  | { readonly status: 'detecting' }
  | { readonly status: 'install' }
  | { readonly status: 'connect' }
  | { readonly status: 'connecting' }
  | { readonly status: 'connected'; readonly address: string; readonly accountLabel: string }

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
      iconSrc: '/activities/christmas/gift-lg.svg',
      oddsPercent: '0.01%'
    },
    {
      id: 'prize-0.1',
      amountLabel: '0.1 BNB',
      remaining: 5,
      remainingLabel: 'x5',
      badgeTone: 'green',
      iconSrc: '/activities/christmas/gift-md.svg',
      oddsPercent: '0.05%'
    },
    {
      id: 'prize-0.01',
      amountLabel: '0.01 BNB',
      remaining: 30,
      remainingLabel: 'x30',
      badgeTone: 'green',
      iconSrc: '/activities/christmas/gift-sm.svg',
      oddsPercent: '0.30%'
    },
    {
      id: 'prize-0.001',
      amountLabel: '0.001 BNB',
      remaining: 225,
      remainingLabel: 'x225',
      badgeTone: 'gray',
      iconSrc: '/activities/christmas/gift-sm.svg',
      oddsPercent: '2.25%'
    },
    {
      id: 'prize-0.0001',
      amountLabel: '0.0001 BNB',
      remaining: 9738,
      remainingLabel: 'x9738',
      badgeTone: 'gray',
      iconSrc: '/activities/christmas/gift-sm.svg',
      oddsPercent: '97.39%'
    }
  ],
  scratchCards: []
}
