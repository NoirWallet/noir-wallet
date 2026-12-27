import { english } from '@/i18n/translator'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { createGasStationOperation } from './operation'
import { calculateGasFunding, calculateNearGasFunding } from './requirement'

export interface GasStationReview {
  readonly intentKey: string
  readonly chainId: string
  readonly chain: string
  readonly sourceAddress: string
  readonly feeRaw: string
  readonly feeKey: string
}

export function openEvmGasStationReview(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
  readonly l1FeeWei?: string | null
  readonly scope: string
  readonly chainId: string
  readonly feeKey: string
  readonly chains?: readonly GasStationChain[] | null
}): { ok: true; review: GasStationReview } | { ok: false; error: string } {
  const maximumNetworkFee = addEvmL1FeeWei(input.maximumNetworkFee, input.l1FeeWei)
  let funded = maximumNetworkFee
  try {
    funded = calculateGasFunding({
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee
    })
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : english('gasStation.unavailableOnChain')
    }
  }
  const operation = createGasStationOperation(
    {
      scope: input.scope,
      chainId: input.chainId,
      sourceAddress: input.sourceAddress,
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee,
      feeLoading: false,
      feeKey: input.feeKey
    },
    input.chains
  )
  if (!operation.supported || funded === '0') {
    return { ok: false, error: english('gasStation.unavailableOnChain') }
  }
  return {
    ok: true,
    review: {
      intentKey: input.intentKey,
      chainId: input.chainId,
      chain: operation.chain,
      sourceAddress: input.sourceAddress,
      feeRaw: funded,
      feeKey: input.feeKey
    }
  }
}

export function openNearGasStationReview(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
  readonly storageReserve: string
  readonly attachedDeposits: string
  readonly scope: string
  readonly chainId: string
  readonly feeKey: string
  readonly chains?: readonly GasStationChain[] | null
}): { ok: true; review: GasStationReview } | { ok: false; error: string } {
  let funded = '0'
  try {
    funded = calculateNearGasFunding({
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee: input.maximumNetworkFee,
      storageReserve: input.storageReserve,
      attachedDeposits: input.attachedDeposits
    })
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : english('gasStation.unavailableOnChain')
    }
  }
  const operation = createGasStationOperation(
    {
      scope: input.scope,
      chainId: input.chainId,
      sourceAddress: input.sourceAddress,
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee: input.maximumNetworkFee,
      storageReserve: input.storageReserve,
      attachedDeposits: input.attachedDeposits,
      feeLoading: false,
      feeKey: input.feeKey
    },
    input.chains
  )
  if (!operation.supported || funded === '0') {
    return { ok: false, error: english('gasStation.unavailableOnChain') }
  }
  return {
    ok: true,
    review: {
      intentKey: input.intentKey,
      chainId: input.chainId,
      chain: operation.chain,
      sourceAddress: input.sourceAddress,
      feeRaw: funded,
      feeKey: input.feeKey
    }
  }
}

export function nearGasStationReviewDraft(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
  readonly storageReserve?: string | null
  readonly attachedDeposits?: string | null
  readonly scope: string
  readonly chainId: string
  readonly feeKey: string
}): Parameters<typeof openNearGasStationReview>[0] {
  return {
    intentKey: input.intentKey,
    sourceAddress: input.sourceAddress,
    nativeBalance: input.nativeBalance,
    nativePrincipal: input.nativePrincipal,
    maximumNetworkFee: input.maximumNetworkFee,
    storageReserve: input.storageReserve ?? '0',
    attachedDeposits: input.attachedDeposits ?? '0',
    scope: input.scope,
    chainId: input.chainId,
    feeKey: input.feeKey
  }
}
