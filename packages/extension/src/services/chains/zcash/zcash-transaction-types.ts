import type { FeeTier } from '@/config/fee'
import type { ZCASH_FEE_QUOTE_EXPIRED } from '@/core/zcash/transfer-result'
import type {
  FundingSource,
  Nu8PaymentReview,
  QuoteBinding,
  Transaction,
  TransactionType
} from '@/types/wallet'

export interface SendTransactionParams {
  to: string
  amount: string
  from: string
  fromType: FundingSource
  txType?: TransactionType
  memo?: string
  fee: string
  /** ZIP-317 marginal fee per action (zatoshis); omitted = standard tier. */
  marginalFeeZats?: number
  feeQuoteId?: string
  feeTier?: FeeTier
  nu8?: Nu8PaymentReview
  /** Expired transaction being retried by this send. */
  replacesTransactionId?: string
  /** Require this exact account to remain active until the send is dispatched. */
  expectedAccountKey?: string
  displayTo?: string
  quoteBinding?: QuoteBinding
  monitorParams?: {
    depositAddress: string
    tokenInSymbol: string
    tokenOutSymbol: string
    amountOut: string
    actionName: string
    originChain?: string
    destinationChain?: string
  }
  onCreated?: (transaction: Transaction, accountKey: string) => void
}

export interface TransactionResult {
  step: 'success' | 'pending' | 'failed'
  txHash?: string
  transactionId?: string
  accountKey?: string
  error?: string
  failureCode?: typeof ZCASH_FEE_QUOTE_EXPIRED
  timestamp?: number
}
