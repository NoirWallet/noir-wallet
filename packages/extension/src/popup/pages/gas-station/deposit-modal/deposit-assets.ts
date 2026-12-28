import Big from '@/lib/big'
import { getZcashChainId } from '@/core/chains/registry'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { resolveEvmChainIconAlias } from '@/config/icons'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatBaseUnitDecimalAmount, isAmountDraft } from '@/lib/number-format'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import type { FundingSource, ZcashBalance } from '@/types/wallet'

export interface DepositAssetBalanceContext {
  readonly network: Network
  readonly zcash?: ZcashBalance | null
  readonly source?: FundingSource
}

export interface DepositAsset {
  readonly key: string
  readonly chainId: string
  readonly chainName: string
  readonly chainIcon: string
  readonly assetId: string
  readonly symbol: string
  readonly iconUrl?: string
  readonly decimals: number
  readonly available: string
  readonly fundingSource?: FundingSource
}

function resolveDepositChainIcon(chainId: string, family?: string, displayName?: string): string {
  if (family) return resolveChainIconAlias(family, displayName ?? chainId, chainId)
  if (chainId.startsWith('eip155:')) return resolveEvmChainIconAlias(chainId)
  if (chainId.startsWith('bitcoin:')) return 'btc'
  if (chainId.startsWith('solana:')) return 'solana'
  if (chainId.startsWith('near:')) return 'near'
  return chainId
}

/**
 * Spendable amount shown by the deposit token selector.
 * Zcash uses the selected funding source; other assets prefer the public account balance.
 */
export function resolveDepositAssetAvailable(
  view: PortfolioAssetView,
  context?: DepositAssetBalanceContext
): string {
  if (
    context &&
    view.asset.kind === 'native' &&
    view.asset.chainId === getZcashChainId(context.network)
  ) {
    if (!context.zcash) {
      return formatBaseUnitDecimalAmount(view.balance.availableRaw, view.metadata.decimals)
    }
    return getFundingBalance(context.zcash, context.source ?? 'transparent').available
  }
  const publicRaw = view.balance.mainRaw
  const availableRaw = view.balance.availableRaw
  const raw =
    publicRaw === undefined
      ? availableRaw
      : BigInt(publicRaw) < BigInt(availableRaw)
        ? publicRaw
        : availableRaw
  return formatBaseUnitDecimalAmount(raw, view.metadata.decimals)
}

/** The picker lists wallet-held assets. Zcash rows are split by funding source in the selector. */
export function listDepositAssets(
  portfolio: PortfolioReadModel | null,
  context?: DepositAssetBalanceContext
): DepositAsset[] {
  if (!portfolio) return []
  return portfolio.assets.map(view => {
    const chain = portfolio.chains.find(item => item.chain.id === view.asset.chainId)?.chain
    return {
      key: view.asset.id,
      assetId: view.asset.id,
      chainId: view.asset.chainId,
      chainName: chain?.displayName ?? view.asset.chainId,
      chainIcon: resolveDepositChainIcon(view.asset.chainId, chain?.family, chain?.displayName),
      symbol: view.metadata.symbol,
      iconUrl: view.metadata.iconUrl,
      decimals: view.metadata.decimals,
      available: resolveDepositAssetAvailable(view, context),
      fundingSource:
        context &&
        view.asset.kind === 'native' &&
        view.asset.chainId === getZcashChainId(context.network)
          ? (context.source ?? 'transparent')
          : undefined
    }
  })
}

export const DEPOSIT_USD_DECIMALS = 2

export function usdToToken(usd: string, price: string | null, decimals = 8): string | null {
  if (!usd || !isAmountDraft(usd, DEPOSIT_USD_DECIMALS) || !price) return null
  try {
    const unitPrice = new Big(price)
    if (unitPrice.lte(0)) return null
    return new Big(usd).div(unitPrice).round(Math.min(decimals, 12), Big.roundDown).toFixed()
  } catch {
    return null
  }
}

/** Convert a token quantity to a two-decimal USD input value. */
export function tokenToUsd(token: string, price: string | null): string | null {
  if (!token || !price) return null
  try {
    const unitPrice = new Big(price)
    const quantity = new Big(token)
    if (unitPrice.lte(0) || quantity.lt(0)) return null
    return quantity.times(unitPrice).round(2, Big.roundHalfUp).toFixed(2)
  } catch {
    return null
  }
}

/** Keep the typed token quantity for quoting, including Max fills of the exact balance. */
export function resolveDepositTokenAmount(amount: string, decimals: number): string | null {
  if (!isAmountDraft(amount, decimals)) return null
  try {
    return new Big(amount || '0').toFixed()
  } catch {
    return null
  }
}
