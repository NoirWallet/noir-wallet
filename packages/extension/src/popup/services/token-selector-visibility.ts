import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { calculateTokenFiatValue, parseTokenBalanceDecimal } from './token-balance-format'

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

interface TokenPickerRank {
  readonly pinned: boolean
  readonly amount: ReturnType<typeof parseTokenBalanceDecimal>
}

export function compareTokenPickerPins(left: TokenPickerRank, right: TokenPickerRank): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  if (!left.pinned) return 0
  if (left.amount && right.amount) return right.amount.cmp(left.amount)
  return Number(Boolean(right.amount)) - Number(Boolean(left.amount))
}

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

export function sortTokenPickerRows<Row>(
  rows: readonly Row[],
  getAsset: (row: Row) => TokenPickerBalance,
  policy: TokenPickerPolicy
): Row[] {
  const fundedOnly = policy === 'funded' || policy === 'withdrawal'
  const grouped = policy === 'grouped'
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
        available,
        value: value?.gt(0) ? value : null,
        groupOrder: !grouped || asset.isNative ? 0 : isDefaultTokenPickerAsset(asset) ? 1 : 2,
        pinned: Boolean(asset.pinned),
        amount
      }
    })
    .filter(entry => !fundedOnly || entry.available)
    .sort((left, right) => {
      const pinOrder = compareTokenPickerPins(left, right)
      if (pinOrder !== 0) return pinOrder
      if (left.available !== right.available) return left.available ? -1 : 1
      if (!left.available) return left.groupOrder - right.groupOrder
      if (left.value && right.value) return right.value.cmp(left.value)
      return Number(Boolean(right.value)) - Number(Boolean(left.value))
    })
    .map(entry => entry.row)
}
