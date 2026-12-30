import { english } from '@/i18n/translator'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import type { GasStationChain } from '../api/endpoints'
import { findGasEnabledStationChain, createGasStationQuote } from './operation'
import { validateGasFundingRange } from './requirement'
import { readNearGasStationFunding, type NearGasStationFundingAction } from './near-funding-client'
import type { GasStationReview } from './evm'
import type { GasStationPanelPreviewModel } from './preview'

export type { NearGasStationFundingAction }

export async function openNearGasStationReview(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly action: NearGasStationFundingAction
  readonly scope: string
  readonly chainId: string
  readonly feeKey: string
  readonly chains?: readonly GasStationChain[] | null
}): Promise<{ ok: true; review: GasStationReview } | { ok: false; error: string }> {
  let funded: string
  let sourceAddress = input.sourceAddress
  try {
    const funding = await readNearGasStationFunding(input.action)
    funded = funding.amountRaw
    sourceAddress = funding.sourceAddress
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : english('gasStation.unavailableOnChain')
    }
  }
  const listed = findGasEnabledStationChain(input.chains, input.chainId)
  if (!listed || listed.chain_family !== 'near' || funded === '0') {
    return { ok: false, error: english('gasStation.unavailableOnChain') }
  }
  if (!validateGasFundingRange(funded, listed.gas_min_amount, listed.gas_max_amount)) {
    return { ok: false, error: english('gasStation.unavailableOnChain') }
  }
  return {
    ok: true,
    review: {
      intentKey: input.intentKey,
      chainId: input.chainId,
      chain: listed.chain,
      sourceAddress,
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
    /** Gas budget priced on the token tab. Falls back to the expected fee. */
    readonly tokenAmountRaw?: string | null
    readonly loading: boolean
  }
  readonly nativeDecimals: number
  readonly payer: GasStationPanelPreviewModel['payer']
  readonly stationOnly?: boolean
  readonly onPayerChange: GasStationPanelPreviewModel['onPayerChange']
  readonly onSelectSpeed: GasStationPanelPreviewModel['fee']['onSelectSpeed']
  readonly chains?: readonly GasStationChain[] | null
}): GasStationPanelPreviewModel {
  const tokenAmount = input.feePreview.tokenAmountRaw ?? input.feePreview.amountRaw
  const funding = input.feePreview.fundingAmountRaw ?? null
  return {
    operation: createGasStationQuote({
      chainId: input.chainId,
      amount: funding,
      feeLoading: input.feePreview.loading,
      chains: input.chains
    }),
    balanceScope:
      input.walletId && input.networkMode === 'mainnet'
        ? gasStationNetworkScope(input.networkMode)
        : null,
    payer: input.payer,
    stationOnly: input.stationOnly === true,
    onPayerChange: input.onPayerChange,
    fee: {
      // NEAR has one protocol gas price, so the panel exposes only Standard.
      selectedSpeed: 'standard',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined,
      canEditCustom: false,
      tierAmounts: funding ? { standard: funding } : {},
      tokenAmountRaw: tokenAmount,
      gasLimit: null,
      selectedFeePerGasWei: null,
      nativeDecimals: input.nativeDecimals,
      customFee: false
    }
  }
}

export function formatNearGasStationFee(amountRaw: string, decimals: number): string {
  return formatBaseUnitAmount(amountRaw, decimals)
}

export function nearGasStationReviewDraft(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly action: NearGasStationFundingAction
  readonly scope: string
  readonly chainId: string
  readonly feeKey: string
}): Parameters<typeof openNearGasStationReview>[0] {
  return {
    intentKey: input.intentKey,
    sourceAddress: input.sourceAddress,
    action: input.action,
    scope: input.scope,
    chainId: input.chainId,
    feeKey: input.feeKey
  }
}
