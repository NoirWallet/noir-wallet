import { english } from '@/i18n/translator'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import type { GasStationChain } from '../api/endpoints'
import { calculateNearGasFunding } from './requirement'
import { createGasStationOperation, createGasStationQuote } from './operation'
import type { GasStationReview } from './evm'
import type { GasStationPanelPreviewModel } from './preview'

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

export function createNearGasStationPreview(input: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly networkMode: string
  readonly chainId: string
  readonly feePreview: {
    readonly amountRaw: string | null
    readonly fundingAmountRaw?: string | null
    readonly loading: boolean
  }
  readonly nativeDecimals: number
  readonly payer: GasStationPanelPreviewModel['payer']
  readonly onPayerChange: GasStationPanelPreviewModel['onPayerChange']
  readonly onSelectSpeed: GasStationPanelPreviewModel['fee']['onSelectSpeed']
  readonly chains?: readonly GasStationChain[] | null
}): GasStationPanelPreviewModel {
  const amount = input.feePreview.fundingAmountRaw ?? input.feePreview.amountRaw
  return {
    operation: createGasStationQuote({
      chainId: input.chainId,
      amount,
      feeLoading: input.feePreview.loading,
      chains: input.chains
    }),
    balanceScope:
      input.walletId && input.networkMode === 'mainnet'
        ? gasStationNetworkScope(input.networkMode)
        : null,
    payer: input.payer,
    onPayerChange: input.onPayerChange,
    fee: {
      // NEAR has one protocol gas price, so the panel exposes only Standard.
      selectedSpeed: 'standard',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined,
      canEditCustom: false,
      tierAmounts: amount ? { standard: amount } : {},
      gasLimit: null,
      selectedFeePerGasWei: null,
      nativeDecimals: input.nativeDecimals,
      customFee: false
    }
  }
}

export function nearGasStationFundingAmount(input: {
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
  readonly storageReserve: string
  readonly attachedDeposits: string
}): string {
  return calculateNearGasFunding(input)
}

export function nearGasStationPreviewFundingAmount(input: {
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string | null
  readonly storageReserve?: string | null
  readonly attachedDeposits?: string | null
}): string | null {
  if (!input.maximumNetworkFee) return null
  try {
    return calculateNearGasFunding({
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee: input.maximumNetworkFee,
      storageReserve: input.storageReserve ?? '0',
      attachedDeposits: input.attachedDeposits ?? '0'
    })
  } catch {
    return null
  }
}

export function formatNearGasStationFee(amountRaw: string, decimals: number): string {
  return formatBaseUnitAmount(amountRaw, decimals)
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
