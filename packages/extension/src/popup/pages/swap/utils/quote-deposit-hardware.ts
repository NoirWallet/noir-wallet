import { isSidePanelSurface } from '@/lib/extension-display-mode'
import {
  completeHardwareExternalSignature,
  resumeHardwareExternalSignature
} from '@/services/hardware/wallet-signing'
import {
  openQuoteDepositInteraction,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositExecutionMode,
  type QuoteDepositTransferSubmission
} from '@/services/swap/quote-deposit-transfer-client'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import type { PendingRheaEvmAfterApproval } from '@/services/swap/rhea/rhea-review'
import type { SubmittedSwapApproval } from '@/popup/hooks/useSwapApprovalContinuation'
import type { Network } from '@/types'

export type QuoteDepositHardwareResult =
  | { readonly kind: 'closed' }
  | { readonly kind: 'submitted'; readonly approval: SubmittedSwapApproval }
  | {
      readonly kind: 'broadcast'
      readonly submission: QuoteDepositTransferSubmission
    }

export async function finishQuoteDepositSubmission(input: {
  readonly submission: QuoteDepositTransferSubmission
  readonly preparedTransfer: PreparedQuoteDepositTransfer
  readonly hostedSigning: boolean
  readonly pendingApproval: PendingRheaEvmAfterApproval | null
  readonly network: Network
  readonly walletId: string | null
  readonly accountId: string | null
  readonly sourceAssetId: string
  readonly destinationAssetId: string
  readonly amountIn: string
  readonly recipientAddress: string
  readonly sourceMode: QuoteDepositExecutionMode
  readonly destinationMode: QuoteDepositExecutionMode
  readonly customRecipient: boolean
  readonly quoteHandle?: string
  readonly quoteRequestKey?: string
  readonly purpose?: 'public-private-send'
  readonly networkName: string
}): Promise<QuoteDepositHardwareResult> {
  let submission = input.submission
  let result = submission.value
  if (result.status === 'external-signature-required' && input.hostedSigning) {
    const family = submission.family === 'bitcoin' ? 'bitcoin' : 'evm'
    try {
      const outcome = await completeHardwareExternalSignature({
        family,
        transactionId: result.transactionId,
        title: input.pendingApproval ? 'Approve' : 'Swap',
        network: input.networkName
      })
      if (outcome !== 'signed') {
        window.close()
        return { kind: 'closed' }
      }
    } catch (handoffError) {
      throw handoffError
    }
    result = await resumeHardwareExternalSignature(family, result.transactionId)
    submission = { ...submission, value: result } as QuoteDepositTransferSubmission
  }
  if (result.status === 'external-signature-required') {
    const approvalTransactionId = result.transactionId
    const fromSidePanel = isSidePanelSurface(window.location.search)
    let signer: Awaited<ReturnType<typeof openQuoteDepositInteraction>>
    try {
      if (input.pendingApproval) {
        if (
          submission.family !== 'evm' ||
          !input.walletId ||
          !input.accountId ||
          !input.recipientAddress
        ) {
          throw new Error('Swap approval context changed. Review the Swap again.')
        }
        await swapApprovalContinuationClient.save({
          transactionId: approvalTransactionId,
          network: input.network,
          walletId: input.walletId,
          accountId: input.accountId,
          chainId: input.preparedTransfer.source.chain.chain.id,
          token: input.pendingApproval.approval.token,
          spender: input.pendingApproval.approval.spender,
          owner: input.preparedTransfer.source.refundAddress,
          amountRaw: input.pendingApproval.approval.amountRaw,
          sourceAssetId: input.sourceAssetId,
          destinationAssetId: input.destinationAssetId,
          amountIn: input.amountIn,
          recipientAddress: input.recipientAddress,
          sourceMode: input.sourceMode,
          destinationMode: input.destinationMode,
          customRecipient: input.customRecipient,
          ...(input.quoteHandle ? { quoteHandle: input.quoteHandle } : {}),
          ...(input.quoteRequestKey ? { quoteRequestKey: input.quoteRequestKey } : {}),
          ...(input.purpose ? { purpose: input.purpose } : {})
        })
      }
      signer = await openQuoteDepositInteraction(submission, fromSidePanel)
    } catch (handoffError) {
      if (input.pendingApproval) {
        await swapApprovalContinuationClient.clear(approvalTransactionId).catch(() => {})
      }
      throw handoffError
    }
    if (
      signer.canResumeInteraction &&
      submission.family === 'evm' &&
      input.pendingApproval &&
      fromSidePanel
    ) {
      return {
        kind: 'submitted',
        approval: {
          graph: result.graph,
          owner: input.preparedTransfer.source.refundAddress,
          executionMode: input.sourceMode,
          signer: { ...signer, expiresAt: result.expiresAt },
          ...input.pendingApproval.approval
        }
      }
    }
    window.close()
    return { kind: 'closed' }
  }
  return {
    kind: 'broadcast',
    submission: { ...submission, value: result } as QuoteDepositTransferSubmission
  }
}
