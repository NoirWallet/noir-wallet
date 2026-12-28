import { parseNearAccountId } from '@/core/chains/near'
import { parseChainId } from '@/core/chains/registry'
import type { TransactionEventId, TransactionSegmentEvent } from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'

import {
  OnchainTransactionMonitor,
  type TransactionMonitorResult
} from '@/services/chains/transaction-monitor'
import type {
  NearReadRpc,
  NearTransactionStatus
} from '@/infrastructure/chains/near/near-rpc-types'
import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'

export interface NearTransactionMonitorOptions {
  readonly repository: TransactionRepository
  readonly chainId: string
  readonly rpc: Pick<NearReadRpc, 'getTransactionStatus'>
  readonly now?: () => number
  readonly createEventId?: () => string
}

export type NearTransactionMonitorResult = TransactionMonitorResult

function eventForStatus(
  status: NearTransactionStatus,
  transactionHash: string,
  eventId: TransactionEventId,
  observedAt: number
): TransactionSegmentEvent | null {
  if (status.status === 'unknown') return null
  if (status.status === 'failed') {
    return Object.freeze({
      id: eventId,
      status: 'failed',
      cause: 'reconciliation',
      observedAt,
      evidence: Object.freeze({ transactionHash, confirmations: 1, requiredConfirmations: 1 }),
      failure: Object.freeze({ code: 'reverted', occurredAt: observedAt })
    })
  }
  return Object.freeze({
    id: eventId,
    status: status.status === 'final' ? 'final' : 'confirming',
    cause: 'reconciliation',
    observedAt,
    evidence: Object.freeze({
      transactionHash,
      confirmations: status.status === 'final' ? 1 : 0,
      requiredConfirmations: 1
    })
  })
}

export class NearTransactionMonitor extends OnchainTransactionMonitor<NearTransactionStatus> {
  constructor(options: NearTransactionMonitorOptions) {
    const chain = parseChainId(options.chainId)
    if (chain.namespace !== 'near') throw new Error('NEAR monitor requires a NEAR chain')
    const { rpc, repository, now, createEventId } = options
    super({
      repository,
      chainId: chain.id,
      namespace: 'near',
      label: 'NEAR',
      scopeLimitError: 'NEAR transaction monitor account scope limit exceeded',
      missingHashError: 'Monitored NEAR transaction has no hash',
      now,
      createEventId,
      observe: (hash, graph) => {
        const signerId = parseNearAccountId(
          graph.root.intent?.sender?.address,
          'Monitored NEAR transaction signer account ID'
        )
        return nearTransactionNetworkAdapter.getTransactionStatus(rpc, hash, signerId)
      },
      eventForStatus
    })
  }
}
