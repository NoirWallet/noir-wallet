import type { CombinedEvmSwapProgress } from '@/core/swap/swap-approval-types'
import type { ActivityItem } from '@/core/activity'
import type { ZcashTransactionResult } from '@/core/transactions/transaction-result'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { runWalletConfirm } from '@/services/hardware/wallet-signing'
import {
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer
} from '@/services/swap/quote-deposit-transfer-client'
import { resolveQuoteBroadcast, startCombinedQuoteApproval } from '@/services/swap/quote-approval'
import type { PendingRheaEvmAfterApproval } from '@/services/swap/rhea/rhea-review'
import {
  resolveZcashDepositOutcome,
  type QuoteSubmissionRoute,
  type QuoteSubmissionScope
} from '@/services/swap/quote-payment'
import type { RheaSwapQuoteView, RheaSwapToken } from '@/services/swap/rhea'
import { finishQuoteDepositSubmission } from '@/popup/pages/swap/utils/quote-deposit-hardware'
import type { SubmittedSwapApproval } from './useSwapApprovalContinuation'
import { isZcashSendSyncRequired } from './useZcashSendSyncRecovery'

export interface SubmittedQuote {
  txHash?: string
  transactionId?: string
  originChain?: string
  initialActivity?: ActivityItem
  signedOrder?: boolean
  accountKey?: string
  fee?: string
  zcashResult?: ZcashTransactionResult
}

export function recoverZcashSyncRequired(error: unknown, retryFee: () => void): boolean {
  if (!isZcashSendSyncRequired(error)) return false
  zcashWalletRuntimeClient.requestSync()
  retryFee()
  return true
}

export function finishZcashQuoteDeposit(
  outcome: ReturnType<typeof resolveZcashDepositOutcome>,
  fee: string,
  actions: {
    navigate: (result: SubmittedQuote) => void
    refresh: () => void
    retryFee: () => void
    showError: (message: string) => void
    timeoutMessage: string
  }
) {
  switch (outcome.step) {
    case 'submitted':
      return actions.navigate({ ...outcome.result, originChain: 'zcash', fee })
    case 'result':
      return actions.navigate({ accountKey: outcome.data.accountKey, zcashResult: outcome.data })
    case 'interaction-required':
      return window.close()
    case 'sync-required':
      zcashWalletRuntimeClient.requestSync()
      return actions.retryFee()
    case 'refresh-fee':
      return actions.refresh()
    case 'timeout':
      return actions.showError(actions.timeoutMessage)
    case 'error':
      if (outcome.error) actions.showError(outcome.error)
      return
    case 'cancelled':
      return
  }
}

export function presentSubmittedQuote(
  result: SubmittedQuote,
  network: QuoteSubmissionScope['network']
) {
  return {
    originTxHash: result.txHash,
    activityTransactionId: result.transactionId,
    signedOrder: result.signedOrder,
    ...(result.initialActivity
      ? { initialActivity: result.initialActivity, initialActivityNetwork: network }
      : {}),
    ...(result.accountKey
      ? {
          zcashAccountKey: result.accountKey,
          zcashTransactionId: result.transactionId,
          fee: result.fee
        }
      : {})
  }
}

type ApprovalUpdate =
  | { preparedTransfer: null }
  | { viewStep: 'input'; quote: null; review: null; quoteError: string }
  | ReturnType<typeof approvalPending>
  | ReturnType<typeof combinedApprovalPending>

export function combinedApprovalPending(combinedProgress: CombinedEvmSwapProgress) {
  return {
    preparedTransfer: null,
    pendingApproval: null,
    combinedProgress,
    viewStep: 'approval-pending' as const
  }
}

export function approvalPending(submittedApproval: SubmittedSwapApproval) {
  return { submittedApproval, pendingApproval: null, viewStep: 'approval-pending' as const }
}

export async function submitPreparedQuote(
  scope: QuoteSubmissionScope & { hostedSigning: boolean },
  route: QuoteSubmissionRoute,
  preparedTransfer: PreparedQuoteDepositTransfer,
  state: {
    tokenIn: RheaSwapToken | null
    tokenOut: RheaSwapToken | null
    quote: RheaSwapQuoteView | null
    pendingApproval: PendingRheaEvmAfterApproval | null
  },
  patch: (update: ApprovalUpdate) => void
) {
  const { pendingApproval } = state
  const combined = startCombinedQuoteApproval(preparedTransfer, pendingApproval, route.sourceMode)
  if (combined) {
    patch(combinedApprovalPending(await combined))
    return
  }
  const submission = await runWalletConfirm(scope.hostedSigning, () =>
    quoteDepositTransferClient.approve(preparedTransfer, scope, route.sourceMode)
  )
  patch({ preparedTransfer: null })
  const finished = await finishQuoteDepositSubmission({
    ...scope,
    ...route,
    submission,
    preparedTransfer,
    pendingApproval,
    sourceAssetId: state.tokenIn?.assetId ?? '',
    destinationAssetId: state.tokenOut?.assetId ?? '',
    quoteHandle: state.quote?.quoteHandle,
    networkName: preparedTransfer.source.chain.chain.displayName
  })
  if (finished.kind === 'closed') return
  if (finished.kind === 'submitted') {
    patch(approvalPending(finished.approval))
    return
  }
  const result = resolveQuoteBroadcast(
    finished.submission.value,
    route,
    preparedTransfer.source.refundAddress,
    pendingApproval
  )
  if (result.error) {
    patch({ viewStep: 'input', quote: null, review: null, quoteError: result.error })
    return
  }
  if (result.approval) {
    patch(approvalPending(result.approval))
    return
  }
  return result
}
