import { readNearGasStationFunding, type NearGasStationFundingAction } from './near-funding-client'
import { english } from '@/i18n/translator'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import { findGasEnabledStationChain } from './operation'
import {
  calculateGasFunding,
  validateGasFundingRange,
  type GasFundingRequirement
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
  let sourceAddress: string
  try {
    if (!input.action) return { ok: false, error: english('gasStation.unavailableOnChain') }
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

export function nearGasStationReviewDraft<
  Draft extends
    | Parameters<typeof openNearGasStationReview>[0]
    | (ReviewInput & {
        readonly storageReserve?: string | null
        readonly attachedDeposits?: string | null
      })
>(input: Draft): Draft {
  return input
}
