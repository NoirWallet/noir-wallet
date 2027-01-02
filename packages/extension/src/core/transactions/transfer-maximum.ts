import { CHAIN_FAMILY_POLICY, type ChainFamily } from '@/config/multichain-feature-flags'
import type { PortfolioAssetView } from '@/core/portfolio'
import Big, { safeBig } from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

const ReserveDecimal = Big()
ReserveDecimal.DP = 0
ReserveDecimal.RM = Big.roundUp

export function resolveSelectedSwapMaximum(input: {
  readonly currentAmount: string
  readonly maximumAmount: string
}): string | null {
  return !safeBig(input.currentAmount || '0').eq(input.maximumAmount) ? input.maximumAmount : null
}

function parseReservePrice(priceUsd: MaximumSelection['priceUsd']): Big | null {
  if (typeof priceUsd !== 'string' || priceUsd.length > 512) return null
  try {
    const price = new ReserveDecimal(priceUsd)
    return Number.isSafeInteger(price.e) && price.gt(0) ? price : null
  } catch {
    return null
  }
}

export type MaximumReserve = {
  readonly availableRaw: string | null
  readonly decimals: number
} & (
  | { readonly payFeeFromAsset: false }
  | { readonly family: ChainFamily; readonly payFeeFromAsset?: boolean }
)

type ReserveMaximum = MaximumReserve & {
  readonly availableRaw: string
  readonly priceUsd?: MaximumSelection['priceUsd']
}

function resolveTransferMaximum(input: ReserveMaximum): string {
  if (input.payFeeFromAsset === false) return input.availableRaw
  const { availableRaw, decimals, family } = input
  const price = parseReservePrice(input.priceUsd)
  if (!price || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) return '0'
  const available = BigInt(availableRaw)
  const policy = CHAIN_FAMILY_POLICY[family]
  const reserveUsd = 'fallbackReserveUsd' in policy ? policy.fallbackReserveUsd : '1'
  const budget = new ReserveDecimal(reserveUsd).times(`1e${decimals}`)
  if (price.times(available.toString()).lte(budget)) return '0'
  const reserve = price.gte(budget) ? 1n : BigInt(budget.div(price).toFixed(0))
  return available > reserve ? (available - reserve).toString() : '0'
}

export function resolveReserveDisplayAmount(
  reserve: MaximumReserve | undefined,
  priceUsd: MaximumSelection['priceUsd']
): string | null {
  if (reserve?.availableRaw == null) return null
  const raw = resolveTransferMaximum({
    ...reserve,
    availableRaw: reserve.availableRaw,
    priceUsd
  })
  return raw === '0' ? null : formatBaseUnitDecimalAmount(raw, reserve.decimals)
}

/** Native Max keeps the quoted fee plus the same headroom used by exact-send estimates. */
export function spendableNativeMaximumRaw(availableRaw: string, feeRaw: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(availableRaw) || !/^(0|[1-9][0-9]*)$/.test(feeRaw)) {
    throw new Error('Invalid native maximum amount')
  }
  const available = BigInt(availableRaw)
  const fee = BigInt(feeRaw)
  const amount = available - fee - (fee + 3n) / 4n
  return amount > 0n ? amount.toString() : '0'
}

export function resolveTransferSpendableRaw(
  balanceRaw: string,
  maximumRaw: string | null,
  isNative: boolean
): string | null {
  if (!isNative) return balanceRaw
  if (maximumRaw === null) return balanceRaw
  if (!/^(0|[1-9][0-9]*)$/.test(maximumRaw) || BigInt(maximumRaw) > BigInt(balanceRaw)) {
    throw new Error('Invalid maximum transfer amount')
  }
  return maximumRaw
}

/** A local proposal for Max when fee services are unavailable. Preparation still validates the fee. */
export function fallbackTransferMaximum(
  source: {
    readonly family: ChainFamily
    readonly asset: Pick<PortfolioAssetView, 'balance' | 'metadata'>
    readonly networkFeeAsset: Pick<PortfolioAssetView, 'metadata'>
  },
  priceUsd?: string | null,
  availableRaw = source.asset.balance.availableRaw
) {
  const amountRaw = resolveTransferMaximum({
    family: source.family,
    availableRaw,
    decimals: source.asset.metadata.decimals,
    priceUsd
  })
  return {
    amountRaw,
    networkFeeRaw: amountRaw === '0' ? '0' : (BigInt(availableRaw) - BigInt(amountRaw)).toString(),
    networkFeeSymbol: source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: source.networkFeeAsset.metadata.decimals
  }
}

const NATIVE_MAXIMUM_RAW = /^(?:0|[1-9][0-9]*)$/

/** Zero cannot be sent. A failed Max stays empty instead of filling the amount. */
export function selectNativeMaximumRaw(amountRaw: string | null | undefined): string | null {
  if (typeof amountRaw !== 'string' || !NATIVE_MAXIMUM_RAW.test(amountRaw) || amountRaw === '0') {
    return null
  }
  return amountRaw
}

export function isTransferAmountSpendable(
  amountRaw: string | null,
  spendableRaw: string | null
): boolean {
  return (
    amountRaw !== null &&
    spendableRaw !== null &&
    BigInt(amountRaw) > 0n &&
    BigInt(amountRaw) <= BigInt(spendableRaw)
  )
}

export interface MaximumSelection {
  readonly scope: string
  readonly priceUsd: string | null | undefined
  readonly draft?: { readonly amount: string; readonly availableRaw: string | null }
}

export function createMaximumSelection(
  source: Pick<MaximumSelection, 'scope' | 'priceUsd'>,
  draft?: MaximumSelection['draft']
): MaximumSelection {
  return draft ? { ...source, draft } : source
}

export function resolveMaximumSelection(
  selection: MaximumSelection | null,
  input: Pick<MaximumSelection, 'scope' | 'priceUsd'> & { readonly availableRaw: string | null }
) {
  let current = selection?.scope === input.scope ? selection : null
  if (
    current?.draft &&
    input.availableRaw !== null &&
    current.draft.availableRaw !== input.availableRaw
  ) {
    const { draft, ...source } = current
    current =
      draft.availableRaw === null
        ? createMaximumSelection(source, { ...draft, availableRaw: input.availableRaw })
        : source
  }
  return {
    selection: current,
    reservePriceUsd: current ? current.priceUsd : input.priceUsd
  }
}
