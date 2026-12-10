import type { ChainId } from '@/core/chains/domain'
import type { SigningSummary } from '@/core/keyring/domain'
import type { TransactionAccountScope, TransactionGraph } from '@/core/transactions/domain'
import type {
  EvmExternalSigningRequest,
  EvmReviewedFeeBudget,
  EvmTransferApprovalResult,
  EvmTransferSubmission
} from '@/infrastructure/chains/evm'

export type EvmTransferExecutionMode = 'main' | 'private'

export interface EvmTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: ChainId
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

export interface EvmExternalSigningRequestView extends EvmExternalSigningRequest {
  readonly chainId: ChainId
}

export interface SwapEvmTransferRouter {
  getPendingApproval(transactionId: string): Promise<EvmTransferReview | null>
  resumeBroadcast(transactionId: string): Promise<EvmTransferSubmission>
  approve(
    transactionId: string,
    payloadFingerprint: string,
    authorizeInternalSigning?: () => Promise<void>
  ): Promise<EvmTransferApprovalResult>
  getTokenAllowance(
    chainId: string,
    token: string,
    spender: string,
    expectedOwner: string,
    executionMode?: EvmTransferExecutionMode
  ): Promise<string>
  prepareContractCall(
    intent: unknown,
    feeTier?: unknown,
    rheaSwapBinding?: unknown,
    executionMode?: EvmTransferExecutionMode,
    debugRequestId?: string,
    reviewedFeeBudget?: EvmReviewedFeeBudget
  ): Promise<EvmTransferReview>
  reject(transactionId: string): Promise<TransactionGraph>
  getExternalSigningRequest(transactionId: string): Promise<EvmExternalSigningRequestView | null>
}

export interface EvmApprovalMonitor {
  init(): Promise<unknown>
  pollApprovalScope(chainId: string, scope: TransactionAccountScope): Promise<void>
}
