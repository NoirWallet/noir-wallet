import { closeHardwareSignSurface } from '@/lib/hardware/sign-launcher'
import type {
  CombinedEvmSwapInput,
  CombinedEvmSwapProgress
} from '@/background/swap/combined-evm-swap'
import type {
  SwapApprovalContinuation,
  SwapApprovalContinuationInput,
  SwapApprovalContinuationResult
} from '@/background/swap/swap-approval-continuation'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { RheaSwapQuoteView } from '@/core/services/rhea-swap'
import { parseTransactionId, type TransactionGraph } from '@/core/transactions/domain'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { evmWalletClient } from './evm-wallet-client'
import type { QuoteDepositExecutionMode } from './quote-deposit-transfer-client'
import { isCurrentRheaSwapQuote } from './quote-review'
import { RheaSwapClientError } from './rhea-swap-client'

export interface SubmittedSwapApproval {
  readonly graph: TransactionGraph
  readonly awaitingHardwareSignature?: boolean
  readonly token: string
  readonly spender: string
  readonly amountRaw: string
  readonly owner: string
  readonly executionMode: QuoteDepositExecutionMode
}

export interface SwapApprovalIntent {
  readonly sourceAssetId?: string
  readonly destinationAssetId?: string
  readonly amountIn: string
  readonly recipientAddress: string | null | undefined
  readonly sourceMode: QuoteDepositExecutionMode
  readonly destinationMode: QuoteDepositExecutionMode
}

export interface SwapApprovalReview {
  readonly restoredQuote: RheaSwapQuoteView | null
  readonly reuseApprovedQuote: boolean
}

type SwapApprovalState =
  | { readonly kind: 'submitted'; readonly graph: TransactionGraph }
  | { readonly kind: 'waiting' | 'failed' | 'signer-ended' }

function observeSwapApproval(graph: TransactionGraph | null): SwapApprovalState {
  switch (graph?.root.status) {
    case 'signed':
    case 'broadcast':
    case 'confirming':
    case 'final':
      return { kind: 'submitted', graph }
    case 'failed':
      return { kind: 'failed' }
    default:
      return { kind: 'waiting' }
  }
}

export async function reconcileSwapApproval({
  signerEnded,
  signal,
  readGraph,
  rejectTransfer,
  hasUnsignedRequest
}: {
  readonly signerEnded: () => boolean
  readonly signal: AbortSignal
  readonly readGraph: () => Promise<TransactionGraph | null>
  readonly rejectTransfer: () => Promise<TransactionGraph>
  readonly hasUnsignedRequest: () => Promise<boolean>
}): Promise<SwapApprovalState> {
  signal.throwIfAborted()
  const observed = observeSwapApproval(await readGraph())
  signal.throwIfAborted()
  if (!signerEnded() || observed.kind !== 'waiting') return observed

  try {
    return observeSwapApproval(await rejectTransfer())
  } catch {
    signal.throwIfAborted()
    const latest = observeSwapApproval(await readGraph())
    signal.throwIfAborted()
    if (latest.kind !== 'waiting') return latest
    if (await hasUnsignedRequest()) return latest

    signal.throwIfAborted()
    const settled = observeSwapApproval(await readGraph())
    return settled.kind === 'waiting' ? { kind: 'signer-ended' } : settled
  }
}

async function request<T>(type: string, fields: Record<string, unknown>): Promise<T> {
  const response: unknown = await chrome.runtime.sendMessage({ type, ...fields })
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    const message = Reflect.get(response, 'error')
    if (typeof message === 'string') throw new RheaSwapClientError(message)
    if (Object.prototype.hasOwnProperty.call(response, 'result'))
      return Reflect.get(response, 'result') as T
  }
  throw new RheaSwapClientError('Swap continuation is unavailable')
}

