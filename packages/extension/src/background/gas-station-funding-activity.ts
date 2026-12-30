import { parseAccountId } from '@/core/accounts/domain'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  parseTransactionEventId,
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionGraph
} from '@/core/transactions/domain'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { isGasStationFundingActivityGraph } from '@/infrastructure/persistence/repositories/transaction-repository-support'
import type { TransactionRepository } from '@/ports/repositories'
import { gasStationFundingReference, type GasStationFundingTask } from './gas-station-funding-task'

export function createGasStationFundingActivityGraph(
  task: Pick<
    GasStationFundingTask,
    'id' | 'keyDomainId' | 'accountId' | 'chainId' | 'transactionId' | 'segmentId' | 'activity'
  >,
  now: number
): TransactionGraph {
  const chainId = parseChainId(task.chainId)
  const assetId = parseAssetId(task.activity.assetId)
  const feeAssetId = parseAssetId(task.activity.feeAssetId)
  const transactionId = parseTransactionId(task.transactionId)
  const segmentId = parseTransactionSegmentId(task.segmentId)
  const intent = task.activity
  return parseTransactionGraph({
    root: {
      id: transactionId,
      scope: {
        keyDomainId: parseKeyDomainId(task.keyDomainId),
        accountId: parseAccountId(task.accountId)
      },
      kind: intent.kind,
      status: 'created',
      segmentIds: [segmentId],
      createdAt: now,
      updatedAt: now,
      revision: 0,
      intent: {
        schemaVersion: 1,
        direction:
          intent.senderAddress.toLowerCase() === intent.recipientAddress.toLowerCase()
            ? 'self'
            : 'outgoing',
        primaryAmount: {
          assetId: assetId.id,
          amountRaw: intent.amountRaw
        },
        feeLimit: {
          assetId: feeAssetId.id,
          amountRaw: intent.feeLimitRaw
        },
        sender: {
          chainId: chainId.id,
          address: intent.senderAddress
        },
        recipient: {
          chainId: parseChainId(intent.recipientChainId).id,
          address: intent.recipientAddress
        }
      }
    },
    segments: [
      {
        id: segmentId,
        transactionId,
        role: 'origin',
        target: {
          kind: 'onchain',
          chainId: chainId.id
        },
        status: 'created',
        requiredForFinality: true,
        dependsOn: [],
        createdAt: now,
        updatedAt: now,
        revision: 0,
        evidence: {
          externalReference: gasStationFundingReference(task.id)
        }
      }
    ]
  })
}

export async function createGasStationFundingActivity(
  repository: TransactionRepository,
  task: GasStationFundingTask,
  now: number
): Promise<TransactionGraph> {
  const graph = createGasStationFundingActivityGraph(task, now)
  const created = await writeLocalActivity('create', repository, graph)
  if (created.status === 'id-conflict') {
    throw new Error('Gas Station funding activity ID conflict')
  }
  return created.graph
}

export async function retireGasStationFundingActivity(
  repository: TransactionRepository,
  task: Pick<GasStationFundingTask, 'keyDomainId' | 'accountId' | 'transactionId'>
): Promise<void> {
  const scope = {
    keyDomainId: parseKeyDomainId(task.keyDomainId),
    accountId: parseAccountId(task.accountId)
  }
  const transactionId = parseTransactionId(task.transactionId)
  const graph = await repository.get(scope, transactionId)
  if (!graph || graph.root.status !== 'created' || !isGasStationFundingActivityGraph(graph)) return
  await repository.deleteUnsignedGasStationActivity(scope, transactionId)
}

export async function failGasStationFundingActivity(
  repository: TransactionRepository,
  task: GasStationFundingTask,
  now: number,
  code: 'expired' | 'invalid' | 'unknown' = 'unknown'
): Promise<void> {
  const scope = {
    keyDomainId: parseKeyDomainId(task.keyDomainId),
    accountId: parseAccountId(task.accountId)
  }
  const transactionId = parseTransactionId(task.transactionId)
  const graph = await repository.get(scope, transactionId)
  if (!graph || graph.root.status === 'final' || graph.root.status === 'failed') return
  const origin = graph.segments.find(segment => segment.role === 'origin')
  if (!origin) return
  await writeLocalActivity('applySegmentEvent', repository, {
    scope,
    transactionId,
    segmentId: origin.id,
    expectedRootRevision: graph.root.revision,
    expectedSegmentRevision: origin.revision,
    event: {
      id: parseTransactionEventId(`event:gas-station:${task.id}:failed`),
      status: 'failed',
      cause: 'failure',
      observedAt: now,
      failure: { code, occurredAt: now }
    }
  }).catch(async () => {
    const current = await repository.get(scope, transactionId)
    if (!current || current.root.status === 'final' || current.root.status === 'failed') return
    const currentOrigin = current.segments.find(segment => segment.role === 'origin')
    if (!currentOrigin) return
    await writeLocalActivity('applySegmentEvent', repository, {
      scope,
      transactionId,
      segmentId: currentOrigin.id,
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: currentOrigin.revision,
      event: {
        id: parseTransactionEventId(`event:gas-station:${task.id}:failed:${now}`),
        status: 'failed',
        cause: 'failure',
        observedAt: now,
        failure: { code, occurredAt: now }
      }
    })
  })
}
