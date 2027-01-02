import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { resumeHardwareExternalSignature } from '@/services/hardware/wallet-signing'
import {
  completeHardwareExternalSignature,
  openMultichainHardwareSignTab
} from '@/popup/lib/wallet-signing'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import {
  quoteDepositSigningRequest,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositTransferSubmission
} from '@/services/swap/quote-deposit-transfer-client'
import { handoffSwapApprovalWithContinuation } from '@/services/swap/swap-approval-continuation-client'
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
    const { family, transactionId } = quoteDepositSigningRequest(submission)
    const outcome = await completeHardwareExternalSignature({
      family,
      transactionId,
      title: input.pendingApproval ? 'Approve' : 'Swap',
      network: input.networkName
    })
    if (outcome !== 'signed') {
      window.close()
      return { kind: 'closed' }
    }
    result = await resumeHardwareExternalSignature(family, transactionId)
    submission = { ...submission, value: result } as QuoteDepositTransferSubmission
  }
  if (result.status === 'external-signature-required') {
    const fromSidePanel = isSidePanelSurface(window.location.search)
    const openSigner = () => {
      const { family, transactionId } = quoteDepositSigningRequest(submission)
      return openMultichainHardwareSignTab(transactionId, family, fromSidePanel)
    }
    const signer = input.pendingApproval
      ? await handoffSwapApprovalWithContinuation(
          {
            family: submission.family,
            transactionId: result.transactionId,
            network: input.network,
            walletId: input.walletId,
            accountId: input.accountId,
            chainId: input.preparedTransfer.source.chain.chain.id,
            owner: input.preparedTransfer.source.refundAddress,
            ...input.pendingApproval.approval,
            sourceAssetId: input.sourceAssetId,
            destinationAssetId: input.destinationAssetId,
            amountIn: input.amountIn,
            recipientAddress: input.recipientAddress,
            sourceMode: input.sourceMode,
            destinationMode: input.destinationMode,
            customRecipient: input.customRecipient,
            quoteHandle: input.quoteHandle,
            quoteRequestKey: input.quoteRequestKey,
            purpose: input.purpose
          },
          openSigner
        )
      : await openSigner()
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
