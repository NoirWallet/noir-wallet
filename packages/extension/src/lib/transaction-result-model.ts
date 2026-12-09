import type { Transaction } from '@/types/wallet'
import type { TransactionStep } from '@/popup/hooks/useTransaction'
import { isZcashConfirmationDelayed } from './transaction-status'

export type ZcashResultStep = TransactionStep | 'confirmation_pending'

export function resolveZcashResultView(
  result: { step: TransactionStep; txHash?: string; timestamp?: number },
  record?: Transaction
): { step: ZcashResultStep; txHash?: string; timestamp?: number } {
  let step: ZcashResultStep = result.step
  if (record && isZcashConfirmationDelayed(record)) step = 'confirmation_pending'
  else if (record?.status === 'success' || record?.status === 'failed') step = record.status
  else if (record?.status === 'confirming') step = 'confirming'
  else if (record?.txHash && (step === 'idle' || step === 'pending')) step = 'submitted'
  return {
    step,
    txHash: record?.txHash || result.txHash,
    timestamp: record?.timestamp ?? result.timestamp
  }
}
