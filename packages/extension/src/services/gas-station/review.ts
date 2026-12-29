import { english } from '@/i18n/translator'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import { findGasEnabledStationChain } from './operation'
import {
  calculateGasFunding,
  calculateNearGasFunding,
  type GasFundingRequirement,
  type NearGasFundingRequirement
} from './requirement'

export interface GasStationReview {
  readonly intentKey: string
  readonly chainId: string
  readonly chain: string
  readonly sourceAddress: string
  readonly feeRaw: string
  readonly feeKey: string
}

export function buildPublicSendGasSubmission(
  review: GasStationReview,
  intent: TransferIntent,
  feeAssetId: string,
  feeKey: string,
  feeSelection?: EvmFeeSelection
) {
  const { assetId, recipient, amountRaw } = intent
  return {
    feeKey,
    expiresAt: Date.now() + 10 * 60_000,
    continuation: {
      kind: 'public-send' as const,
      assetId,
      recipient,
      amountRaw,
      ...(feeSelection ? { feeSelection } : {}),
      sourceAddress: review.sourceAddress
    },
    activity: {
      kind: 'transfer' as const,
      senderAddress: review.sourceAddress,
      recipientAddress: recipient,
      recipientChainId: review.chainId,
      assetId,
      amountRaw,
      feeAssetId,
      feeLimitRaw: review.feeRaw
    }
  }
}

interface ReviewInput extends GasFundingRequirement {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly chainId: string
  readonly feeKey: string
  readonly chains?: readonly GasStationChain[] | null
}

function openGasStationReview(
  input: ReviewInput,
  calculate: () => string
): { ok: true; review: GasStationReview } | { ok: false; error: string } {
  let funded: string
  try {
    funded = calculate()
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : english('gasStation.unavailableOnChain')
    }
  }
  const listed = findGasEnabledStationChain(input.chains, input.chainId)
  if (!listed || funded === '0') {
    return { ok: false, error: english('gasStation.unavailableOnChain') }
  }
  return {
    ok: true,
    review: {
      intentKey: input.intentKey,
      chainId: input.chainId,
      chain: listed.chain,
      sourceAddress: input.sourceAddress,
      feeRaw: funded,
      feeKey: input.feeKey
    }
  }
}

export function openEvmGasStationReview(
  input: ReviewInput & { readonly l1FeeWei?: string | null }
) {
  const maximumNetworkFee = addEvmL1FeeWei(input.maximumNetworkFee, input.l1FeeWei)
  return openGasStationReview(input, () => calculateGasFunding({ ...input, maximumNetworkFee }))
}

export function openNearGasStationReview(input: ReviewInput & NearGasFundingRequirement) {
  return openGasStationReview(input, () => calculateNearGasFunding(input))
}

export function nearGasStationReviewDraft(input: {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
  readonly storageReserve?: string | null
  readonly attachedDeposits?: string | null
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
    chainId: input.chainId,
    feeKey: input.feeKey
  }
}
