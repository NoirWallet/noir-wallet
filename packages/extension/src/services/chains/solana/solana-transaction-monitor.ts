import { parseChainId } from '@/core/chains/registry'
import { NativeTransferProviderError } from '@/core/dapp/native-transfer-provider'
import type { TransactionEventId, TransactionSegmentEvent } from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'

import {
  OnchainTransactionMonitor,
  type TransactionMonitorResult
} from '@/services/chains/transaction-monitor'
import type {
  SolanaReadRpc,
  SolanaRpcCommitment,
  SolanaSignatureStatus
} from '@/infrastructure/chains/solana/solana-rpc-types'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'

export interface SolanaTransactionMonitorOptions {
  readonly repository: TransactionRepository
  readonly chainId: string
  readonly rpc: Pick<SolanaReadRpc, 'getSignatureStatus'>
  readonly now?: () => number
  readonly createEventId?: () => string
}

export type SolanaTransactionMonitorResult = TransactionMonitorResult

const commitmentRank = { processed: 0, confirmed: 1, finalized: 2 } satisfies Record<
  SolanaRpcCommitment,
  number
>
const CONFIRMATION_TIMEOUT_MS = 60_000
const CONFIRMATION_POLL_MS = 500

export async function waitForSolanaCommitment(
  rpc: Pick<SolanaReadRpc, 'getSignatureStatus'>,
  signature: string,
  commitment: SolanaRpcCommitment
): Promise<void> {
  const deadline = Date.now() + CONFIRMATION_TIMEOUT_MS
  while (Date.now() < deadline) {
    const { status } = await solanaTransactionNetworkAdapter.getTransactionStatus(rpc, signature)
    if (status === 'failed') {
      throw new NativeTransferProviderError(-32603, 'The Solana transaction failed on-chain.')
    }
    if (status !== 'unknown' && commitmentRank[status] >= commitmentRank[commitment]) return
    await new Promise<void>(resolve => setTimeout(resolve, CONFIRMATION_POLL_MS))
  }
  throw new NativeTransferProviderError(
    -32603,
    `Solana transaction did not reach ${commitment} before the confirmation timeout.`
  )
}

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
      observe: hash => solanaTransactionNetworkAdapter.getTransactionStatus(rpc, hash),
      eventForStatus
    })
  }
}
