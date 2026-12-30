import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SwapSettingsButton, useOpenSwapSettings } from '@/popup/components/swap/SwapSettings'
import {
  swapModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { TransactionProgressSteps } from '@/popup/components/transaction/TransactionProgressSteps'
import { getWalletActivity } from '@/services/activity/wallet-activity-client'
import {
  getRheaLiveSubmissionSteps,
  getRheaSubmissionSteps
} from '@/services/swap/rhea/rhea-review'
import type { RheaExecutionReview } from '@/services/swap/rhea/rhea-swap-client'
import { useEffect, useState } from 'react'
import { ConfidentialActivityView } from '@/popup/components/transaction/ConfidentialActivitySheet'
import {
  confidentialFundingClient,
  getConfidentialFundingPlanId
} from '@/services/shield/funding/client'
import type { ConfidentialFundingPlan } from '@/services/shield'
import { useNavigate } from '@/popup/provider/Router'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'
import {
  OrdinarySwapInput,
  OrdinarySwapReview
} from '@/popup/pages/swap/components/ordinary-swap-form'
import { SwapTokenPicker } from '@/popup/pages/swap/components/swap-token-picker'
import { OmniTradeAccountDialog } from '@/popup/pages/swap/components/omni-trade-account-dialog'
import { SwapApprovalPending } from '@/popup/pages/swap/components/swap-approval-pending'
import { useSettingsStore } from '@/store/settings-store'
import type { useOmniTrade } from '@/popup/hooks/useOmniTrade'

export function SwapFlow({
  actions,
  available,
  hardwarePath,
  omniDialog
}: {
  readonly actions: SwapInteractions
  readonly hardwarePath?: string
  readonly available: readonly SwapBalanceDomain[]
  readonly omniDialog: ReturnType<typeof useOmniTrade>['dialog'] | null
}) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const domain = useSwapWorkflowState(state => state.domain)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const preparing = useSwapWorkflowState(state => state.preparing)
  const sending = useSwapWorkflowState(state => state.sending)
  const signing = useSwapWorkflowState(state => state.signingReview)
  const awaitingSignature = useSwapWorkflowState(
    state => state.submittedApproval?.awaitingHardwareSignature
  )
  const tokenApproval = useSwapWorkflowState(
    state => state.pendingApproval && !state.pendingApproval.combined
  )
  const confidentialActivityId = useSwapWorkflowState(state => state.confidentialActivityId)
  const tokenIn = useSwapWorkflowState(state => state.tokenIn)
  const tokenOut = useSwapWorkflowState(state => state.tokenOut)
  const amountIn = useSwapWorkflowState(state => state.amountIn)
  const patch = useSwapWorkflowState(state => state.patch)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const busy = preparing || sending
  const openSwapSettings = useOpenSwapSettings({ onChange: actions.invalidateQuote })

  if (hardwarePath) {
    return (
      <div className="page-container">
        <PageHeader title={t('portfolio.swap')} showBack onBack={() => goBack()} />
        <ShieldHardwareTabNotice path={hardwarePath} surface="hardware-wallet" />
      </div>
    )
  }

  if (confidentialActivityId) {
    return (
      <ConfidentialSwapActivity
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
            {tokenApproval
              ? t('swap.tokenApproval')
              : t('swap.confirmAction', { action: t('portfolio.swap') })}
          </h1>
          <button
            type="button"
            aria-label={t('common.close')}
            disabled={sending}
            onClick={actions.cancelReview}
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background hover:bg-accent"
          >
            <Icon icon="lucide:x" width={22} height={22} />
          </button>
        </div>
      ) : viewStep === 'approval-pending' ? (
        <PageHeader title={awaitingSignature ? t('swap.tokenApproval') : t('portfolio.swap')} />
      ) : (
        <PageHeader
          title={
            <TransactionModeDropdown
              action="Swap"
              labels={swapModeLabels(t)}
              value={domain}
              options={available}
              onChange={actions.changeDomain}
              disabled={busy}
            />
          }
          showBack
          onBack={() => goBack()}
          rightContent={<SwapSettingsButton disabled={busy} onChange={actions.invalidateQuote} />}
        />
      )}
      {viewStep === 'approval-pending' ? (
        <SwapApprovalPending actions={actions} />
      ) : viewStep === 'review' ? (
        <>
          {sending && signing?.kind === 'batch' && (
            <NearSubmissionProgress key={signing.review.quoteHandle} signing={signing} />
          )}
          <OrdinarySwapReview actions={actions} />
        </>
      ) : (
        <OrdinarySwapInput
          actions={actions}
          onAdjustSlippage={busy ? undefined : openSwapSettings}
        />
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
      <SwapTokenPicker actions={actions} />
    </div>
  )
}

function NearSubmissionProgress({
  signing
}: {
  readonly signing: Extract<RheaExecutionReview, { kind: 'batch' }>
}) {
  const [steps, setSteps] = useState(() => getRheaSubmissionSteps(signing))
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      const model = await getWalletActivity('read').catch(() => null)
      if (!active) return
      const item = model?.items.find(candidate => {
        const protocol = candidate.snapshot?.protocol
        return (
          protocol?.provider === 'rhea-cross-chain-dex' &&
          protocol.quoteHandle === signing.review.quoteHandle
        )
      })
      if (item) setSteps(getRheaLiveSubmissionSteps(signing, item))
      timer = setTimeout(refresh, 400)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [signing])

  return steps?.length ? (
    <TransactionProgressSteps
      steps={steps}
      className="max-h-[35%] shrink-0 overflow-y-auto px-5 pt-3"
    />
  ) : null
}

function ConfidentialSwapActivity({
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
