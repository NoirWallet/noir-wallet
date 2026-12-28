import Big from '@/lib/big'
import { getZcashChainId } from '@/core/chains/registry'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { resolveEvmChainIconAlias } from '@/config/icons'
import { resolveChainIconAlias } from '@/lib/chain-icon'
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

const DEPOSIT_ZCASH_PICKER_SOURCES = [
  'transparent',
  'shielded'
] as const satisfies readonly FundingSource[]

function isDepositZcashNative(
  view: PortfolioAssetView,
  network: DepositAssetBalanceContext['network']
): boolean {
  return view.asset.kind === 'native' && view.asset.chainId === getZcashChainId(network)
}

function zcashPortfolioAvailableRaw(view: PortfolioAssetView, source: FundingSource): string {
  if (source === 'shielded') return view.balance.shieldedRaw ?? '0'
  if (source === 'bonsai') return view.balance.bonsaiRaw ?? '0'
  return view.balance.transparentRaw ?? '0'
}

function depositAssetFromView(
  view: PortfolioAssetView,
  portfolio: PortfolioReadModel,
  context?: DepositAssetBalanceContext
): DepositAsset {
  const chain = portfolio.chains.find(item => item.chain.id === view.asset.chainId)?.chain
  const fundingSource =
    context && isDepositZcashNative(view, context.network)
      ? (context.source ?? 'transparent')
      : undefined
  return {
    key: fundingSource ? `${view.asset.id}:${fundingSource}` : view.asset.id,
    assetId: view.asset.id,
    chainId: view.asset.chainId,
    chainName: chain?.displayName ?? view.asset.chainId,
    chainIcon: resolveDepositChainIcon(view.asset.chainId, chain?.family, chain?.displayName),
    symbol: view.metadata.symbol,
    iconUrl: view.metadata.iconUrl,
    decimals: view.metadata.decimals,
    available: resolveDepositAssetAvailable(view, context),
    fundingSource
  }
}

/**
 * Spendable amount shown by the deposit token selector.
 * Zcash uses the selected funding source; other assets prefer the public account balance.
 */
export function resolveDepositAssetAvailable(
  view: PortfolioAssetView,
  context?: DepositAssetBalanceContext
): string {
  if (context && isDepositZcashNative(view, context.network)) {
    const source = context.source ?? 'transparent'
    if (!context.zcash) {
      return formatBaseUnitDecimalAmount(
        zcashPortfolioAvailableRaw(view, source),
        view.metadata.decimals
      )
    }
    return getFundingBalance(context.zcash, source).available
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
  return portfolio.assets.map(view => depositAssetFromView(view, portfolio, context))
}

/** Native ZEC is listed once per Legacy and Shield source so the picker can tag each row. */
export function listDepositPickerAssets(
  portfolio: PortfolioReadModel | null,
  context: DepositAssetBalanceContext & {
    readonly unavailableSources?: ReadonlySet<FundingSource>
  }
): DepositAsset[] {
  if (!portfolio) return []
  const rows: DepositAsset[] = []
  for (const view of portfolio.assets) {
    if (!isDepositZcashNative(view, context.network)) {
      rows.push(depositAssetFromView(view, portfolio, context))
      continue
    }
    for (const source of DEPOSIT_ZCASH_PICKER_SOURCES) {
      if (context.unavailableSources?.has(source)) continue
      rows.push(depositAssetFromView(view, portfolio, { ...context, source }))
    }
  }
  return rows
}

const USD_AMOUNT_INPUT = /^(?:0|[1-9]\d*)(?:\.\d{0,2})?$/

export function isDepositUsdAmountInput(value: string): boolean {
  return value === '' || USD_AMOUNT_INPUT.test(value)
}

export function isDepositTokenAmountInput(value: string, decimals: number): boolean {
  if (value === '') return true
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return false
  if (decimals === 0) return /^(?:0|[1-9]\d*)$/.test(value)
  return new RegExp(`^(?:0|[1-9]\\d*)(?:\\.\\d{0,${decimals}})?$`).test(value)
}

function normalizeAmountInput(value: string): string {
  const withLeadingZero = value.startsWith('.') ? `0${value}` : value
  return withLeadingZero.endsWith('.') ? withLeadingZero.slice(0, -1) : withLeadingZero
}

export function usdToToken(usd: string, price: string | null, decimals = 8): string | null {
  if (!USD_AMOUNT_INPUT.test(usd) || !price) return null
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
  const amount = normalizeAmountInput(token)
  if (!amount || !price) return null
  try {
    const unitPrice = new Big(price)
    const quantity = new Big(amount)
    if (unitPrice.lte(0) || quantity.lt(0)) return null
    return quantity.times(unitPrice).round(2, Big.roundHalfUp).toFixed(2)
  } catch {
    return null
  }
}

/** Keep the typed token quantity for quoting, including Max fills of the exact balance. */
export function resolveDepositTokenAmount(amount: string, decimals: number): string | null {
  const normalized = normalizeAmountInput(amount)
  if (!normalized) return '0'
  if (!isDepositTokenAmountInput(normalized, decimals)) return null
  try {
    return new Big(normalized).round(decimals, Big.roundDown).toFixed()
  } catch {
    return null
  }
}
