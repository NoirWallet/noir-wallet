import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { isGasStationFundingActivityGraph } from '@/infrastructure/persistence/repositories/transaction-repository-support'
import type { ChainAccountId } from '@/core/accounts/domain'
import type { AssetId, ChainId } from '@/core/chains/domain'
import {
  applyTransactionGraphEvent,
  bindNearIntentsTransactionGraph,
  parseTransactionEventId,
  parseTransactionGraph,
  type NearIntentsGraphSegmentIds,
  type NearIntentsTransactionBinding,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionId,
  type TransactionLifecycleStatus,
  type TransactionSegment,
  type TransactionSegmentEvent,
  type TransactionSegmentId
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/ports/repositories'

const STATUS_RANK: Readonly<Record<Exclude<TransactionLifecycleStatus, 'failed'>, number>> =
  Object.freeze({
    created: 0,
    prepared: 1,
    approved: 2,
    signed: 3,
    broadcast: 4,
    confirming: 5,
    final: 6
  })

interface PendingTransactionReference {
  readonly transactionId: TransactionId
  readonly segmentId: TransactionSegmentId
}

interface ScopedTransactionReference extends PendingTransactionReference {
  readonly scope: TransactionAccountScope
}

interface SignedTransactionReference extends ScopedTransactionReference {
  readonly transactionHash: string
}

export interface PreparedTransferGraphReference extends ScopedTransactionReference {
  readonly createdAt: number
  readonly chainAccountId?: ChainAccountId
  readonly nearIntents?: Readonly<{
    binding: NearIntentsTransactionBinding
    segmentIds: NearIntentsGraphSegmentIds
  }>
}

export function createPreparedTransferGraph(
  reference: PreparedTransferGraphReference,
  transfer: {
    readonly chainId: ChainId
    readonly sender: string
    readonly recipient: string
    readonly primaryAmount: { readonly assetId: AssetId; readonly amountRaw: string }
    readonly feeLimit: { readonly assetId: AssetId; readonly amountRaw: string }
    readonly networkFee?: { readonly assetId: AssetId; readonly amountRaw: string }
  }
): TransactionGraph {
  const { transactionId, segmentId, scope, createdAt, chainAccountId, nearIntents } = reference
  const { chainId, sender, recipient, primaryAmount, feeLimit, networkFee } = transfer
  const graph = parseTransactionGraph({
    root: {
      id: transactionId,
      scope,
      kind: 'transfer',
      status: 'prepared',
      segmentIds: [segmentId],
      createdAt,
      updatedAt: createdAt,
      revision: 0,
      intent: {
        schemaVersion: 1,
        direction: sender === recipient ? 'self' : 'outgoing',
        primaryAmount,
        feeLimit,
        ...(networkFee === undefined ? {} : { networkFee }),
        sender: { chainId, address: sender },
        recipient: { chainId, address: recipient }
      }
    },
    segments: [
      {
        id: segmentId,
        transactionId,
        role: 'origin',
        target: {
          kind: 'onchain',
          chainId,
          ...(chainAccountId === undefined ? {} : { chainAccountId })
        },
        status: 'prepared',
        requiredForFinality: true,
        dependsOn: [],
        evidence: { requiredConfirmations: 1 },
        createdAt,
        updatedAt: createdAt,
        revision: 0
      }
    ]
  })
  return nearIntents
    ? bindNearIntentsTransactionGraph({
        graph,
        binding: nearIntents.binding,
        segmentIds: nearIntents.segmentIds,
        now: createdAt
      })
    : graph
}

export async function persistPendingTransactionStatus(input: {
  readonly repository: TransactionRepository
  readonly reference: ScopedTransactionReference
  readonly status: TransactionLifecycleStatus
  readonly eventId: string
  readonly observedAt: number
  readonly evidence?: TransactionSegmentEvent['evidence']
  readonly failure?: TransactionSegmentEvent['failure']
  readonly label: string
}): Promise<TransactionGraph> {
  const { repository, reference, status, label, evidence, failure } = input
  const { scope, transactionId, segmentId } = reference
  const event: TransactionSegmentEvent = Object.freeze({
    id: parseTransactionEventId(input.eventId),
    status,
    cause: status === 'failed' ? 'failure' : 'progress',
    observedAt: input.observedAt,
    ...(evidence === undefined ? {} : { evidence }),
    ...(failure === undefined ? {} : { failure })
  })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const graph = await repository.get(scope, transactionId)
    const segment = graph?.segments.find(candidate => candidate.id === segmentId)
    if (!graph || !segment) throw new Error(`Persisted ${label} transaction graph was not found`)
    if (segment.status === 'final' || segment.status === 'failed') return graph
    if (status !== 'failed' && hasReachedTransactionStatus(segment.status, status)) return graph
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope,
      transactionId,
      segmentId,
      event,
      expectedRootRevision: graph.root.revision,
      expectedSegmentRevision: segment.revision
    })
    if ((result.status === 'applied' || result.status === 'duplicate-event') && result.graph) {
      return result.graph
    }
    if (result.status === 'revision-conflict') continue
    throw new Error(`${label} transaction lifecycle update failed: ${result.status}`)
  }
  throw new Error(`${label} transaction lifecycle update conflicted twice`)
}

