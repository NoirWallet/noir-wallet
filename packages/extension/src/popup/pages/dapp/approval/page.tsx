import { useSearchParams } from 'react-router-dom'
import { ErrorState } from './components/error-state'
import { LoadingState } from './components/loading-state'
import { ZcashResult } from './components/zcash-result'
import { useDecision } from './hooks/use-decision'
import { useFees } from './hooks/use-fees'
import { usePalette } from './hooks/use-palette'
import { usePrivacy } from './hooks/use-privacy'
import { useRequest } from './hooks/use-request'
import { useScope } from './hooks/use-scope'
import { useSelection } from './hooks/use-selection'
import { PageShell } from './page-shell'
import { readApprovalRoute } from './route'
import { approvalActionFlags } from './utils/actions'
import { approvalPalette, parseApprovalReview } from './utils/review'

export function Approval() {
  const [searchParams] = useSearchParams()
  const route = readApprovalRoute(searchParams)
  const requestState = useRequest(route.requestId)
  const scope = useScope(requestState.approvalBinding)
  const flags = approvalActionFlags(requestState.action)
  const review = parseApprovalReview(requestState.data, flags)
  usePalette(
    approvalPalette({
      evmExecutionMode: review.evmExecutionMode,
      executionMode: requestState.data.executionMode,
      isEvmPrivateTransfer: flags.isEvmPrivateTransfer,
      isEvmGasFunding: flags.isEvmGasFunding
    })
  )
  const selection = useSelection({
    data: requestState.data,
    selectedIds: requestState.selectedIds,
    setSelectedIds: requestState.setSelectedIds,
    selectedScopes: requestState.selectedScopes,
    setSelectedScopes: requestState.setSelectedScopes
  })
  const fees = useFees({
    requestId: route.requestId,
    requestAction: requestState.request?.action,
    requestData: requestState.request?.data,
    data: requestState.data,
    setData: requestState.setData,
    isLoading: requestState.isLoading,
    setIsLoading: requestState.setIsLoading,
    error: requestState.error,
    walletReady: requestState.walletReady,
    isSend: flags.isSend,
    isShield: flags.isShield
  })
  const privacy = usePrivacy({
    requestId: route.requestId,
    data: requestState.data,
    setData: requestState.setData,
    isLoading: requestState.isLoading,
    setIsLoading: requestState.setIsLoading,
    isEvmTransaction: flags.isEvmTransaction,
    evmExecutionMode: review.evmExecutionMode
  })
  const decision = useDecision({
    requestId: route.requestId,
    site: requestState.site,
    viewingKeyReview: requestState.viewingKeyReview,
    action: requestState.action,
    flags,
    data: requestState.data,
    isLoading: requestState.isLoading,
    setIsLoading: requestState.setIsLoading,
    setError: requestState.setError,
    walletReady: requestState.walletReady,
    isBonsai: fees.isBonsai,
    bonsaiFee: fees.bonsaiFee,
    privacyUpdateError: privacy.privacyUpdateError,
    privacyRevisionReady: privacy.privacyRevisionReady,
    sendPrivately: privacy.sendPrivately,
    privateTransferReady: privacy.privateTransferReady,
    privacyTransferEligible: privacy.privacyTransferEligible,
    hasShieldDepositFee: fees.hasShieldDepositFee,
    applyShieldFee: fees.applyShieldFee,
    abortShieldFeeSubscription: fees.abortShieldFeeSubscription,
    fetchedRequestId: requestState.fetchedRequestId,
    selectedIds: selection.selectedIds,
    selectedScopes: selection.selectedScopes,
    recheckTieredFee: fees.recheckTieredFee,
    retryFeeEstimate: fees.feeEstimate.retry,
    setCanRetryLoad: requestState.setCanRetryLoad
  })

  if (requestState.error) {
    return (
      <ErrorState
        error={requestState.error}
        canRetryLoad={requestState.canRetryLoad}
        onRetry={() => requestState.setLoadAttempt(value => value + 1)}
      />
    )
  }

  if (!requestState.site) {
    return (
      <LoadingState
        isLoading={requestState.isLoading}
        onReject={() => void decision.handleDecision(false)}
      />
    )
  }

  if (decision.showResult && decision.resultData && decision.resultData.type === 'zcash') {
    return (
      <ZcashResult
        step={decision.resultData.step}
        amount={decision.resultData.amount}
        toAddress={decision.resultData.toAddress}
        txHash={decision.resultData.txHash}
        error={decision.resultData.error}
        showTo={decision.resultData.showTo}
        onClear={decision.clear}
      />
    )
  }

  return (
    <PageShell
      requestId={route.requestId}
      fundingComplete={route.fundingComplete}
      requestState={requestState}
      scope={scope}
      flags={flags}
      review={review}
      selection={selection}
      fees={fees}
      privacy={privacy}
      decision={decision}
      site={requestState.site}
    />
  )
}
