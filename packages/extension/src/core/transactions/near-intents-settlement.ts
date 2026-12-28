import type {
  NearIntentsTransactionBinding,
  TransactionFailureCode,
  TransactionGraph,
  TransactionSegmentEvent
} from './domain'

export interface NearIntentsStatusObservation {
  readonly status: 'SUCCESS' | 'REFUNDED' | 'FAILED' | 'PENDING'
  readonly originAsset?: string
  readonly destinationAsset?: string
  readonly amountOutFormatted?: string
  readonly amountOutRaw?: string
  readonly originTransactionHashes: readonly string[]
  readonly destinationTransactionHashes: readonly string[]
}

export interface NearIntentsDestinationObservation {
  readonly status: 'broadcast' | 'confirming' | 'final'
  readonly confirmations?: number
  readonly requiredConfirmations?: number
}

export interface NearIntentsSettlementUpdate {
  readonly role: 'relay' | 'destination' | 'refund'
  readonly status: NearIntentsDestinationObservation['status'] | 'failed'
  readonly evidence?: TransactionSegmentEvent['evidence']
  readonly failureCode?: TransactionFailureCode
}

interface NearIntentsDestinationLookup {
  readonly chainId: string
  readonly transactionHash: string
}

export function getNearIntentsSettlementBinding(
  graph: TransactionGraph
): NearIntentsTransactionBinding | null {
  const binding = graph.root.intent?.protocol
  if (
    !binding ||
    binding.provider !== 'near-intents' ||
    (graph.root.kind !== 'swap' &&
      graph.root.kind !== 'supply' &&
      !(graph.root.kind === 'transfer' && binding.userAction === 'transfer'))
  ) {
    return null
  }
  const origin = graph.segments.find(segment => segment.role === 'origin')
  const relay = graph.segments.find(segment => segment.role === 'relay')
  const destination = graph.segments.find(segment => segment.role === 'destination')
  const refund = graph.segments.find(segment => segment.role === 'refund')
  if (!origin || !relay || !destination || !refund) {
    throw new Error('Near Intents transaction graph is incomplete')
  }
  return relay.status === 'final' && destination.status === 'final' ? null : binding
}

export function resolveNearIntentsSettlement(
  binding: NearIntentsTransactionBinding,
  observation: NearIntentsStatusObservation | null
): {
  readonly updates: readonly NearIntentsSettlementUpdate[]
  readonly destination?: NearIntentsDestinationLookup
} {
  if (!observation || observation.status === 'PENDING') return { updates: [] }
  if (
    (observation.originAsset !== undefined &&
      observation.originAsset !== binding.origin.protocolAssetId) ||
    (observation.destinationAsset !== undefined &&
      observation.destinationAsset !== binding.destination.protocolAssetId)
  ) {
    throw new Error('Near Intents status does not match the persisted quote binding')
  }
  if (
    observation.status === 'SUCCESS' &&
    binding.userAction === 'transfer' &&
    observation.amountOutRaw !== binding.destination.expectedAmountRaw
  ) {
    throw new Error('Confidential settlement amount does not match the reviewed transfer')
  }

  if (observation.status === 'REFUNDED') {
    const transactionHash = observation.originTransactionHashes.at(-1)
    return {
      updates: [
        {
          role: 'refund',
          status: 'final',
          ...(transactionHash ? { evidence: { transactionHash } } : {})
        },
        { role: 'relay', status: 'failed', failureCode: 'refunded' }
      ]
    }
  }
  if (observation.status === 'FAILED') {
    return { updates: [{ role: 'relay', status: 'failed', failureCode: 'relay-failed' }] }
  }

  const evidence = { externalReference: binding.depositAddress }
  const updates: NearIntentsSettlementUpdate[] = [{ role: 'relay', status: 'final', evidence }]
  const transactionHash = observation.destinationTransactionHashes[0]
  if (transactionHash) {
    return { updates, destination: { chainId: binding.destination.chainId, transactionHash } }
  }
  if (binding.kind === 'supply') updates.push({ role: 'destination', status: 'final', evidence })
  return { updates }
}

export function resolveNearIntentsDestinationSettlement(
  transactionHash: string,
  observation: NearIntentsDestinationObservation | null | undefined
): NearIntentsSettlementUpdate {
  const { status, confirmations, requiredConfirmations } = observation ?? {
    status: 'final' as const
  }
  return {
    role: 'destination',
    status,
    evidence: {
      transactionHash,
      ...(confirmations === undefined ? {} : { confirmations }),
      ...(requiredConfirmations === undefined ? {} : { requiredConfirmations })
    }
  }
}
