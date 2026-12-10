import { getDestinationSettlementMode } from './cross-chain-settlement'
import type { NearIntentsTransactionBinding } from './protocol'
import type { TransactionSegment } from './transaction'

export const NEAR_INTENTS_TERMINAL_STATUSES = ['SUCCESS', 'REFUNDED', 'FAILED'] as const

export interface NearIntentsStatusObservation {
  readonly status: (typeof NEAR_INTENTS_TERMINAL_STATUSES)[number] | 'PENDING'
  readonly originAsset?: string
  readonly destinationAsset?: string
  readonly amountOutFormatted?: string
  readonly amountOutRaw?: string
  readonly originTransactionHashes: readonly string[]
  readonly destinationTransactionHashes: readonly string[]
}

type SettlementDecision =
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'refunded'; readonly transactionHash: string | undefined }
  | {
      readonly kind: 'relayed'
      readonly mode: ReturnType<typeof getDestinationSettlementMode>
      readonly transactionHash: string | undefined
    }

export function decideNearIntentsSettlement(
  binding: NearIntentsTransactionBinding,
  destination: TransactionSegment['target'],
  observation: NearIntentsStatusObservation | null
): SettlementDecision {
  if (!observation || observation.status === 'PENDING') return { kind: 'pending' }
  if (
    (observation.originAsset !== undefined &&
      observation.originAsset !== binding.origin.protocolAssetId) ||
    (observation.destinationAsset !== undefined &&
      observation.destinationAsset !== binding.destination.protocolAssetId)
  ) {
    throw new Error('Near Intents status does not match the persisted quote binding')
  }
  if (observation.status === 'REFUNDED') {
    return { kind: 'refunded', transactionHash: observation.originTransactionHashes.at(-1) }
  }
  if (observation.status === 'FAILED') return { kind: 'failed' }
  if (
    binding.userAction === 'transfer' &&
    observation.amountOutRaw !== binding.destination.expectedAmountRaw
  ) {
    throw new Error('Confidential settlement amount does not match the reviewed transfer')
  }
  return {
    kind: 'relayed',
    mode: getDestinationSettlementMode(destination),
    transactionHash: observation.destinationTransactionHashes[0]
  }
}
