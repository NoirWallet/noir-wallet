import Big from '@/lib/big'
import { formatFiatAmount, formatPercentage } from '@/lib/number-format'
import { formatDisplayTokenAmount } from '@/services/portfolio/portfolio-format'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { publicZcashSource } from '@/services/account/account-network-presentation'
import { sumZcashDetailBalanceRaw } from '@/services/portfolio/asset-detail-balance'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import type { FundingSource } from '@/types/wallet'
import type { KeySource } from '@/types/wallet'

export type PublicZcashSource = Exclude<FundingSource, 'shielded'>

export function formatAssetDisplay(
  balance: { totalRaw: string; pendingRaw: string },
  decimals: number
) {
  return {
    total: formatDisplayTokenAmount(balance.totalRaw, decimals),
    pending: formatDisplayTokenAmount(balance.pendingRaw, decimals)
  }
}

export function resolveDetailDisplayRaw(input: {
  readonly confidentialOnly: boolean
  readonly confidentialAvailableRaw: string | null
  readonly isZcashAsset: boolean
  readonly canUseNearConfidential: boolean
  readonly detailMode: AssetDomain
  readonly nativeRaw: string | null
}): string | null {
  if (input.confidentialOnly) return input.confidentialAvailableRaw
  if (
    input.isZcashAsset &&
    input.canUseNearConfidential &&
    (input.detailMode === 'all' || input.detailMode === 'shield')
  ) {
    return (
      sumZcashDetailBalanceRaw(input.nativeRaw, input.confidentialAvailableRaw) ?? input.nativeRaw
    )
  }
  return input.nativeRaw
}

export function formatDetailAmount(displayRaw: string | null, decimals: number): string {
  return displayRaw === null ? '—' : formatDisplayTokenAmount(displayRaw, decimals)
}

export function formatBalanceFiat(value: string | null | undefined): string {
  return value == null ? '—' : formatFiatAmount(value, { showSign: true })
}

export function marketChangeView(percent24h: string | undefined): {
  readonly change: Big | null
  readonly formattedChange: string | null
  readonly direction: 'positive' | 'negative' | 'neutral'
} {
  if (percent24h === undefined) {
    return { change: null, formattedChange: null, direction: 'neutral' }
  }
  const change = new Big(percent24h)
  return {
    change,
    formattedChange: formatPercentage(percent24h, { maxDigits: 2, showPlus: true }),
    direction: change.gt(0) ? 'positive' : change.lt(0) ? 'negative' : 'neutral'
  }
}

export function resolvePublicAddress(input: {
  readonly isZcashAsset: boolean
  readonly zcashTransparentAddress: string | undefined
  readonly preferredBitcoinAddress: string | undefined
  readonly preferredReceiveAddress: string | undefined
}): string | undefined {
  if (input.isZcashAsset) return input.zcashTransparentAddress
  return input.preferredBitcoinAddress ?? input.preferredReceiveAddress
}

export function resolveZcashFundingSource(keySource: KeySource | undefined): FundingSource {
  return getFundingSourceUnavailableReason(keySource, 'transparent') ? 'shielded' : 'transparent'
}

export function resolvePublicZcashSource(value: string | null): PublicZcashSource {
  return publicZcashSource(value) ?? 'transparent'
}

export function isPublicZcashSourceUnavailable(input: {
  readonly isZcashAsset: boolean
  readonly balances: readonly { readonly source: PublicZcashSource; readonly address?: string }[]
  readonly publicSource: PublicZcashSource
  readonly keySource: KeySource | undefined
}): boolean {
  return (
    input.isZcashAsset &&
    (!input.balances.some(row => row.source === input.publicSource && row.address) ||
      Boolean(getFundingSourceUnavailableReason(input.keySource, input.publicSource)))
  )
}
