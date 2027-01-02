import { useMemo, type ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'
import type { SwapStatus } from '@/core/swap/swap-progress'
import { TransactionResult } from '../transaction/TransactionResult'
import { AmountDisplay } from '../common/AmountDisplay'
import { TransactionNotice } from '../transaction/TransactionNotice'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import { formatChainName } from '@/lib/format'
import { ZCASH_CONFIRMATIONS } from '@/config/wallet'
import { getIntentsStatusCopy } from '@/core/transactions/transaction-status-copy'
import type { TransactionLifecycleStatus } from '@/core/transactions/domain'
import type { Network } from '@/types'
import type { ActivityItem } from '@/core/activity'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { ConfidentialFundingPlan } from '@/services/shield'
import { buildActivityPresentationCatalog } from '@/services/activity/activity-presentation-catalog'
import { useSettingsStore } from '@/store/settings-store'
import { useActivityEvmAssets } from '@/popup/hooks/useActivityEvmAssets'
import {
  ActivitySwapResultDetails,
  ActivityTransactionBody,
  ActivityTransactionProgress
} from '../transaction/ActivityTransactionBody'
import {
  buildActivityTransactionView,
  type ActivityTransactionView
} from '@/services/activity/activity-transaction-model'
import type { SwapApprovalProgress, SwapReviewDetails } from '@/core/swap/swap-approval-types'
import { buildActivityExecutionAddressModes } from '@/services/activity/multichain-activity-presentation'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import {
  getIntentsProgressPresentation,
  getSwapApprovalProgressStep,
  type TransactionProgressStep
} from '@/core/swap/transaction-progress'
import { TransactionProgressSteps } from '../transaction/TransactionProgressSteps'
import { TransactionReferenceValue } from '../transaction/TransactionReferenceValue'
import {
  getConfidentialFundingStatusCopy,
  getSwapTransactionReferences,
  getSwapResultAction,
  directSwapResultIsComplete,
  getSwapResultStatus,
  waitsForSwapZcashDestination,
  getSwapActionLabels,
  getSwapResultProgressSteps,
  isDirectSameChainSwapResult,
  type ConfidentialFundingStatusView
} from '@/services/swap/swap-status-model'

interface SwapStatusDisplayProps {
  network: Network
  status: SwapStatus | null
  tokenInSymbol: string
  tokenOutSymbol: string
  amountIn: string
  amountOut: string
  actionName?: string
  router?: string
  destinationChain?: string
  internalDestination?: boolean
  providerSettlesDestination?: boolean
  destinationConfirmations?: number | null
  originChain?: string
  originTxHash?: string
  originStatus?: TransactionLifecycleStatus
  originConfirmations?: number
  signedOrder?: boolean
  /** ZEC fee for the on-chain leg, in ZEC. Omit to hide the fee row. */
  fee?: string
  confidentialFunding?: ConfidentialFundingStatusView
  confidentialPlan?: ConfidentialFundingPlan | null
  onResumeConfidentialFunding?: () => void
  resumingConfidentialFunding?: boolean
  orderAuthorizationRequired?: boolean
  authorizingOrder?: boolean
  onAuthorizeOrder?: () => void
  onClose: () => void
  onViewActivity: () => void
  viewActivityDisabled?: boolean
  activityItem?: ActivityItem | null
  fallbackParties?: ActivityTransactionView | null
  reviewDetails?: SwapReviewDetails
  approvalProgress?: SwapApprovalProgress
  beforeSubmission?:
    | { readonly kind: 'submitting' }
    | {
        readonly kind: 'retry'
        readonly error: string
        readonly onRetry: () => void
        readonly onEdit: () => void
        readonly disabled: boolean
      }
    | { readonly kind: 'approval-failed'; readonly error?: string; readonly onEdit: () => void }
    | {
        readonly kind: 'review-required'
        readonly error?: string
        readonly onContinue: () => void
        readonly continueDisabled: boolean
      }
  initialProgressSteps?: readonly TransactionProgressStep[]
  activeAccount?: AccountNetworksView | null
  portfolio?: PortfolioReadModel | null
}

const beforeSubmissionLabels = {
  'approval-failed': 'activity.failed',
  submitting: 'swap.submitting',
  retry: 'swap.quoteUnavailable',
  'review-required': 'swap.reviewRequired'
} as const

export function SwapStatusDisplay({
  network,
  status,
  tokenInSymbol,
  tokenOutSymbol,
  amountIn,
  amountOut,
  actionName,
  router,
  destinationChain: destinationChainHint,
  internalDestination = false,
  providerSettlesDestination = false,
  destinationConfirmations,
  originChain: originChainHint,
  originTxHash,
  originStatus,
  originConfirmations,
  signedOrder,
  fee,
  confidentialFunding,
  confidentialPlan,
  onResumeConfidentialFunding,
  resumingConfidentialFunding,
  orderAuthorizationRequired,
  authorizingOrder,
  onAuthorizeOrder,
  onClose,
  onViewActivity,
  viewActivityDisabled,
  activityItem,
  fallbackParties,
  reviewDetails,
  approvalProgress,
  beforeSubmission,
  initialProgressSteps,
  activeAccount,
  portfolio
}: SwapStatusDisplayProps) {
  const { t } = useTranslation()
  const currentStatus = status?.status || 'PENDING_DEPOSIT'
  const destinationTxHash = status?.swapDetails?.destinationChainTxHashes?.[0]?.hash
  const requiredConfirmations = ZCASH_CONFIRMATIONS
  const waitsForZcashDestination = waitsForSwapZcashDestination(
    status,
    destinationChainHint,
    internalDestination,
    providerSettlesDestination
  )
  const destinationIsSpendable =
    destinationConfirmations != null && destinationConfirmations >= requiredConfirmations
  const waitsForSpendability = waitsForZcashDestination && !destinationIsSpendable
  const actionLabel = actionName || 'Swap'
  const statusCopy = confidentialFunding
    ? getConfidentialFundingStatusCopy(confidentialFunding, actionLabel)
    : getIntentsStatusCopy(currentStatus, {
        actionName: actionLabel,
        hasDestinationTxHash: !!destinationTxHash,
        waitsForZcashConfirmations: waitsForSpendability,
        destinationConfirmations,
        requiredConfirmations
      })
  const progress = getIntentsProgressPresentation({
    status: currentStatus,
    actionName: actionLabel,
    router,
    originStatus,
    originTxHash: originTxHash ?? status?.swapDetails?.originChainTxHashes?.[0]?.hash,
    originConfirmations,
    destinationTxHash,
    internalDestination,
    waitsForDestinationConfirmations: waitsForSpendability,
    destinationConfirmations,
    requiredConfirmations,
    signedOrder: signedOrder && !beforeSubmission
  })
  const approvalStep = approvalProgress && getSwapApprovalProgressStep(approvalProgress)
  const approvalReference = approvalProgress?.transactionHash && (
    <TransactionReferenceValue
      hash={approvalProgress.transactionHash}
      url={formatExplorerUrl(
        approvalProgress.chainId,
        approvalProgress.transactionHash,
        'transaction',
        network
      )}
      compact
    />
  )
  const submitting = beforeSubmission?.kind === 'submitting'
  const approvalFailed = beforeSubmission?.kind === 'approval-failed'
  const sourceNetwork = originChainHint && formatChainName(originChainHint)
  const destinationNetwork = internalDestination
    ? 'NEAR Confidential'
    : destinationChainHint && formatChainName(destinationChainHint)
  const transactionReferences = getSwapTransactionReferences({
    status,
    originTxHash,
    originChain: originChainHint,
    destinationChain: destinationChainHint,
    network
  })
  const originReferenceHashes = new Set(
    transactionReferences
      .filter(reference => reference.role === 'origin')
      .map(reference => reference.hash.toLowerCase())
  )
  const hasSeparateSettlement = transactionReferences.some(
    reference =>
      reference.role !== 'origin' && !originReferenceHashes.has(reference.hash.toLowerCase())
  )
  const directSwapResult = isDirectSameChainSwapResult({
    sourceNetwork,
    destinationNetwork,
    signedOrder,
    internalDestination,
    hasSeparateSettlement
  })
  const lastOriginHash = transactionReferences
    .filter(reference => reference.role === 'origin')
    .at(-1)?.hash
  const settlingOriginHash = (originTxHash ?? lastOriginHash)?.toLowerCase()
  const displayedReferences = directSwapResult
    ? transactionReferences.filter(
        reference =>
          reference.role === 'origin' &&
          (settlingOriginHash === undefined || reference.hash.toLowerCase() === settlingOriginHash)
      )
    : transactionReferences
  const detailedResult = (actionLabel === 'Swap' && !confidentialFunding) || !!approvalProgress
  const fallbackSteps = detailedResult
    ? getSwapResultProgressSteps({
        steps: progress.steps,
        sourceNetwork,
        destinationNetwork,
        router,
        signedOrder,
        internalDestination,
        hasSeparateSettlement,
        submittingOrigin:
          submitting && (!approvalProgress || approvalProgress.status === 'confirmed')
      })
    : progress.steps
  const downstreamSteps =
    initialProgressSteps ??
    (approvalFailed
      ? fallbackSteps.map(step => ({
          ...step,
          state: 'pending' as const,
          statusLabel: t('activity.notStarted')
        }))
      : fallbackSteps)
  const steps = approvalStep ? [approvalStep, ...downstreamSteps] : downstreamSteps
  const directComplete = directSwapResultIsComplete({
    direct: directSwapResult,
    activityStatus: activityItem?.status,
    intentsStatus: status?.status
  })
  const completedStatus = {
    result: 'success' as const,
    label: 'Completed',
    tone: 'success' as const
  }
  const fallbackStatus = directComplete
    ? completedStatus
    : getSwapResultStatus(beforeSubmission?.kind, statusCopy, originTxHash)
  const txStatus = fallbackStatus.result
  const fallbackLabel = beforeSubmission
    ? t(beforeSubmissionLabels[beforeSubmission.kind])
    : txStatus === 'success'
      ? t('activity.completed')
      : txStatus === 'failed' || txStatus === 'warning'
        ? fallbackStatus.label
        : originTxHash
          ? t('send.submittedStatus')
          : t('activity.pending')
  const resultAction = getSwapResultAction(
    txStatus,
    confidentialFunding?.phase === 'needs-auth' && onResumeConfidentialFunding !== undefined,
    !!confidentialFunding
  )

  const isSend = actionName === 'Send' || actionName === 'Cross-chain Send'
  const showExchangeAmounts = !actionName || actionName === 'Swap'
  const labels = showExchangeAmounts
    ? { sendLabel: t('common.send'), receiveLabel: t('portfolio.receive') }
    : getSwapActionLabels(actionName)
  const showFee = !!fee
  const showDestinationAmount = showExchangeAmounts && confidentialFunding?.phase !== 'refunded'
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const {
    userAssets: userEvmAssets,
    detectedAssets: detectedEvmAssets,
    detectedNearAssets,
    catalogTokens
  } = useActivityEvmAssets(network)
  const scopedPortfolio =
    activityItem &&
    portfolio?.scope.keyDomainId === activityItem.scope.keyDomainId &&
    portfolio.scope.accountId === activityItem.scope.accountId
      ? portfolio
      : null
  const activityCatalog = useMemo(
    () =>
      buildActivityPresentationCatalog({
        network,
        endpointSettings,
        userEvmAssets,
        detectedEvmAssets,
        detectedNearAssets,
        catalogTokens,
        portfolio: scopedPortfolio
      }),
    [
      network,
      endpointSettings,
      userEvmAssets,
      detectedEvmAssets,
      detectedNearAssets,
      catalogTokens,
      scopedPortfolio
    ]
  )
  const fallback = {
    ...reviewDetails,
    toLabel: internalDestination ? destinationNetwork : undefined,
    source: { value: amountIn, symbol: tokenInSymbol },
    destination: { value: amountOut, symbol: tokenOutSymbol },
    sourceNetwork,
    destinationNetwork,
    fee: fee ? { value: fee, symbol: 'ZEC' } : reviewDetails?.fee
  }
  const activityView = activityItem
    ? buildActivityTransactionView(
        {
          item: activityItem,
          network,
          assetMetadata: activityCatalog.assetMetadata,
          chainMetadata: activityCatalog.chainMetadata,
          executionAddressModes:
            activeAccount?.walletId === activityItem.scope.keyDomainId &&
            activeAccount.accountId === activityItem.scope.accountId
              ? buildActivityExecutionAddressModes(activeAccount.networks)
              : undefined,
          confidentialPlan,
          refunded: confidentialFunding?.phase === 'refunded',
          fallback
        },
        t
      )
    : null
  const presentedActivity =
    activityView && directComplete
      ? { ...activityView, statusLabel: completedStatus.label, statusTone: completedStatus.tone }
      : activityView
  const precedingProgress = approvalStep
    ? { step: approvalStep, reference: approvalReference }
    : undefined
  const referenceByStepId = new Map<string, ReactNode>()
  if (approvalStep && approvalReference) {
    referenceByStepId.set(approvalStep.id, approvalReference)
  }
  for (const step of downstreamSteps) {
    const references = displayedReferences.filter(
      reference =>
        reference.role === step.id || (reference.role === 'refund' && step.id === 'destination')
    )
    if (references.length > 0) {
      referenceByStepId.set(
        step.id,
        <div className="space-y-1">
          {references.map(({ hash, url }) => (
            <TransactionReferenceValue key={hash} hash={hash} url={url} compact />
          ))}
        </div>
      )
    }
  }

  return (
    <TransactionResult
      status={txStatus}
      showStatus={isSend || !!confidentialFunding}
      title={
        approvalFailed
          ? t('swap.approvalFailed')
          : submitting
            ? t('swap.submitting')
            : confidentialFunding
              ? statusCopy.title
              : directComplete
                ? 'Completed'
                : progress.title
      }
      description={
        submitting || approvalFailed
          ? undefined
          : confidentialFunding
            ? statusCopy.description
            : directComplete
              ? undefined
              : progress.description
      }
      footer={
        beforeSubmission?.kind === 'retry' ? (
          <div className="w-full space-y-2">
            <TransactionNotice message={beforeSubmission.error} tone="muted" role="alert" />
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="h-[45px] flex-1"
                onClick={beforeSubmission.onEdit}
              >
                {t('swap.backToEdit')}
              </Button>
              <Button
                className="h-[45px] flex-1"
                onClick={beforeSubmission.onRetry}
                disabled={beforeSubmission.disabled}
              >
                {t('common.retry')}
              </Button>
            </div>
          </div>
        ) : beforeSubmission?.kind === 'approval-failed' ? (
          <div className="w-full space-y-2">
            <TransactionNotice message={beforeSubmission.error} tone="muted" role="alert" />
            <Button className="h-[45px] w-full" onClick={beforeSubmission.onEdit}>
              {t('swap.backToEdit')}
            </Button>
          </div>
        ) : beforeSubmission?.kind === 'review-required' ? (
          <div className="w-full space-y-2">
            <TransactionNotice message={beforeSubmission.error} tone="muted" role="alert" />
            <Button
              className="h-[45px] w-full"
              onClick={beforeSubmission.onContinue}
              disabled={beforeSubmission.continueDisabled}
            >
              {t('swap.reviewQuote')}
            </Button>
          </div>
        ) : resultAction === 'continue' && onResumeConfidentialFunding ? (
          <Button
            onClick={onResumeConfidentialFunding}
            disabled={resumingConfidentialFunding}
            isLoading={resumingConfidentialFunding}
            className="h-[45px] w-full"
          >
            {t('common.continue')}
          </Button>
        ) : orderAuthorizationRequired && onAuthorizeOrder ? (
          <div className="w-full space-y-2">
            <Button
              className="h-[45px] w-full"
              isLoading={authorizingOrder}
              onClick={onAuthorizeOrder}
            >
              {t('activity.check')}
            </Button>
            <Button
              variant="secondary"
              onClick={onViewActivity}
              disabled={viewActivityDisabled}
              className="h-[45px] w-full"
            >
              {t('send.viewActivity')}
            </Button>
          </div>
        ) : (
          <Button
            onClick={resultAction === 'done' ? onClose : onViewActivity}
            disabled={submitting || (resultAction !== 'done' && viewActivityDisabled)}
            className="h-[45px] w-full"
          >
            {resultAction === 'done' ? t('common.done') : t('send.viewActivity')}
          </Button>
        )
      }
    >
      {detailedResult ? (
        <ActivitySwapResultDetails
          view={presentedActivity}
          parties={presentedActivity ?? fallbackParties}
          fallback={fallback}
          sourceRoute={sourceNetwork ? { name: sourceNetwork, alias: originChainHint } : undefined}
          destinationRoute={
            destinationNetwork
              ? {
                  name: destinationNetwork,
                  alias: internalDestination ? 'near' : destinationChainHint
                }
              : undefined
          }
          status={{ ...fallbackStatus, label: fallbackLabel }}
          settled={currentStatus === 'SUCCESS' && !waitsForSpendability}
          refunded={
            activityView?.isRefunded ??
            (currentStatus === 'REFUNDED' || confidentialFunding?.phase === 'refunded')
          }
          progress={
            presentedActivity ? (
              <ActivityTransactionProgress
                view={presentedActivity}
                precedingProgress={precedingProgress}
                fallbackReferences={displayedReferences}
                showProgress
              />
            ) : (
              <TransactionProgressSteps
                steps={steps}
                referenceByStepId={referenceByStepId}
                className="mt-5"
              />
            )
          }
        />
      ) : presentedActivity ? (
        <ActivityTransactionBody
          view={presentedActivity}
          showAmountsAsDetails
          precedingProgress={precedingProgress}
        />
      ) : (
        <div className="w-full space-y-3">
          <TransactionProgressSteps
            steps={steps}
            referenceByStepId={referenceByStepId}
            className="pb-2"
          />
          <div className="flex min-w-0 items-center justify-between gap-3 border-b border-white/10 py-3">
            <span className="text-sm text-muted">
              {showExchangeAmounts ? labels.sendLabel : t('send.amount')}
            </span>
            <AmountDisplay
              value={amountIn}
              symbol={tokenInSymbol}
              prefix={showExchangeAmounts ? '- ' : undefined}
              className="text-sm font-medium"
            />
          </div>
          {showDestinationAmount && (
            <div className="flex min-w-0 items-center justify-between gap-3 border-b border-white/10 py-3">
              <span className="text-sm text-muted">{labels.receiveLabel}</span>
              <AmountDisplay
                value={amountOut}
                symbol={tokenOutSymbol}
                prefix="+ "
                className="text-sm font-medium"
              />
            </div>
          )}

          {showFee && (
            <div className="flex min-w-0 items-center justify-between gap-3 border-b border-white/10 py-3">
              <span className="text-sm text-muted">{t('send.networkFee')}</span>
              <AmountDisplay
                value={fee}
                symbol="ZEC"
                prefix="≈ "
                profile="fee"
                className="text-sm font-medium"
              />
            </div>
          )}
        </div>
      )}
    </TransactionResult>
  )
}
