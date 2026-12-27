import type { NetworkFeeTier } from '@/core/transactions/domain'

export type EvmFeeSelection =
  | Readonly<{ kind: 'tier'; tier: NetworkFeeTier }>
  | Readonly<{ kind: 'legacy'; gasPriceWei: string; gasLimit?: string }>
  | Readonly<{
      kind: 'custom'
      maxPriorityFeePerGasWei: string
      maxFeePerGasWei?: string
      gasLimit?: string
    }>