export function hasReachedTransactionStatus(
  current: Exclude<TransactionLifecycleStatus, 'failed'>,
  target: Exclude<TransactionLifecycleStatus, 'failed'>
): boolean {
  return STATUS_RANK[current] >= STATUS_RANK[target]
}

export function transitionPendingTransactionGraph(input: {
  readonly reference: PendingTransactionReference
  readonly graph: TransactionGraph
  readonly status: TransactionLifecycleStatus
  readonly eventId: string
  readonly observedAt: number
  readonly evidence?: TransactionSegmentEvent['evidence']
  readonly failure?: TransactionSegmentEvent['failure']
  readonly label: string
}): TransactionGraph {
  if (input.graph.root.id !== input.reference.transactionId) {
    throw new Error(`Pending ${input.label} review graph transaction ID mismatch`)
  }
  const segment = input.graph.segments.find(candidate => candidate.id === input.reference.segmentId)
  if (!segment) throw new Error(`Pending ${input.label} review graph segment was not found`)
  if (
    input.status !== 'failed' &&
    segment.status !== 'failed' &&
    hasReachedTransactionStatus(
      segment.status,
      input.status as Exclude<TransactionLifecycleStatus, 'failed'>
    )
  ) {
    return input.graph
  }
  return applyTransactionGraphEvent(input.graph, input.reference.segmentId, {
    id: parseTransactionEventId(input.eventId),
    status: input.status,
    cause: input.status === 'failed' ? 'failure' : 'progress',
    observedAt: input.observedAt,
    ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    ...(input.failure === undefined ? {} : { failure: input.failure })
  })
}

export async function persistSignedTransactionGraph(input: {
  readonly repository: TransactionRepository
  readonly reference: SignedTransactionReference
  readonly currentGraph?: TransactionGraph
  readonly loadReviewGraph: () => Promise<TransactionGraph>
  readonly validateEvidence?: (segment: TransactionSegment) => boolean
  readonly label: string
}): Promise<TransactionGraph> {
  const validates = (segment: TransactionSegment): boolean =>
    segment.evidence?.transactionHash === input.reference.transactionHash &&
    (input.validateEvidence?.(segment) ?? true)
  const existing = await input.repository.get(input.reference.scope, input.reference.transactionId)
  const graph = input.currentGraph ?? (await input.loadReviewGraph())
  const segment = graph.segments.find(candidate => candidate.id === input.reference.segmentId)
  if (graph.root.status !== 'signed' || segment?.status !== 'signed' || !validates(segment)) {
    throw new Error(`Pending ${input.label} signed transaction graph does not match recovery data`)
  }
  if (existing) {
    const stored = existing.segments.find(candidate => candidate.id === input.reference.segmentId)
    if (stored && validates(stored) && stored.status !== 'created') return existing
    if (!isGasStationFundingActivityGraph(existing)) {
      throw new Error(
        `Persisted ${input.label} signed transaction graph does not match recovery data`
      )
    }
    const replaced = await input.repository.replaceNonTerminal(graph)
    if (replaced.status !== 'applied' || !replaced.graph) {
      throw new Error(`${input.label} signed transaction ID conflict`)
    }
    return replaced.graph
  }
  const created = await writeLocalActivity('create', input.repository, graph)
  if (created.status === 'id-conflict') {
    throw new Error(`${input.label} signed transaction ID conflict`)
  }
  return created.graph
}
