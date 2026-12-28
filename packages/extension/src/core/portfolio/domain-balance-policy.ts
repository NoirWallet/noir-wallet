import type { ChainFamily } from '@/core/chains/registry/capabilities'
import { ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import type {
  PortfolioAssetView,
  PortfolioBalanceView,
  PortfolioReadModel
} from './portfolio-types'

const ZCASH_CHAIN_ID_SET = new Set<string>(Object.values(ZCASH_CHAIN_IDS))

export const PORTFOLIO_DOMAINS = Object.freeze(['all', 'public', 'shield', 'private'] as const)
export type PortfolioDomain = (typeof PORTFOLIO_DOMAINS)[number]
export type HomeAssetDomain = Exclude<PortfolioDomain, 'all'>
export type DomainBalanceFamily = ChainFamily | 'other'

const portfolioPolicy = {
  evm: { model: 'independent', swap: true },
  zcash: { model: 'shielded', swap: true },
  near: { model: 'embedded', swap: false },
  bitcoin: { model: 'public', swap: true },
  solana: { model: 'public', swap: false },
  tron: { model: 'public', swap: false },
  other: { model: 'public', swap: false }
} as const satisfies Record<
  DomainBalanceFamily,
  { model: 'independent' | 'shielded' | 'embedded' | 'public'; swap: boolean }
>

function completeRawParts(totalRaw: string, parts: readonly (string | undefined)[]): boolean {
  return (
    parts.every(part => part !== undefined) &&
    parts.reduce<bigint>((sum, part) => sum + BigInt(part ?? '0'), 0n) === BigInt(totalRaw)
  )
}

export function domainBalanceFamily(asset: Pick<PortfolioAssetView, 'asset'>): DomainBalanceFamily {
  const chainId = asset.asset.chainId
  if (chainId.startsWith('eip155:')) return 'evm'
  if (ZCASH_CHAIN_ID_SET.has(chainId)) return 'zcash'
  if (chainId.startsWith('bip122:')) return 'bitcoin'
  if (chainId.startsWith('solana:')) return 'solana'
  if (chainId.startsWith('tron:')) return 'tron'
  if (chainId.startsWith('near:')) return 'near'
  return 'other'
}

function selectEvmDomainBalanceRaw(
  balance: PortfolioBalanceView,
  domain: Exclude<PortfolioDomain, 'all'>
): string | null {
  if (!completeRawParts(balance.totalRaw, [balance.mainRaw, balance.privateRaw])) return null
  if (domain === 'public') return balance.mainRaw ?? null
  const privateOnchain = balance.privateOnchainRaw
  const shield = balance.confidentialRaw
  if (privateOnchain === undefined && shield === undefined) {
    return domain === 'shield' ? '0' : (balance.privateRaw ?? null)
  }
  if (privateOnchain === undefined || shield === undefined) return null
  if (BigInt(privateOnchain) + BigInt(shield) !== BigInt(balance.privateRaw ?? '0')) return null
  return domain === 'shield' ? shield : privateOnchain
}

function selectZcashDomainBalanceRaw(
  balance: PortfolioBalanceView,
  domain: Exclude<PortfolioDomain, 'all'>
): string | null {
  if (domain === 'private') return '0'
  if (!completeRawParts(balance.totalRaw, [balance.transparentRaw, balance.shieldedRaw])) {
    return null
  }
  if (domain === 'public') return balance.transparentRaw ?? null
  return balance.shieldedRaw ?? null
}

function nearDomainSplitReady(balance: PortfolioBalanceView): boolean {
  return balance.privateOnchainRaw !== undefined && balance.confidentialRaw !== undefined
}

function selectNearDomainBalanceRaw(
  balance: PortfolioBalanceView,
  domain: Exclude<PortfolioDomain, 'all'>
): string | null {
  // A row without both PEA and confidential parts is still one public balance.
  if (!nearDomainSplitReady(balance)) {
    return domain === 'public' ? balance.totalRaw : '0'
  }
  return selectEvmDomainBalanceRaw(balance, domain)
}

function selectUnsplitDomainBalanceRaw(
  balance: PortfolioBalanceView,
  domain: Exclude<PortfolioDomain, 'all'>
): string | null {
  return domain === 'public' ? balance.totalRaw : '0'
}

export function selectDomainBalanceRaw(
  asset: PortfolioAssetView,
  domain: PortfolioDomain
): string | null {
  if (domain === 'all') return asset.balance.totalRaw
  const family = domainBalanceFamily(asset)
  switch (portfolioPolicy[family].model) {
    case 'independent':
      return selectEvmDomainBalanceRaw(asset.balance, domain)
    case 'shielded':
      return selectZcashDomainBalanceRaw(asset.balance, domain)
    case 'embedded':
      return selectNearDomainBalanceRaw(asset.balance, domain)
    case 'public':
      return selectUnsplitDomainBalanceRaw(asset.balance, domain)
  }
}

export function selectAssetDetailDomainRaw(
  asset: PortfolioAssetView
): Record<PortfolioDomain, string | null> {
  const all = asset.balance.totalRaw
  const publicRaw = selectDomainBalanceRaw(asset, 'public')
  const family = domainBalanceFamily(asset)
  switch (portfolioPolicy[family].model) {
    case 'independent':
      return {
        all,
        public: publicRaw,
        shield: null,
        private: selectDomainBalanceRaw(asset, 'private')
      }
    case 'shielded':
      return {
        all,
        public: publicRaw,
        shield: selectDomainBalanceRaw(asset, 'shield'),
        private: null
      }
    case 'embedded':
      return {
        all,
        public: publicRaw,
        shield: nearDomainSplitReady(asset.balance)
          ? selectDomainBalanceRaw(asset, 'shield')
          : null,
        private: nearDomainSplitReady(asset.balance)
          ? selectDomainBalanceRaw(asset, 'private')
          : null
      }
    case 'public':
      return { all, public: publicRaw, shield: null, private: null }
  }
}

export function selectAssetDetailDomains(
  family: DomainBalanceFamily,
  raw: Readonly<Record<PortfolioDomain, string | null>>,
  privateEligible: boolean
): readonly PortfolioDomain[] {
  const domains: PortfolioDomain[] = ['all', 'public']
  switch (portfolioPolicy[family].model) {
    case 'shielded':
      domains.push('shield')
      return domains
    case 'independent':
      if (privateEligible || (raw.shield !== null && BigInt(raw.shield) > 0n)) {
        domains.push('shield')
      }
      if (privateEligible || (raw.private !== null && BigInt(raw.private) > 0n)) {
        domains.push('private')
      }
      return domains
    case 'embedded':
      if (raw.shield !== null) domains.push('shield')
      if (raw.private !== null) domains.push('private')
      return domains
    case 'public':
      return domains
  }
}

export function chainHasIndependentConfidential(
  family: ChainFamily,
  networkKind: string | undefined
): boolean {
  return portfolioPolicy[family].model === 'independent' && networkKind === 'mainnet'
}

export function portfolioUsesIndependentConfidentialValuation(
  portfolio: Pick<PortfolioReadModel, 'confidential' | 'chains'>
): boolean {
  return (
    portfolio.confidential !== undefined ||
    portfolio.chains?.some(chain =>
      chainHasIndependentConfidential(chain.chain.family, chain.chain.network?.kind)
    ) === true
  )
}

export function embeddedConfidentialRaw(
  asset: Pick<PortfolioAssetView, 'asset' | 'balance'>,
  independentConfidential: boolean
): bigint {
  const model = portfolioPolicy[domainBalanceFamily(asset)].model
  return independentConfidential && (model === 'independent' || model === 'embedded')
    ? BigInt(asset.balance.confidentialRaw ?? '0')
    : 0n
}

export function chainIncludedInDomainProjection(
  family: ChainFamily,
  domain: Exclude<PortfolioDomain, 'all'>
): boolean {
  const model = portfolioPolicy[family].model
  if (domain === 'public') return true
  return domain === 'shield' ? model !== 'public' : model === 'independent' || model === 'embedded'
}

export function readyChainCountsAsDomainBalance(
  family: ChainFamily,
  domain: 'shield' | 'private'
): boolean {
  return domain === 'shield'
    ? portfolioPolicy[family].model === 'shielded'
    : chainIncludedInDomainProjection(family, 'private')
}

export function chainSupportsPortfolioDomain(
  family: ChainFamily,
  domain: 'public' | 'private'
): boolean {
  return domain === 'public' || portfolioPolicy[family].model === 'independent'
}

export function chainSupportsPortfolioAction(
  family: ChainFamily,
  action: 'send' | 'swap'
): boolean {
  return action === 'send' || portfolioPolicy[family].swap
}
