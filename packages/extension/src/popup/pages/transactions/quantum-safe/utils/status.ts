import type { TransactionResult } from '@/popup/hooks/useTransaction'
import { maxAttempts } from './format'

export function resolveMigrationStatus(input: {
  readonly busy: 'max' | 'review' | 'submit' | null
  readonly result: TransactionResult | null
  readonly attempt: number
  readonly transaction:
    | {
        readonly txHash?: string
        readonly submissionUnknown?: true
        readonly status?: string
        readonly failureReason?: string
      }
    | undefined
}) {
  const showingResult = input.busy === 'submit' || Boolean(input.result)
  const txHash = input.transaction?.txHash || input.result?.txHash
  const confirmed = input.transaction?.status === 'success' && Boolean(txHash)
  const broadcast = Boolean(txHash) && !input.transaction?.submissionUnknown
  const uncertain =
    !broadcast &&
    input.transaction?.status !== 'failed' &&
    (input.transaction?.submissionUnknown ||
      (input.result?.step === 'pending' && input.busy !== 'submit'))
  const failed =
    !confirmed &&
    !uncertain &&
    (input.result?.step === 'failed' || input.transaction?.status === 'failed')
  const hasSubmission = Boolean(txHash || input.transaction?.submissionUnknown)
  const retry = failed && !hasSubmission && input.attempt < maxAttempts

  return {
    showingResult,
    txHash,
    confirmed,
    broadcast,
    uncertain,
    failed,
    hasSubmission,
    retry
  }
}
