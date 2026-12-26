import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import {
  swapModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { useEffect, useState } from 'react'
import { ConfidentialActivityView } from '@/popup/components/transaction/ConfidentialActivitySheet'
import {
  confidentialFundingClient,
  getConfidentialFundingPlanId
} from '@/popup/services/confidential-funding-client'
import type { ConfidentialFundingPlan } from '@/core/services/confidential-funding'
import { useNavigate } from '@/popup/provider/Router'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'
import { SwapInputViewHost } from '@/popup/pages/swap/components/swap-input-view-host'
import { SwapReviewViewHost } from '@/popup/pages/swap/components/swap-review-view-host'
import { SwapTokenPickerHost } from '@/popup/pages/swap/components/swap-token-picker-host'
import { OmniTradeAccountDialog } from '@/popup/pages/swap/components/omni-trade-account-dialog'
import { SwapApprovalPendingHost } from '@/popup/pages/swap/components/swap-approval-pending-host'
import { useSettingsStore } from '@/store/settings-store'
import type { useOmniTrade } from '@/popup/hooks/useOmniTrade'

export function SwapPageShell({
  available,
  omniDialog
}: {
  readonly available: readonly SwapBalanceDomain[]
  readonly omniDialog: ReturnType<typeof useOmniTrade>['dialog'] | null
}) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const domain = useSwapPageStore(state => state.domain)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const preparing = useSwapPageStore(state => state.preparing)
  const sending = useSwapPageStore(state => state.sending)
  const hardwareTabRequired = useSwapPageStore(state => state.hardwareTabRequired)
  const hardwarePath = useSwapPageStore(state => state.hardwarePath)
  const confidentialActivityId = useSwapPageStore(state => state.confidentialActivityId)
  const tokenIn = useSwapPageStore(state => state.tokenIn)
  const tokenOut = useSwapPageStore(state => state.tokenOut)
  const amountIn = useSwapPageStore(state => state.amountIn)
  const patch = useSwapPageStore(state => state.patch)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const busy = preparing || sending

  if (hardwareTabRequired) {
    return (
      <div className="page-container">
        <PageHeader title={t('portfolio.swap')} showBack onBack={() => goBack()} />
        <ShieldHardwareTabNotice path={hardwarePath} surface="hardware-wallet" />
      </div>
    )
  }

  if (confidentialActivityId) {
    return (
      <ConfidentialActivityHost
        transactionId={confidentialActivityId}
        onDone={() => patch({ confidentialActivityId: null, viewStep: 'input' })}
        onView={() =>
          navigate(
            `/?domain=shield&tab=activity&transactionId=${encodeURIComponent(confidentialActivityId)}`
          )
        }
      />
    )
  }

  return (
    <div className="page-container">
      {viewStep === 'review' ? (
        <div className="flex h-14 shrink-0 items-center justify-between bg-background px-5">
          <h1 className="min-w-0 truncate text-lg font-medium leading-[23px]">
            {t('swap.confirmAction', { action: t('portfolio.swap') })}
          </h1>
          <button
            type="button"
            aria-label={t('common.close')}
            disabled={sending}
            onClick={() => getSwapPageActions().cancelReview()}
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background hover:bg-accent"
          >
            <Icon icon="lucide:x" width={22} height={22} />
          </button>
        </div>
      ) : viewStep === 'approval-pending' ? (
        <PageHeader title={t('swap.tokenApproval')} />
      ) : (
        <PageHeader
          title={
            <TransactionModeDropdown
              action="Swap"
              labels={swapModeLabels(t)}
              value={domain}
              options={available}
              onChange={next => getSwapPageActions().changeDomain(next)}
              disabled={busy}
            />
          }
          showBack
          onBack={() => goBack()}
          rightContent={
            <SwapSettingsButton
              disabled={busy}
              onChange={() => getSwapPageActions().invalidateQuote()}
            />
          }
        />
      )}
      {viewStep === 'approval-pending' ? (
        <SwapApprovalPendingHost />
      ) : viewStep === 'review' ? (
        <SwapReviewViewHost />
      ) : (
        <SwapInputViewHost />
      )}
      {omniDialog && tokenIn && tokenOut && (
        <OmniTradeAccountDialog
          {...omniDialog}
          tokenIn={tokenIn}
          tokenOut={tokenOut}
          amountIn={amountIn}
          balancesHidden={balancesHidden}
        />
      )}
      <SwapTokenPickerHost />
    </div>
  )
}

function ConfidentialActivityHost({
  transactionId,
  onDone,
  onView
}: {
  readonly transactionId: string
  readonly onDone: () => void
  readonly onView: () => void
}) {
  const [plan, setPlan] = useState<ConfidentialFundingPlan | null>(null)
  useEffect(() => {
    let cancelled = false
    const planId = getConfidentialFundingPlanId(transactionId)
    if (!planId) return
    void confidentialFundingClient.get(planId).then(next => {
      if (!cancelled) setPlan(next)
    })
    return () => {
      cancelled = true
    }
  }, [transactionId])
  if (!plan) return null
  return (
    <div className="page-container">
      <ConfidentialActivityView plan={plan} onDone={onDone} onViewActivity={onView} />
    </div>
  )
}
