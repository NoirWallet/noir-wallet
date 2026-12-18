import type { AccountId, ChainAccount, ChainAccountId } from '@/core/accounts/domain'
import type { Asset, AssetDisplayMetadata } from '@/core/chains/domain'
import type { AssetSource, ChainDefinition } from '@/core/chains/registry'
import type { KeyDomainId } from '@/core/keyring/domain'

export const PORTFOLIO_READ_ERROR_CODES = Object.freeze([
  'network-unavailable',
  'rate-limited',
  'unauthorized',
  'invalid-response',
  'unsupported',
  'unknown'
] as const)

export const PORTFOLIO_READ_LIMITS = Object.freeze({
  sources: 100,
  balancesPerSource: 2_048,
  balancesTotal: 10_000,
  rawAmountDigits: 128
})

export type PortfolioReadErrorCode = (typeof PORTFOLIO_READ_ERROR_CODES)[number]
export type PortfolioSourceStatus = 'loading' | 'ready' | 'error'
export type PortfolioViewStatus = 'empty' | 'loading' | 'ready' | 'partial' | 'error'

export interface PortfolioScope {
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
}

export const PORTFOLIO_BALANCE_TOTALS = {
  totalRaw: 'Portfolio total balance',
  spendableRaw: 'Portfolio spendable balance',
  availableRaw: 'Portfolio available balance',
  pendingRaw: 'Portfolio pending balance'
} as const

export const PORTFOLIO_AGGREGATED_BALANCE_FACETS = [
  ['shieldableRaw', 'Portfolio shieldable balance'],
  ['shieldedRaw', 'Portfolio shielded balance'],
  ['transparentRaw', 'Portfolio transparent balance'],
  ['bonsaiRaw', 'Portfolio Bonsai balance'],
  ['shieldedPendingRaw', 'Portfolio shielded pending balance'],
  ['transparentPendingRaw', 'Portfolio transparent pending balance'],
  ['bonsaiPendingRaw', 'Portfolio Bonsai pending balance'],
  ['mainRaw', 'Portfolio Main balance'],
  ['privateRaw', 'Portfolio Private balance']
] as const

export const PORTFOLIO_BALANCE_FACETS = [
  ...PORTFOLIO_AGGREGATED_BALANCE_FACETS,
  ['privateOnchainRaw', 'Portfolio Private on-chain balance'],
  ['confidentialRaw', 'Portfolio Confidential balance']
] as const

export type PortfolioBalanceFacet = (typeof PORTFOLIO_BALANCE_FACETS)[number][0]

export type PortfolioBalanceView = Readonly<
  Record<keyof typeof PORTFOLIO_BALANCE_TOTALS, string> &
    Partial<Record<PortfolioBalanceFacet, string>>
>

export interface PortfolioBalanceSnapshot extends PortfolioBalanceView {
  readonly assetId: string
  readonly updatedAt: number
}

export interface PortfolioSourceSnapshot {
  readonly chainAccount: ChainAccount
  readonly status: PortfolioSourceStatus
  readonly balances: readonly PortfolioBalanceSnapshot[]
  readonly errorCode?: PortfolioReadErrorCode
}

export interface PortfolioAssetView {
  readonly asset: Asset
  readonly metadata: AssetDisplayMetadata
  readonly source: AssetSource
  readonly balance: PortfolioBalanceView
  readonly chainAccountIds: readonly ChainAccountId[]
  readonly freshness: 'fresh' | 'stale'
  readonly updatedAt: number
}

export interface PortfolioChainView {
  readonly chain: ChainDefinition
  readonly status: Exclude<PortfolioViewStatus, 'empty'>
  readonly assets: readonly PortfolioAssetView[]
  readonly errorCodes: readonly PortfolioReadErrorCode[]
}

export interface ConfidentialPortfolioAssetView {
  readonly tokenId: string
  readonly protocolAssetId: string
  readonly availableRaw: string
  readonly spendableRaw?: string
  readonly assetId?: string
  readonly chainId?: string
  readonly blockchain?: string
  readonly symbol?: string
  readonly name?: string
  readonly decimals?: number
  readonly iconUrl?: string
  readonly coingeckoId?: string
  readonly priceUsd?: string
  readonly priceUpdatedAt?: string
}

export interface ConfidentialPortfolioView {
  readonly status: 'ready' | 'unavailable'
  readonly freshness?: 'fresh' | 'stale' | 'unavailable'
  readonly updatedAt?: number
  readonly assets: readonly ConfidentialPortfolioAssetView[]
}

export interface PortfolioReadModel {
  readonly scope: PortfolioScope
  readonly status: PortfolioViewStatus
  readonly chains: readonly PortfolioChainView[]
  readonly assets: readonly PortfolioAssetView[]
  readonly ignoredAssetCount: number
  readonly confidential?: ConfidentialPortfolioView
}
