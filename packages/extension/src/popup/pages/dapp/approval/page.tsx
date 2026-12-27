import { useTranslation } from '@/i18n'
import { useSearchParams } from 'react-router-dom'
import { EvmGasFundingApproval } from '@/popup/components/dapp/EvmGasFundingApproval'
import { ShieldDappApproval } from '@/popup/components/dapp/ShieldDappApproval'
import { TaskAuthorizationApproval } from '@/popup/components/dapp/TaskAuthorizationApproval'
import { TaskFundingApproval } from '@/popup/components/dapp/TaskFundingApproval'
import { TaskKeyExportApproval } from '@/popup/components/dapp/TaskKeyExportApproval'
import { WorkbenchConnectApproval } from '@/popup/components/dapp/WorkbenchConnectApproval'
import { useNavigate } from '@/popup/provider/Router'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { ApprovalFooter } from './components/approval-footer'
import { ConnectAccounts } from './components/connect-accounts'
import { ConnectMultichain } from './components/connect-multichain'
import { EvmNetworkReview } from './components/evm-network'
import { InvalidSigningRequest } from './components/invalid-signing'
import { SignMessageReview } from './components/sign-message'
import { renderSigningRequest } from './components/signing-request'
import { UnknownRequest } from './components/unknown-request'
import { ViewingKeyReview } from './components/viewing-key-review'
import { ZcashTransactionReview } from './components/zcash-transaction'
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
import { approvalActionFlags } from './utils/actions'
import { readLabeledNetwork } from './utils/accounts'
import { approvalConfirmLabel, isApprovalConfirmDisabled } from './utils/labels'
import { approvalPalette, parseApprovalReview } from './utils/review'

