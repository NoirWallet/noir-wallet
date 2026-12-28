import { parseChainId } from '@/core/chains/registry'
import type { TransactionEventId, TransactionSegmentEvent } from '@/core/transactions/domain'
import type { TransactionRepository } from '@/ports/repositories'

import {
  OnchainTransactionMonitor,
  type TransactionMonitorResult
} from '@/services/chains/transaction-monitor'
import type {
  SolanaReadRpc,
  SolanaSignatureStatus
} from '@/infrastructure/chains/solana/solana-rpc-types'

export interface SolanaTransactionMonitorOptions {
  readonly repository: TransactionRepository
  readonly chainId: string
  readonly rpc: Pick<SolanaReadRpc, 'getSignatureStatus'>
  readonly now?: () => number
  readonly createEventId?: () => string
}

export type SolanaTransactionMonitorResult = TransactionMonitorResult

function eventForStatus(
  status: SolanaSignatureStatus,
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
      evidence: Object.freeze({
        transactionHash,
        blockHeight: status.slot,
        confirmations: status.confirmations ?? 0,
        requiredConfirmations: 1
      }),
      failure: Object.freeze({ code: 'reverted', occurredAt: observedAt })
    })
  }
  const finalized = status.status === 'finalized'
  return Object.freeze({
    id: eventId,
    status: finalized ? 'final' : 'confirming',
    cause: 'reconciliation',
    observedAt,
    evidence: Object.freeze({
      transactionHash,
      blockHeight: status.slot,
      confirmations: status.status === 'processed' ? 0 : 1,
      requiredConfirmations: 1
    })
  })
}

export class SolanaTransactionMonitor extends OnchainTransactionMonitor<SolanaSignatureStatus> {
  constructor(options: SolanaTransactionMonitorOptions) {
    const chain = parseChainId(options.chainId)
    if (chain.namespace !== 'solana') throw new Error('Solana monitor requires a Solana chain')
    const { rpc, repository, now, createEventId } = options
    super({
      repository,
      chainId: chain.id,
      namespace: 'solana',
      label: 'Solana',
      scopeLimitError: 'Solana transaction monitor Account scope limit exceeded',
      missingHashError: 'Monitored Solana transaction has no signature',
      now,
      createEventId,
      observe: hash => rpc.getSignatureStatus(hash),
      eventForStatus
    })
  }
}
