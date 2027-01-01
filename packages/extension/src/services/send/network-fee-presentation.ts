import { FEE_TIERS, type FeeTier } from '@/config/fee'
import { ZEC_DECIMALS } from '@/config/wallet'
import { previewFeeZats } from '@/core/zcash/fee-policy'
import { NETWORK_FEE_TIERS, type NetworkFeeTier } from '@/core/transactions/domain'
import { bitcoinFeeTargetBlocks } from '@/infrastructure/chains/bitcoin/bitcoin-fee-tier'
import {
  type EvmFeeSelection,
  formatEvmPriorityFeeGwei,
  formatEvmWeiAsGwei,
  parseEvmFeeSelection,
  parseEvmPriorityFeeGwei
} from '@/core/chains/evm/fee-selection'
import { type EvmFeeEstimate } from '@/infrastructure/chains/evm'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  parseDisplayUnitAmount
} from '@/lib/number-format'

export type NetworkFeePreview = Readonly<{
  amount: string
  symbol: string
  approximate?: boolean
  /** Formatted USD estimate for the tier, when a price is available. */
  usd?: string | null
}>
export type NetworkFeePreviews = Partial<Record<NetworkFeeTier, NetworkFeePreview>>

export function displayedEvmMaximumFeeWei(
  selection: EvmFeeSelection,
  details:
    | {
        readonly maximumFeeWei?: string
        readonly tierMaximumFeeWei?: Partial<Record<NetworkFeeTier, string>>
      }
    | null
    | undefined,
  fallbackRaw: string | null
): string | null {
  if (selection.kind === 'tier') {
    const tierFee = details?.tierMaximumFeeWei?.[selection.tier]
    if (tierFee) return tierFee
  }
  return details?.maximumFeeWei ?? fallbackRaw
}

export function getEvmFeeTierPreviews(
  estimate: EvmFeeEstimate,
  currency: Readonly<{ symbol: string; decimals: number }>,
  reviewedTier?: NetworkFeeTier
): NetworkFeePreviews {
  const previews: NetworkFeePreviews = {}
  for (const tier of NETWORK_FEE_TIERS) {
    const fee = estimate.tierMaximumFeeWei?.[tier]
    if (tier !== reviewedTier && fee) {
      previews[tier] = {
        amount: formatBaseUnitAmount(fee, currency.decimals),
        symbol: currency.symbol,
        approximate: true
      }
    }
  }
  return previews
}

export async function estimateNetworkFeeTierPreviews(
  estimate: (tier: NetworkFeeTier) => Promise<string | null>,
  currency: Readonly<{ symbol: string; decimals: number }>,
  reviewedTier?: NetworkFeeTier
): Promise<NetworkFeePreviews> {
  const previews: NetworkFeePreviews = {}
  await Promise.allSettled(
    NETWORK_FEE_TIERS.filter(tier => tier !== reviewedTier).map(async tier => {
      const amountRaw = await estimate(tier)
      if (amountRaw !== null) {
        previews[tier] = {
          amount: formatBaseUnitAmount(amountRaw, currency.decimals),
          symbol: currency.symbol,
          approximate: true
        }
      }
    })
  )
  return previews
}

export interface FeeOption<T extends string> {
  readonly id: T
  readonly targetBlocks?: number
  readonly preview?: NetworkFeePreview
  readonly loading?: boolean
}

export const liveFeePolicy = {
  bitcoin: { maximumFee: false, customGas: false, targetBlocks: bitcoinFeeTargetBlocks },
  evm: { maximumFee: true, customGas: true, targetBlocks: undefined }
} as const

export function networkFeeOptions(
  chainFamily: keyof typeof liveFeePolicy,
  previews: NetworkFeePreviews,
  loading: boolean
): readonly FeeOption<NetworkFeeTier>[] {
  return NETWORK_FEE_TIERS.map(id => ({
    id,
    targetBlocks: liveFeePolicy[chainFamily].targetBlocks?.(id),
    preview: previews[id],
    loading: loading && !previews[id]
  }))
}

export function zcashFeeAmount(tier: FeeTier, fee: number | null) {
  return formatBaseUnitDecimalAmount(String(previewFeeZats(tier, fee)), ZEC_DECIMALS)
}

export function zcashFeeOptions({
  selected,
  fees,
  loading,
  loadingByTier
}: {
  readonly selected: FeeTier
  readonly fees: Record<FeeTier, number | null>
  readonly loading?: boolean
  readonly loadingByTier?: Record<FeeTier, boolean>
}): readonly FeeOption<FeeTier>[] {
  return FEE_TIERS.map(({ id }) => {
    const fee = fees[id]
    return {
      id,
      preview: { amount: zcashFeeAmount(id, fee), symbol: 'ZEC', approximate: fee === null },
      loading: loadingByTier?.[id] ?? (loading && id === selected)
    }
  })
}

export type EvmFeeDefaults = Readonly<{
  gasLimit: string
  maxFeePerGasWei: string | null
  maxPriorityFeePerGasWei: string | null
  gasPriceWei?: string | null
}>

export function evmFeeDraft(selection: EvmFeeSelection, defaults?: EvmFeeDefaults | null) {
  const gwei = (wei?: string | null) => (wei == null ? '' : formatEvmWeiAsGwei(wei))
  return {
    gasLimit: (selection.kind !== 'tier' && selection.gasLimit) || defaults?.gasLimit || '',
    maxFee: gwei(
      selection.kind === 'custom'
        ? (selection.maxFeePerGasWei ?? defaults?.maxFeePerGasWei)
        : defaults?.maxFeePerGasWei
    ),
    priorityFee: formatEvmPriorityFeeGwei(selection) ?? gwei(defaults?.maxPriorityFeePerGasWei),
    gasPrice: gwei(selection.kind === 'legacy' ? selection.gasPriceWei : defaults?.gasPriceWei)
  }
}

export function parseEvmFeeDraft(
  draft: ReturnType<typeof evmFeeDraft>,
  model: 'legacy' | 'eip1559',
  fixedGasLimit: boolean
) {
  const limit = fixedGasLimit ? {} : { gasLimit: draft.gasLimit.trim() }
  const wei = (gwei: string) => parseDisplayUnitAmount(gwei.trim(), 9)
  if (model === 'legacy') {
    return parseEvmFeeSelection({ kind: 'legacy', ...limit, gasPriceWei: wei(draft.gasPrice) })
  }
  const priority = parseEvmPriorityFeeGwei(draft.priorityFee)
  return parseEvmFeeSelection({ ...priority, ...limit, maxFeePerGasWei: wei(draft.maxFee) })
}
