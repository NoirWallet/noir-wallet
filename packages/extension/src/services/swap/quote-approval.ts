import { parseAccountId } from '@/core/accounts/domain'
import type { GasStationFundingResult } from '@/core/gas-station/funding-task'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseTransactionId, type TransactionGraph } from '@/core/transactions/domain'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import type {
  PreparedQuoteDepositTransfer,
  QuoteDepositTransferSubmission
} from './quote-deposit-transfer-client'
import type { QuoteSubmissionRoute, QuoteSubmissionScope } from './quote-payment'
import type { PendingRheaEvmAfterApproval } from './rhea/rhea-review'
import { swapApprovalContinuationClient } from './swap-approval-continuation-client'

export function startCombinedQuoteApproval(
  transfer: PreparedQuoteDepositTransfer,
  pending: PendingRheaEvmAfterApproval | null,
  executionMode: QuoteSubmissionRoute['sourceMode']
) {
  const combined = pending?.combined
  if (!combined || transfer.family !== 'evm') return null
  const { graph, review } = transfer.review
  return swapApprovalContinuationClient.startCombined({
    approvalId: graph.root.id,
    approvalFingerprint: review.payloadFingerprint.digestHex,
    binding: combined.binding,
    executionMode,
    feeBudgetWei: (combined.limit.approvalFeeWei + combined.limit.swapFeeWei).toString(),
    feeSelection: combined.feeSelection
  })
}

function submittedApproval(
  graph: TransactionGraph,
  owner: string,
  executionMode: QuoteSubmissionRoute['sourceMode'],
  pending: PendingRheaEvmAfterApproval
) {
  return { graph, owner, executionMode, ...pending.approval }
}

export function resolveQuoteBroadcast(
  result: QuoteDepositTransferSubmission['value'],
  route: QuoteSubmissionRoute,
  owner: string,
  pending: PendingRheaEvmAfterApproval | null
) {
  if (pending) {
    return result.status === 'broadcast'
      ? { approval: submittedApproval(result.graph, owner, route.sourceMode, pending) }
      : { error: 'Approval was not submitted.' }
  }
  if (!('graph' in result) || !result.graph) {
    throw new Error(
      route.kind === 'swap'
        ? 'This swap route is not ready for confirmation.'
        : 'This transfer is not ready for confirmation.'
    )
  }
  const origin = result.graph.segments.filter(segment => segment.role === 'origin').at(-1)
  return { txHash: origin?.evidence?.transactionHash, transactionId: result.graph.root.id }
}

export async function recoverFundedQuoteApproval(
  result: Extract<GasStationFundingResult, { kind: 'swap' }>,
  scope: QuoteSubmissionScope,
  owner: string,
  executionMode: QuoteSubmissionRoute['sourceMode'],
  pending: PendingRheaEvmAfterApproval | null
) {
  const { transactionId } = result
  if (result.combined) {
    const progress = await swapApprovalContinuationClient
      .getCombined(transactionId)
      .catch(() => null)
    return { progress: progress ?? { status: 'approving' as const, approvalId: transactionId } }
  }
  const { walletId, accountId } = scope
  if (!pending || !walletId || !accountId) {
    throw new Error('Swap approval context changed. Review the Swap again.')
  }
  const graph = await new IndexedDbTransactionRepository().get(
    { keyDomainId: parseKeyDomainId(walletId), accountId: parseAccountId(accountId) },
    parseTransactionId(transactionId)
  )
  if (!graph) throw new Error('Swap approval is unavailable. Review the Swap again.')
  return { approval: submittedApproval(graph, owner, executionMode, pending) }
}
