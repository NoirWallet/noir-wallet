import { MultisigChainTipError, type MultisigChainTipFailure } from './production-review'
import { MultisigSendError, type MultisigSendErrorCode } from './send-errors'

/** The Worker step a multisig preparation was running when it failed. */
export type MultisigPrepareStage =
  | 'account'
  | 'recipient'
  | 'fee'
  | 'sync'
  | 'chain'
  | 'build'
  | 'review'

const STAGE_CODES: Readonly<Record<MultisigPrepareStage, MultisigSendErrorCode>> = {
  account: 'signing_account_unavailable',
  recipient: 'recipient_unsupported',
  fee: 'fee_quote_unavailable',
  sync: 'wallet_sync_failed',
  chain: 'chain_tip_unverified',
  build: 'transaction_build_failed',
  review: 'transaction_review_failed'
}

export const CHAIN_TIP_CODES: Readonly<Record<MultisigChainTipFailure, MultisigSendErrorCode>> = {
  unreachable: 'chain_node_unreachable',
  unverified: 'chain_tip_unverified',
  unsupported: 'chain_policy_unsupported'
}

/** Reduces a preparation failure to a public category; engine and RPC text stops here. */
export function classifyMultisigPrepareFailure(
  stage: MultisigPrepareStage,
  error: unknown
): MultisigSendError {
  if (error instanceof MultisigSendError) return error
  if (error instanceof MultisigChainTipError)
    return new MultisigSendError(CHAIN_TIP_CODES[error.reason])
  const text = error instanceof Error ? error.message : String(error)
  if (stage === 'build' && /insufficient/i.test(text))
    return new MultisigSendError('insufficient_funds')
  return new MultisigSendError(STAGE_CODES[stage])
}
