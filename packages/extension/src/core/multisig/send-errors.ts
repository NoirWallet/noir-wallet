/** Only these public failure categories may cross the page messaging boundary. */
const messages = {
  signing_unavailable: 'Multisig signing is unavailable. Review this action again.',
  journal_unavailable:
    'Signing history could not be read or saved. Reopen the wallet and try again.',
  intent_not_settleable:
    'A previous signing record needs recovery. Check Activity before trying again.',
  credential_not_bound: 'Your wallet session needs to be unlocked again.',
  account_not_initialized: 'This account is still getting ready. Try again shortly.',
  fee_quote_unavailable: 'The network fee quote is unavailable. Please try again.',
  fee_quote_timeout: 'The network fee quote timed out. Please try again.',
  worker_unavailable: 'The signing runtime is unavailable. Reopen the wallet and try again.',
  roster_unavailable: 'The signing device list is unavailable. Prepare this transfer again.',
  session_initialization_failed:
    'Signing recovery could not finish. Reopen the wallet and try again.',
  recipient_unsupported:
    'Multisig accounts can only send to a unified address with an Orchard receiver.',
  signing_account_unavailable:
    'This multisig account is not ready in the wallet. Reopen the wallet and try again.',
  wallet_sync_failed:
    'The wallet could not sync before building the transfer. Check your connection and try again.',
  chain_node_unreachable:
    'The Zcash node that verifies the chain tip could not be reached. Try again later.',
  chain_tip_unverified:
    'The Zcash node did not report a fully synced, recent chain tip. Try again shortly.',
  chain_policy_unsupported:
    'This wallet version does not support multisig signing at the current network upgrade.',
  insufficient_funds: 'Not enough spendable balance for this amount and the network fee.',
  transaction_build_failed:
    'The transfer could not be built. Wait for sync to finish and try again.',
  transaction_review_failed:
    'The built transfer did not pass the wallet review. Prepare this transfer again.',
  preparation_timeout: 'Preparing the transfer timed out. Please try again.',
  wallet_sync_busy: 'The wallet is still syncing. Wait a moment, then confirm again.',
  signed_session_lost:
    'The wallet runtime no longer holds the signed session, so this transfer cannot be finalized.',
  finalization_wallet_busy: 'The wallet was busy with another operation when finalization started.',
  wallet_recovery_required:
    'The local wallet data needs recovery before a multisig transfer can be finalized.',
  signed_review_rejected:
    'The signed transfer no longer passes the wallet review. It may have expired or the chain may have changed.',
  transaction_proof_failed: 'The proof for the signed transfer could not be generated.',
  transaction_store_failed: 'The signed transfer could not be stored in the wallet.',
  transaction_finalize_failed: 'The wallet runtime could not finalize the signed transfer.',
  finalization_record_failed: 'The finalization progress could not be recorded.',
  wallet_snapshot_failed: 'The wallet data could not be saved after finalizing the transfer.'
} as const

export type MultisigSendErrorCode = keyof typeof messages

/**
 * A Worker or Offscreen failure reaches Background as its message alone, so a preparation or
 * finalization category survives that hop only as its own fixed public text. Categories outside
 * this list keep their fallback.
 */
const runtimeFailureCodes = new Map<string, MultisigSendErrorCode>(
  (
    [
      'fee_quote_unavailable',
      'recipient_unsupported',
      'signing_account_unavailable',
      'wallet_sync_failed',
      'chain_node_unreachable',
      'chain_tip_unverified',
      'chain_policy_unsupported',
      'insufficient_funds',
      'transaction_build_failed',
      'transaction_review_failed',
      'finalization_wallet_busy',
      'wallet_recovery_required',
      'signed_review_rejected',
      'transaction_proof_failed',
      'transaction_store_failed',
      'transaction_finalize_failed',
      'finalization_record_failed',
      'wallet_snapshot_failed'
    ] as const
  ).map(code => [messages[code], code])
)

export function isMultisigSendErrorCode(value: unknown): value is MultisigSendErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(messages, value)
}

export class MultisigSendError extends Error {
  constructor(readonly code: MultisigSendErrorCode) {
    super(messages[code])
    this.name = 'MultisigSendError'
  }
}

export function decodeMultisigSendError(code: unknown): MultisigSendError {
  return new MultisigSendError(isMultisigSendErrorCode(code) ? code : 'signing_unavailable')
}

export function getMultisigSendErrorCode(error: unknown): MultisigSendErrorCode | null {
  return error instanceof MultisigSendError && isMultisigSendErrorCode(error.code)
    ? error.code
    : null
}

export function toMultisigSendError(
  error: unknown,
  fallback: MultisigSendErrorCode = 'signing_unavailable'
): MultisigSendError {
  const code = getMultisigSendErrorCode(error)
  if (code) return new MultisigSendError(code)
  // Legacy Worker failures have fixed messages; never forward arbitrary engine/RPC text.
  if (error instanceof Error) {
    const runtimeCode = runtimeFailureCodes.get(error.message)
    if (runtimeCode) return new MultisigSendError(runtimeCode)
    if (
      [
        'Wallet credential session is locked',
        'Wallet is locked',
        'Credential is not unlocked'
      ].includes(error.message)
    )
      return new MultisigSendError('credential_not_bound')
    if (error.message === 'Account not initialized')
      return new MultisigSendError('account_not_initialized')
  }
  return new MultisigSendError(fallback)
}

export function getMultisigSendErrorMessage(error: unknown): string {
  const safe = toMultisigSendError(error)
  return `${safe.message} (${safe.code})`
}
