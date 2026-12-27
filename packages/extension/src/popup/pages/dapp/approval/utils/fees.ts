import { parseNetworkFeeTier } from '@/core/transactions/domain'
import { type EvmFeeSelection, parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'

export function readNativeCurrency(data: any): {
  readonly decimals: number
  readonly symbol: string
} {
  const decimals =
    Number.isInteger(data.nativeCurrency?.decimals) &&
    data.nativeCurrency.decimals >= 0 &&
    data.nativeCurrency.decimals <= 255
      ? data.nativeCurrency.decimals
      : 18
  const symbol =
    typeof data.nativeCurrency?.symbol === 'string' ? data.nativeCurrency.symbol : 'Native'
  return { decimals, symbol }
}

export function readSafeNativeCurrency(data: any): {
  readonly decimals: number
  readonly symbol: string
} {
  const decimals =
    Number.isSafeInteger(data.nativeCurrency?.decimals) &&
    data.nativeCurrency.decimals >= 0 &&
    data.nativeCurrency.decimals <= 255
      ? data.nativeCurrency.decimals
      : 18
  const symbol =
    typeof data.nativeCurrency?.symbol === 'string' ? data.nativeCurrency.symbol : 'Native'
  return { decimals, symbol }
}

export function readDappNetworkFeeTier(data: any) {
  return parseNetworkFeeTier(data.feeTier ?? 'standard')
}

export function readDappEvmFeeSelection(data: any): EvmFeeSelection {
  const dappNetworkFeeTier = readDappNetworkFeeTier(data)
  try {
    return parseEvmFeeSelection(data.feeSelection ?? { kind: 'tier', tier: dappNetworkFeeTier })
  } catch {
    return { kind: 'tier' as const, tier: 'standard' as const }
  }
}

export function readFeePreviewRaw(values: object, tier: string): string | null {
  const raw = Reflect.get(values, tier)
  return typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw) ? raw : null
}