export const swapApprovalContinuationClient = {
  async resume(transactionId: string, navigate: (path: string) => void) {
    if (!(await swapApprovalContinuationClient.get(transactionId).catch(() => null))) return
    const response = await chrome.runtime
      .sendMessage({ type: 'CONTINUE_SWAP_IN_PANEL', transactionId })
      .catch(() => null)
    if (response?.result === true) await closeHardwareSignSurface()
    else navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
  },
  startCombined: (input: CombinedEvmSwapInput) =>
    request<CombinedEvmSwapProgress>('START_COMBINED_EVM_SWAP', { input }),
  getCombined: (transactionId: string) =>
    request<CombinedEvmSwapProgress | null>('GET_COMBINED_EVM_SWAP', { transactionId }),
  save: (input: SwapApprovalContinuationInput) =>
    request<SwapApprovalContinuation>('SAVE_SWAP_APPROVAL_CONTINUATION', { input }),
  get: (transactionId: string) =>
    request<SwapApprovalContinuation | null>('GET_SWAP_APPROVAL_CONTINUATION', { transactionId }),
  continue: (transactionId: string) =>
    request<SwapApprovalContinuationResult>('CONTINUE_SWAP_AFTER_APPROVAL', { transactionId }),
  clear: (transactionId: string) =>
    request<void>('CLEAR_SWAP_APPROVAL_CONTINUATION', { transactionId })
}

export function getSubmittedSwapApprovalChainId(approval: SubmittedSwapApproval | null) {
  const origin = approval?.graph.segments.find(segment => segment.role === 'origin')
  return origin?.target.kind === 'onchain' ? origin.target.chainId : null
}

export async function readSubmittedSwapApprovalStatus(input: {
  walletId: string
  accountId: string
  transactionId: string
}): Promise<
  | { status: 'failed'; failure: TransactionGraph['root']['failure'] }
  | { status: 'pending' | 'final' }
> {
  const graph = await new IndexedDbTransactionRepository().get(
    { keyDomainId: parseKeyDomainId(input.walletId), accountId: parseAccountId(input.accountId) },
    parseTransactionId(input.transactionId)
  )
  if (graph?.root.status === 'failed') return { status: 'failed', failure: graph.root.failure }
  return { status: graph?.root.status === 'final' ? 'final' : 'pending' }
}

function coversApprovedAmount(amountRaw: string, approval: SubmittedSwapApproval): boolean {
  return BigInt(amountRaw) >= BigInt(approval.amountRaw)
}

export async function hasSubmittedSwapApprovalAllowance(
  chainId: string,
  approval: SubmittedSwapApproval
): Promise<boolean> {
  const allowance = await evmWalletClient.getTokenAllowance(
    chainId,
    approval.token,
    approval.spender,
    approval.owner,
    approval.executionMode
  )
  return coversApprovedAmount(allowance, approval)
}

export async function continueSubmittedSwapApproval({
  approval,
  chainId,
  continuation,
  intent,
  requestKey,
  quote,
  quoteKey
}: {
  readonly approval: SubmittedSwapApproval
  readonly chainId: string
  readonly continuation: SwapApprovalContinuation | undefined
  readonly intent: SwapApprovalIntent
  readonly requestKey: string
  readonly quote: RheaSwapQuoteView | null
  readonly quoteKey: string | null
}): Promise<SwapApprovalReview | 'pending'> {
  let restoredQuote: RheaSwapQuoteView | null = null
  if (continuation) {
    if (
      continuation.transactionId !== approval.graph.root.id ||
      continuation.sourceAssetId !== intent.sourceAssetId ||
      continuation.destinationAssetId !== intent.destinationAssetId ||
      continuation.amountIn !== intent.amountIn ||
      continuation.recipientAddress !== intent.recipientAddress ||
      continuation.sourceMode !== intent.sourceMode ||
      continuation.destinationMode !== intent.destinationMode
    ) {
      throw new Error('Swap details changed. Start a new Swap.')
    }
    const resumed = await swapApprovalContinuationClient.continue(continuation.transactionId)
    if (
      resumed.status === 'pending' ||
      !coversApprovedAmount(resumed.approval.amountRaw, approval)
    ) {
      return 'pending'
    }
    if (
      resumed.quote &&
      continuation.quoteHandle === resumed.quote.quoteHandle &&
      resumed.quote.recipient.toLowerCase() === intent.recipientAddress?.toLowerCase() &&
      isCurrentRheaSwapQuote(resumed.quote, continuation.quoteRequestKey, requestKey)
    ) {
      restoredQuote = resumed.quote
    }
  } else if (!(await hasSubmittedSwapApprovalAllowance(chainId, approval))) {
    return 'pending'
  }

  return {
    restoredQuote,
    reuseApprovedQuote:
      restoredQuote !== null || isCurrentRheaSwapQuote(quote, quoteKey, requestKey)
  }
}
