import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  calculateTokenFiatValue,
  parseTokenBalanceDecimal
} from '@/services/tokens/token-balance-format'

export interface TokenPickerBalance {
  readonly availableRaw?: string
  readonly amount?: string | null
  readonly symbol: string
  readonly isNative?: boolean
  readonly pinned?: boolean
  readonly decimals: number
  readonly priceUsd?: string | number | null
  readonly valueUsd?: string | null
}

export type TokenPickerPolicy = 'all' | 'grouped' | 'funded' | 'withdrawal'

function balanceAmount(asset: TokenPickerBalance): string | null {
  return asset.availableRaw === undefined
    ? (asset.amount ?? null)
    : formatBaseUnitDecimalAmount(asset.availableRaw, asset.decimals)
}

export function hasTokenPickerBalance(asset: TokenPickerBalance): boolean {
  return parseTokenBalanceDecimal(balanceAmount(asset))?.gt(0) === true
}

function isDefaultTokenPickerAsset(asset: TokenPickerBalance): boolean {
  return Boolean(asset.isNative) || ['USDT', 'USDC'].includes(asset.symbol.toUpperCase())
}

export function isExtraTokenPickerAsset(asset: TokenPickerBalance): boolean {
  return !asset.pinned && !isDefaultTokenPickerAsset(asset) && !hasTokenPickerBalance(asset)
}

export function sortTokenPickerRows<Row, Asset extends TokenPickerBalance = TokenPickerBalance>(
  rows: readonly Row[],
  getAsset: (row: Row) => Asset,
  policy: TokenPickerPolicy,
  compareTies?: (left: Asset, right: Asset) => number
): Row[] {
  const fundedOnly = policy === 'funded' || policy === 'withdrawal'
  return rows
    .map(row => {
      const asset = getAsset(row)
      const displayAmount = balanceAmount(asset)
      const amount = parseTokenBalanceDecimal(displayAmount)
      const available = amount?.gt(0) === true
      const value =
        available && !asset.pinned
          ? parseTokenBalanceDecimal(
              asset.valueUsd ?? calculateTokenFiatValue(displayAmount, asset.priceUsd)
            )
          : null
      return {
        row,
        asset,
        available,
        value: asset.pinned ? amount : value?.gt(0) ? value : null,
        groupOrder: available || asset.isNative ? 0 : isDefaultTokenPickerAsset(asset) ? 1 : 2
      }
    })
    .filter(entry => !fundedOnly || entry.available)
    .sort((left, right) => {
      if (Boolean(left.asset.pinned) !== Boolean(right.asset.pinned))
        return left.asset.pinned ? -1 : 1
      if (left.available !== right.available) return left.available ? -1 : 1
      if (left.groupOrder !== right.groupOrder) return left.groupOrder - right.groupOrder
      if (left.value && right.value) {
        const order = right.value.cmp(left.value)
        if (order !== 0) return order
      } else if (left.value || right.value) return left.value ? -1 : 1
      return compareTies?.(left.asset, right.asset) ?? 0
    })
    .map(entry => entry.row)
}
