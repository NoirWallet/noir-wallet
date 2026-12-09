import type { BalanceDomain } from '@/popup/components/account/BalanceDomainTabs'
import type { FundingSource, KeySource, ZcashBalance } from '@/types/wallet'
import type { CrossChainSendOptions } from './page'

export type SwapViewStep = 'input' | 'review' | 'approval-pending'

export type SwapInputHeaderVariant =
  | 'cross-chain-send'
  | 'ordinary-swap'
  | 'approval-pending'
  | 'send'
  | 'transfer'
  | 'swap'

export type SwapUnavailableNotice =
  | { readonly kind: 'retry-catalog'; readonly message: string }
  | {
      readonly kind: 'notice'
      readonly message: string
      readonly back: 'swap' | 'public-privacy-send' | 'withdraw' | 'send'
    }

export interface SwapHeaderProps {
  readonly availableBalanceDomains: readonly BalanceDomain[]
  readonly balanceAction: 'Deposit' | 'Withdraw' | null
  readonly balanceDomainPending: boolean
  readonly committedBalanceDomain: BalanceDomain
  readonly confidentialShieldAvailable: boolean
  readonly crossChainDraftPending: boolean
  readonly crossChainSendMode: 'public' | 'private'
  readonly currentAccount:
    | {
        readonly addresses: Partial<Record<FundingSource, string>>
      }
    | null
    | undefined
  readonly currentAccountId: string | null | undefined
  readonly currentWalletId: string | null | undefined
  readonly getHeaderProps: () => {
    readonly showBack?: boolean
    readonly onBack?: () => void
  }
  readonly handleBalanceDomainChange: (domain: BalanceDomain) => void
  readonly handleReturnToInput: () => void
  readonly invalidateQuoteForSettings: () => void
  readonly resumingApprovalReview: boolean
  readonly returnFromCrossChainSend: (action: 'shield') => void
  readonly returnFromPublicPrivacySend: () => void
  readonly shieldBusy: boolean
  readonly shieldReviewing: boolean
  readonly showCombinedSwapProgress: boolean
  readonly storageV2Account:
    | {
        readonly networks: readonly { readonly chain: { readonly family: string } }[]
      }
    | null
    | undefined
  readonly storeBalance: ZcashBalance | null | undefined
  readonly zcashKeySource: KeySource | undefined
}

export type SwapPageSources = {
  readonly actions: Record<string, any>
  readonly crossChainSend?: CrossChainSendOptions
  readonly crossChainSendMode: 'public' | 'private'
  readonly quote: Record<string, any>
  readonly session: Record<string, any>
  readonly transferPreparationStatusError: string | null
}
