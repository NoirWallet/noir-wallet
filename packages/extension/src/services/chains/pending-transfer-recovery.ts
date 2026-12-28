import type {
  TransactionAccountScope,
  TransactionGraph,
  TransactionId
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import { hasReachedTransactionStatus } from './pending-transaction-persistence'

export interface PendingBroadcastRecoveryResult {
  readonly attempted: number
  readonly broadcast: number
  readonly pending: number
  readonly errors: number
}

export async function resumeSignedTransfers<SignedTransfer>(
  signed: readonly SignedTransfer[],
  submit: (transfer: SignedTransfer) => Promise<{
    readonly status: 'broadcast' | 'signed-pending-broadcast'
  }>
): Promise<PendingBroadcastRecoveryResult> {
  let broadcast = 0
  let pending = 0
  let errors = 0
  for (const transfer of signed) {
    try {
      const result = await submit(transfer)
      if (result.status === 'broadcast') broadcast += 1
      else pending += 1
    } catch {
      errors += 1
    }
  }
  return Object.freeze({ attempted: signed.length, broadcast, pending, errors })
}
export async function findBroadcastSubmission(
  repository: TransactionRepository,
  scope: TransactionAccountScope,
  transactionId: TransactionId
): Promise<Readonly<{ status: 'broadcast'; graph: TransactionGraph }> | null> {
  const graph = await repository.get(scope, transactionId)
  const origin = graph?.segments.find(segment => segment.role === 'origin')
  if (
    !graph ||
    !origin ||
    origin.status === 'failed' ||
    !hasReachedTransactionStatus(origin.status, 'broadcast')
  ) {
    return null
  }
  return Object.freeze({ status: 'broadcast', graph })
}