export function Approval() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [searchParams] = useSearchParams()
  const requestState = useRequest(searchParams.get('requestId'))
  const { requestId, site, data, action, viewingKeyReview, isLoading } = requestState
  const scope = useScope(requestState.approvalBinding)
  const flags = approvalActionFlags(action)
  const review = parseApprovalReview(data, flags)
  usePalette(
    approvalPalette({
      evmExecutionMode: review.evmExecutionMode,
      executionMode: data.executionMode,
      isEvmPrivateTransfer: flags.isEvmPrivateTransfer,
      isEvmGasFunding: flags.isEvmGasFunding
    })
  )
  const selection = useSelection(requestState)
  const fees = useFees(requestState, flags)
  const privacy = usePrivacy(requestState, flags.isEvmTransaction, review.evmExecutionMode)
  const decision = useDecision(requestState, flags, fees, privacy)
  const onDecision = (approved: boolean) => void decision.handleDecision(approved)
  const onReject = () => onDecision(false)
  const onConfirm = () => onDecision(true)

  if (requestState.error) {
    return (
      <ErrorState
        error={requestState.error}
        canRetryLoad={requestState.canRetryLoad}
        onRetry={requestState.retryLoad}
      />
    )
  }
  if (!site) return <LoadingState isLoading={isLoading} onReject={onReject} />
  if (decision.showResult && decision.resultData?.type === 'zcash') {
    return <ZcashResult {...decision.resultData} onClear={decision.clear} />
  }
  const evmNetworkToEnable = flags.isEvmConnect ? readLabeledNetwork(data.enableNetwork) : null
  const evmConnectionNetwork = flags.isEvmConnect
    ? (readLabeledNetwork(data.connectionNetwork) ?? evmNetworkToEnable)
    : null
  const connectLabel = t(evmNetworkToEnable ? 'dapp.enableAndConnect' : 'dapp.connect')

  if (flags.isEvmGasFunding) {
    return (
      <EvmGasFundingApproval
        data={data}
        requestId={requestId}
        walletId={scope.storageV2Account?.walletId ?? scope.currentWalletId}
        accountId={scope.storageV2Account?.accountId ?? scope.currentAccount?.id ?? null}
        accountLoading={scope.accountNetworksLoading}
        onRefreshAccount={() => void scope.refreshAccountNetworks()}
        site={site}
        fundingComplete={searchParams.get('fundingComplete') === '1'}
        isLoading={isLoading}
        onDecision={onDecision}
        onFund={navigate}
      />
    )
  }

  const signingReview = renderSigningRequest({
    t,
    requestState,
    site,
    scope,
    flags,
    review,
    fees,
    privacy,
    decision
  })
  if (signingReview) return signingReview

  if (action === 'taskAuthorization') {
    return (
      <TaskAuthorizationApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        isLoading={isLoading}
        onDecision={onDecision}
      />
    )
  }

  if (action === 'taskFunding') {
    return (
      <TaskFundingApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        isLoading={isLoading}
        onDecision={onDecision}
      />
    )
  }

  if (requestId && action === 'taskKeyExport') {
    return (
      <TaskKeyExportApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        requestId={requestId}
        onCancel={onReject}
      />
    )
  }

  if (action === 'workbenchConnect') {
    return (
      <WorkbenchConnectApproval
        origin={site.origin}
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        isLoading={isLoading}
        onDecision={onDecision}
      />
    )
  }

  if (action === 'shieldReceive' || action === 'shieldTransfer') {
    return (
      <ShieldDappApproval
        action={action}
        data={data}
        showExactNetworkFee={fees.hasShieldDepositFee}
        site={site}
        accountDisplayName={scope.accountDisplayName}
        isLoading={isLoading}
        onDecision={onDecision}
      />
    )
  }

  const confirmLabel = approvalConfirmLabel(t, {
    action,
    flags,
    connectLabel,
    dataAction: data.action,
    switchOnAdd: data.switchOnAdd
  })

  return (
    <ApprovalFooter
      action={action}
      isMultichainConnect={flags.isMultichainConnect}
      isLoading={isLoading}
      retryFee={Boolean(fees.retryFee)}
      confirmLabel={confirmLabel}
      confirmDisabled={isApprovalConfirmDisabled({
        isLoading,
        hasEnoughShieldingBalance: fees.hasEnoughShieldingBalance,
        isBonsai: fees.isBonsai,
        walletReady: requestState.walletReady,
        bonsaiFee: fees.bonsaiFee,
        usesFeeTiers: fees.usesFeeTiers,
        tieredFeeReady: fees.tieredFeeReady,
        retryFee: Boolean(fees.retryFee),
        flags,
        evmTransactionSummary: review.evmTransactionSummary,
        evmAddNetwork: review.evmAddNetwork,
        dataAction: data.action,
        evmMessageSummary: review.evmMessageSummary,
        bitcoinSigningSummary: review.bitcoinSigningSummary,
        nativeSigningSummary: review.nativeSigningSummary,
        action,
        accountsLength: data.accounts?.length ?? 0,
        selectedIdsLength: selection.selectedIds.length,
        scopes: data.scopes,
        selectedScopes: selection.selectedScopes
      })}
      viewingKeyReview={viewingKeyReview}
      site={site}
      onReject={onReject}
      onConfirm={onConfirm}
      onRetryFee={fees.feeEstimate.retry}
      onShareViewingKey={() => void decision.handleDecision(true, true)}
    >
      {renderContent(site)}
    </ApprovalFooter>
  )

  function renderContent(site: DAppSite) {
    switch (action) {
      case 'multichainConnect':
        return (
          <ConnectMultichain
            site={site}
            scopes={data.scopes}
            selections={selection.selectedScopes}
            onToggleAccount={selection.toggleMultichainAccount}
            onTogglePermission={selection.toggleScopeAccount}
          />
        )

      case 'bitcoinConnect':
      case 'solanaConnect':
      case 'nearConnect':
      case 'evmConnect':
      case 'connect':
        return (
          <ConnectAccounts
            site={site}
            data={data}
            zcash={action === 'connect'}
            isEvmConnect={flags.isEvmConnect}
            evmConnectionNetwork={evmConnectionNetwork}
            accountDisplayName={scope.accountDisplayName}
            currentAccount={scope.currentAccount}
            selection={selection}
          />
        )

      case 'evmNetwork':
        return <EvmNetworkReview site={site} data={data} evmAddNetwork={review.evmAddNetwork} />

      case 'bitcoinTransaction':
      case 'bitcoinMessage':
        return (
          <InvalidSigningRequest
            site={site}
            message={t('dapp.invalidBitcoinSummary')}
            messageRequest={action === 'bitcoinMessage'}
          />
        )

      case 'sendTransaction':
      case 'shieldFunds':
        return (
          <ZcashTransactionReview
            site={site}
            data={data}
            isSend={flags.isSend}
            isShield={flags.isShield}
            isBonsai={fees.isBonsai}
            fundingSource={fees.fundingSource}
            currentNetwork={scope.currentNetwork}
            bonsaiFee={fees.bonsaiFee}
            feeTier={fees.feeTier}
            onFeeTierChange={fees.setFeeTier}
            feeEstimate={fees.feeEstimate}
            preparationError={fees.preparationError}
            hasEnoughShieldingBalance={fees.hasEnoughShieldingBalance}
          />
        )

      case 'exportViewingKey':
        if (!viewingKeyReview) return null
        return <ViewingKeyReview site={site} viewingKeyReview={viewingKeyReview} />

      case 'signMessage':
        return <SignMessageReview site={site} data={data} currentNetwork={scope.currentNetwork} />

      case 'evmTransaction':
      case 'evmMessage':
      case 'solanaTransaction':
      case 'solanaMessage':
      case 'nearTransaction':
      case 'nearMessage':
      case 'nearDelegateAction':
        return (
          <InvalidSigningRequest
            site={site}
            message={t('dapp.invalidSummary')}
            messageRequest={flags.isEvmMessage || flags.isSolanaMessage || flags.isNearMessage}
          />
        )

      default:
        return <UnknownRequest site={site} />
    }
  }
}
