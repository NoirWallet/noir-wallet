import { CHAIN_TIP_CODES } from './prepare-failure'
import { MultisigChainTipError } from './production-review'
import { MultisigSendError, toMultisigSendError, type MultisigSendErrorCode } from './send-errors'

/**
 * The step a multisig finalization was running when it failed. Offscreen owns `wallet`, `barrier`,
 * `worker`, `record` and `snapshot`; the Worker owns the steps it runs inside `worker`.
 */
export type MultisigFinalizeStage =
  | 'wallet'
  | 'barrier'
  | 'worker'
  | 'account'
  | 'chain'
  | 'review'
  | 'prove'
  | 'fresh'
  | 'store'
  | 'record'
  | 'snapshot'

const STAGE_CODES: Readonly<Record<MultisigFinalizeStage, MultisigSendErrorCode>> = {
  wallet: 'finalization_wallet_busy',
  barrier: 'finalization_record_failed',
  worker: 'transaction_finalize_failed',
  account: 'signing_account_unavailable',
  chain: 'chain_tip_unverified',
  review: 'signed_review_rejected',
  prove: 'transaction_proof_failed',
  fresh: 'signed_review_rejected',
  store: 'transaction_store_failed',
  record: 'finalization_record_failed',
  snapshot: 'wallet_snapshot_failed'
}

/**
 * Reduces a finalization failure to a public category; engine and RPC text stops here. A category
 * an inner layer already assigned wins over the stage the outer layer was in.
 */
export function classifyMultisigFinalizeFailure(
  stage: MultisigFinalizeStage,
  error: unknown
): MultisigSendError {
  if (error instanceof MultisigChainTipError)
    return new MultisigSendError(CHAIN_TIP_CODES[error.reason])
  const known = toMultisigSendError(error)
  return known.code === 'signing_unavailable' ? new MultisigSendError(STAGE_CODES[stage]) : known
}
