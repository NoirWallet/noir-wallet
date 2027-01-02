import { parseNetworkFeeTier } from '@/core/transactions/domain'
import { type EvmFeeSelection, parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'

export function readNativeCurrency(
  data: any,
  fallback?: { decimals: number; symbol: string }
): {
  readonly decimals: number
  readonly symbol: string
} {
  const decimals =
    Number.isSafeInteger(data.nativeCurrency?.decimals) &&
    data.nativeCurrency.decimals >= 0 &&
    data.nativeCurrency.decimals <= 255
      ? data.nativeCurrency.decimals
      : (fallback?.decimals ?? 18)
  const symbol =
    typeof data.nativeCurrency?.symbol === 'string'
      ? data.nativeCurrency.symbol
      : (fallback?.symbol ?? 'Native')
  return { decimals, symbol }
}

export function readDappNetworkFeeTier(data: any) {
  return parseNetworkFeeTier(data.feeTier ?? 'standard')
}

export function readDappEvmFeeSelection(value: unknown): EvmFeeSelection {
  try {
    return parseEvmFeeSelection(value)
  } catch {
    return { kind: 'tier' as const, tier: 'standard' as const }
  }
}
