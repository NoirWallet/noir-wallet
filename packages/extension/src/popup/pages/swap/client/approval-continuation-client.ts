import { request as sendRuntimeRequest } from '@/lib/runtime-request'
import { readRuntimeResult } from '@/background/runtime/response'
import type { TransactionGraph } from '@/core/transactions/domain'
import type {
  CombinedEvmSwapInput,
  CombinedEvmSwapProgress,
  SwapApprovalContinuation,
  SwapApprovalContinuationInput,
  SwapApprovalContinuationResult
} from '@/services/swap/types/continuation'

type LedgerSwapApprovalState =
  | { readonly kind: 'submitted'; readonly graph: TransactionGraph }
  | { readonly kind: 'waiting' | 'failed' | 'signer-ended' }

function observeLedgerSwapApproval(graph: TransactionGraph | null): LedgerSwapApprovalState {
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

export async function reconcileLedgerSwapApproval({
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
}): Promise<LedgerSwapApprovalState> {
  signal.throwIfAborted()
  const observed = observeLedgerSwapApproval(await readGraph())
  signal.throwIfAborted()
  if (!signerEnded() || observed.kind !== 'waiting') return observed

  try {
    return observeLedgerSwapApproval(await rejectTransfer())
  } catch {
    signal.throwIfAborted()
    const latest = observeLedgerSwapApproval(await readGraph())
    signal.throwIfAborted()
    if (latest.kind !== 'waiting') return latest
    if (await hasUnsignedRequest()) return latest

    signal.throwIfAborted()
    const settled = observeLedgerSwapApproval(await readGraph())
    return settled.kind === 'waiting' ? { kind: 'signer-ended' } : settled
  }
}

async function request<T>(
  type: string,
  action: string,
  fields: Record<string, unknown>
): Promise<T> {
  return readRuntimeResult(
    await sendRuntimeRequest({ type, action, ...fields }),
    'Swap continuation is unavailable'
  ) as T
}

export const swapApprovalContinuationClient = {
  startCombined: (input: CombinedEvmSwapInput) =>
    request<CombinedEvmSwapProgress>('swap/combined-evm', 'start', { input }),
  getCombined: (transactionId: string) =>
    request<CombinedEvmSwapProgress | null>('swap/combined-evm', 'get', { transactionId }),
  save: (input: SwapApprovalContinuationInput) =>
    request<SwapApprovalContinuation>('swap/continuation', 'save', { input }),
  get: (transactionId: string) =>
    request<SwapApprovalContinuation | null>('swap/continuation', 'get', { transactionId }),
  continue: (transactionId: string) =>
    request<SwapApprovalContinuationResult>('swap/continuation', 'continue', { transactionId }),
  clear: (transactionId: string) => request<void>('swap/continuation', 'clear', { transactionId })
}
