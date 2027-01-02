import { getResponseErrorMessage } from '@/lib/errors'
import { isRecord } from '@/lib/record'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import type { DAppApprovalResultMessage } from '@/lib/runtime-message-security'
import { TRANSACTION_PENDING_MESSAGE } from '@/core/transactions/transaction-status-copy'
import type { ZcashTransactionResult } from '@/core/transactions/transaction-result'
import { getZcashTransactionFailureMessage } from '@/services/chains/zcash/zcash-transaction-completion'
import { readShieldDepositFee } from './dapp-approval-request'

type ApprovalFields = Omit<DAppApprovalResultMessage, 'type' | 'requestId' | 'success'>

export async function rejectPendingApproval(requestId: string | null): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_APPROVAL_RESULT',
    requestId,
    success: false
  })
  if (!isRecord(response) || response.success !== true) throw new Error('Rejection not confirmed')
}

export async function approvePendingRequest(
  requestId: string,
  fields: ApprovalFields,
  acceptShieldFeeReview = false
): Promise<
  | { status: 'accepted' }
  | { status: 'shield-fee-review'; fee: ReturnType<typeof readShieldDepositFee> }
> {
  const response: unknown = await chrome.runtime.sendMessage({
    ...fields,
    type: 'DAPP_APPROVAL_RESULT',
    requestId,
    success: true
  } satisfies DAppApprovalResultMessage)
  if (isRecord(response)) {
    if (acceptShieldFeeReview && response.review !== undefined) {
      return { status: 'shield-fee-review', fee: readShieldDepositFee(response.review) }
    }
    if (response.success === true) return { status: 'accepted' }
  }
  throw new Error(getResponseErrorMessage(response) || 'The approval could not be completed')
}

export function submitReviewedApproval(
  requestId: string,
  data: Readonly<{
    networkFee?: unknown
    networkFeeExpiresAt?: unknown
    transferPrivacyRevision?: number
    accounts?: readonly unknown[]
  }>,
  review: Readonly<{
    inlineSigning?: boolean
    hasShieldDepositFee: boolean
    privacyTransferEligible: boolean
    selectsAccounts: boolean
    selectedIds: readonly string[]
    isMultichainConnect: boolean
    selectedScopes: Readonly<Record<string, readonly string[]>>
  }>
) {
  const fields: ApprovalFields = {
    ...(review.inlineSigning ? { inlineSigning: true } : {}),
    ...(review.hasShieldDepositFee ? { feeZats: readShieldDepositFee(data).feeZats } : {}),
    ...(review.privacyTransferEligible
      ? { transferPrivacyRevision: data.transferPrivacyRevision }
      : {}),
    ...(review.selectsAccounts && (data.accounts?.length ?? 0) > 0
      ? { selectedIds: review.selectedIds }
      : {}),
    ...(review.isMultichainConnect ? { selectedScopes: review.selectedScopes } : {})
  }
  return approvePendingRequest(requestId, fields, review.hasShieldDepositFee)
}

export function pendingZcashApprovalResult(
  action: string,
  data: Readonly<{ amount?: string; to?: string }>
): ZcashTransactionResult {
  return {
    type: 'zcash',
    step: 'pending',
    amount: data.amount || '0',
    toAddress: action === 'shieldFunds' ? 'Shielded Pool' : data.to,
    showTo: action === 'sendTransaction'
  }
}

type ApprovalTransactionResult =
  | { step: 'submitted'; txHash: string }
  | { step: 'pending' | 'failed'; error: string }

export function subscribeToApprovalTransactionResult(
  requestId: string,
  onResult: (result: ApprovalTransactionResult) => void
): () => void {
  const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (
      getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker' ||
      !isRecord(message) ||
      message.type !== 'DAPP_TX_RESULT' ||
      message.requestId !== requestId
    )
      return
    const { success, txHash, completionPending, error } = message
    if (success === true && typeof txHash === 'string' && txHash) {
      unsubscribe()
      onResult({ step: 'submitted', txHash })
    } else if (success === false) {
      unsubscribe()
      onResult(
        completionPending === true
          ? { step: 'pending', error: TRANSACTION_PENDING_MESSAGE }
          : { step: 'failed', error: getZcashTransactionFailureMessage(error) }
      )
    }
  }
  const unsubscribe = () => chrome.runtime.onMessage.removeListener(listener)
  chrome.runtime.onMessage.addListener(listener)
  return unsubscribe
}

/** Sends what the user confirmed in an approval window; the answer is the Background's `data`. */
export async function submitApprovalWindow(requestId: string, payload: unknown): Promise<unknown> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_APPROVAL_SUBMIT',
    requestId,
    payload
  })
  if (typeof response !== 'object' || response === null || !('data' in response)) {
    throw new Error(
      getResponseErrorMessage(response) ?? 'Noir Wallet could not finish the request.'
    )
  }
  return response.data
}
