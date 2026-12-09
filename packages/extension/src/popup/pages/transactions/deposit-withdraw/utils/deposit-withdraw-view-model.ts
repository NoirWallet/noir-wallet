import { formatSymbol } from '@/lib/format'
import { formatBaseUnitAmount, formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'

export function formatMoveReviewFiatValue(
  sourceAmountRaw: string,
  decimals: number,
  priceUsd: string | null | undefined
): string | null {
  if (typeof priceUsd !== 'string' || !priceUsd) return null
  const usd = Number(priceUsd)
  if (!Number.isFinite(usd) || usd <= 0) return null
  try {
    const quantity = Number(formatBaseUnitAmount(sourceAmountRaw, decimals))
    if (!Number.isFinite(quantity) || quantity <= 0) return null
    return formatFiatAmount(quantity * usd, { showSign: true })
  } catch {
    return null
  }
}

export function formatTransferPickerBalance(
  asset:
    | { readonly metadata: { readonly decimals: number; readonly symbol: string } }
    | null
    | undefined,
  active: boolean,
  raw: string | null,
  balancesHidden: boolean
): string | null {
  if (!asset || !active || raw === null) return null
  if (balancesHidden) return '••••'
  return `${formatTokenQuantity(formatBaseUnitAmount(raw, asset.metadata.decimals))} ${formatSymbol(asset.metadata.symbol)}`
}
