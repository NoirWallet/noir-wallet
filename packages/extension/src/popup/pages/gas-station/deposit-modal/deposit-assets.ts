import Big from '@/lib/big'
import { getZcashChainId } from '@/core/chains/registry'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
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
  readonly assetId: string
  readonly symbol: string
  readonly iconUrl?: string
  readonly decimals: number
  readonly available: string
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

/** The picker lists wallet-held assets, independently of Gas Station deposit availability. */
export function listDepositAssets(
  portfolio: PortfolioReadModel | null,
  context?: DepositAssetBalanceContext
): DepositAsset[] {
  if (!portfolio) return []
  return portfolio.assets.map(view => ({
    key: view.asset.id,
    assetId: view.asset.id,
    chainId: view.asset.chainId,
    chainName:
      portfolio.chains.find(item => item.chain.id === view.asset.chainId)?.chain.displayName ??
      view.asset.chainId,
    symbol: view.metadata.symbol,
    iconUrl: view.metadata.iconUrl,
    decimals: view.metadata.decimals,
    available: resolveDepositAssetAvailable(view, context)
  }))
}

export function usdToToken(usd: string, price: string | null, decimals = 8): string | null {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{0,2})?$/.test(usd) || !price) return null
  try {
    const unitPrice = new Big(price)
    if (unitPrice.lte(0)) return null
    return new Big(usd).div(unitPrice).round(Math.min(decimals, 12), Big.roundDown).toFixed()
  } catch {
    return null
  }
}
