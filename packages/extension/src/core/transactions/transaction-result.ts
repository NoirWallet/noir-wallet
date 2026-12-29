import type { TransactionStep } from './transaction-step'
import type { SwapStatus } from '@/core/swap/swap-progress'
import type { CreateAddressBookContactInput } from '@/core/address-book/address-book'
import type { FundingSource, Network } from '@/types'
import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'
import type { ActivityItem } from '@/core/activity'
import type { SwapApprovalProgress, SwapReviewDetails } from '@/core/swap/swap-approval-types'
import type {
  ConfidentialFundingPhase,
  ConfidentialFundingProgress
} from './confidential-funding-progress'

interface TransactionResultScope {
  accountKey?: string
  transactionId?: string
}

type ZcashSwapLegScope = {
  [Key in keyof TransactionResultScope as `zcash${Capitalize<Key>}`]: TransactionResultScope[Key]
}

export interface ZcashTransactionResult extends TransactionResultScope {
  type: 'zcash'
  operation?: 'send' | 'move'
  step: TransactionStep
  amount: string
  fromAddress?: string
  toAddress?: string
  txHash?: string
  error?: string | null
  timestamp?: number
  customTitle?: string
  customDescription?: string
  showFrom?: boolean
  showTo?: boolean
  showTxHash?: boolean
  showTime?: boolean
  extraDetails?: Array<{ label: string; value: string }>
  saveRecipient?: CreateAddressBookContactInput & { readonly selfTransfer?: boolean }
}

interface SwapTransactionResult extends ZcashSwapLegScope {
  type: 'swap'
  activityDomain: HomeAssetDomain
  depositAddress: string
  status: SwapStatus | null
  tokenInSymbol: string
  tokenOutSymbol: string
  amountIn: string
  amountOut: string
  actionName?: string
  destinationAsset?: string
  destinationChain?: string
  originChain?: string
  originTxHash?: string
  activityTransactionId?: string
  /** Submitted graph projection for the first render, before the activity query finishes. */
  initialActivity?: ActivityItem
  initialActivityNetwork?: Network
  reviewDetails?: SwapReviewDetails & { readonly accountKey: string }
  approvalProgress?: SwapApprovalProgress
  signedOrder?: boolean
  sourceExecutionMode?: 'main' | 'private'
  rheaQuoteHandle?: string
  nativeIntentsQuoteHandle?: string
  nativeIntentsInternalDestination?: boolean
  router?: string
  approvalRequestIdAfterFunding?: string
  confidentialFunding?: Readonly<{
    planId: string
    phase: ConfidentialFundingPhase
    completed: number
    total: number
    stage: ConfidentialFundingProgress['stage']
    message: string
  }>
  /** ZEC fee paid for the on-chain leg, when known (e.g. Supply). */
  fee?: string
}

export type TransactionResultData = ZcashTransactionResult | SwapTransactionResult

export interface ZcashSendRetryDraft {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly fundingSource: FundingSource
  readonly sourceAddress?: string
  readonly toAddress: string
  readonly amount: string
  readonly memo: string
  readonly maxSelected: boolean
}

export interface ZcashSendRetry {
  readonly path: string
  readonly draft: ZcashSendRetryDraft
}
