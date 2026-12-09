import { getFundingSourceOptions } from '@/core/wallet/funding-source'
import { TransactionModeDropdown } from '@/popup/components/transaction/TransactionModeDropdown'
import { Icon } from '@iconify/react'
import { PageHeader } from '../../../components/common/PageHeader'
import { SwapSettingsButton } from '../../../components/swap/SwapSettings'
import {
  resolveSwapInputHeader,
  resolveSwapProgressHeaderTitle,
  resolveSwapReviewHeaderTitle
} from '../utils/swap-page-view-model'
import type { SwapHeaderProps } from '../types'
import { useSwapPageView } from '../swap-page-store'

export function SwapHeader({
  availableBalanceDomains,
  balanceAction,
  balanceDomainPending,
  committedBalanceDomain,
  confidentialShieldAvailable,
  crossChainDraftPending,
  crossChainSendMode,
  currentAccount,
  currentAccountId,
  currentWalletId,
  getHeaderProps,
  handleBalanceDomainChange,
  handleReturnToInput,
  invalidateQuoteForSettings,
  resumingApprovalReview,
  returnFromCrossChainSend,
  returnFromPublicPrivacySend,
  shieldBusy,
  shieldReviewing,
  showCombinedSwapProgress,
  storageV2Account,
  storeBalance,
  zcashKeySource
}: SwapHeaderProps) {
  const {
    crossChainSendRequested,
    effectiveAccountId,
    effectiveWalletId,
    isPreparingReview,
    isSending,
    lockedAssetFlowRequested,
    ordinarySwapRequested,
    pendingRheaEvmAfterApproval,
    publicPrivacySendRequested,
    viewStep
  } = useSwapPageView()

  const crossChainSendShieldAvailable =
    crossChainSendRequested &&
    (confidentialShieldAvailable ||
      (currentWalletId === effectiveWalletId &&
        currentAccountId === effectiveAccountId &&
        (storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
          Boolean(currentAccount?.addresses.shielded)) &&
        getFundingSourceOptions(storeBalance, currentAccount?.addresses ?? {}, zcashKeySource).some(
          source => source.type === 'shielded' && !source.disabledReason
        )))
  const inputHeader = resolveSwapInputHeader({
    crossChainSendRequested,
    viewStep,
    ordinarySwapInput: ordinarySwapRequested && viewStep === 'input' && !resumingApprovalReview,
    publicPrivacySendRequested,
    lockedAssetFlowRequested
  })
  const swapControlsDisabled = balanceDomainPending || shieldBusy || isPreparingReview || isSending
  const reviewing = viewStep === 'review' || (resumingApprovalReview && viewStep === 'input')

  if (showCombinedSwapProgress) {
    return <PageHeader title={resolveSwapProgressHeaderTitle(crossChainSendRequested)} />
  }
  if (shieldReviewing) return null
  if (reviewing) {
    return (
      <div className="flex h-14 shrink-0 items-center justify-between bg-background px-5">
        <h1 className="min-w-0 truncate text-lg font-medium leading-[23px]">
          {resolveSwapReviewHeaderTitle({
            crossChainSendRequested,
            approvalWithoutCombined: Boolean(
              viewStep === 'review' &&
              pendingRheaEvmAfterApproval &&
              !pendingRheaEvmAfterApproval.combined
            ),
            publicPrivacySendRequested,
            balanceAction,
            lockedAssetFlowRequested
          })}
        </h1>
        <button
          type="button"
          aria-label="Close"
          disabled={isSending}
          onClick={publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput}
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background hover:bg-accent"
        >
          <Icon icon="lucide:x" width={22} height={22} />
        </button>
      </div>
    )
  }

  return (
    <PageHeader
      title={
        inputHeader.variant === 'cross-chain-send' ? (
          <TransactionModeDropdown
            action="Send"
            value={crossChainSendMode}
            options={
              crossChainSendMode === 'public' && crossChainSendShieldAvailable
                ? ['public', 'shield']
                : [crossChainSendMode]
            }
            onChange={mode => {
              if (mode === 'shield') returnFromCrossChainSend('shield')
            }}
            disabled={crossChainDraftPending || isPreparingReview || isSending}
          />
        ) : inputHeader.variant === 'ordinary-swap' ? (
          <TransactionModeDropdown
            action="Swap"
            value={committedBalanceDomain}
            options={availableBalanceDomains}
            onChange={handleBalanceDomainChange}
            disabled={swapControlsDisabled}
          />
        ) : (
          inputHeader.title
        )
      }
      {...(viewStep === 'approval-pending' ? {} : getHeaderProps())}
      rightContent={
        viewStep === 'input' ? (
          <SwapSettingsButton
            disabled={swapControlsDisabled || crossChainDraftPending}
            onChange={invalidateQuoteForSettings}
          />
        ) : undefined
      }
    />
  )
}
