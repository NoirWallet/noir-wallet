import type {
  RheaSwapEvmCallView,
  RheaSwapEvmSignatureReview,
  RheaSwapNearTransactionBatchReview,
  RheaSwapSolanaTransactionReview
} from '@/services/swap/providers/rhea'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { CombinedSwapFeeLimit } from '@/popup/pages/swap/model/rhea-evm-approval'

export type PendingRheaEvmAfterApproval = Readonly<{
  readonly approval: Readonly<{
    readonly token: string
    readonly spender: string
    readonly amountRaw: string
  }>
  readonly combined?: {
    readonly limit: CombinedSwapFeeLimit
    readonly transaction: RheaSwapEvmCallView
    readonly binding: RheaSwapTransactionBinding
    readonly feeSelection: EvmFeeSelection
  }
}>

export type PendingRheaSigningReview =
  | Readonly<{ kind: 'evm-signature'; review: RheaSwapEvmSignatureReview }>
  | Readonly<{ kind: 'solana-transaction'; review: RheaSwapSolanaTransactionReview }>
  | Readonly<{ kind: 'near-transaction-batch'; review: RheaSwapNearTransactionBatchReview }>
