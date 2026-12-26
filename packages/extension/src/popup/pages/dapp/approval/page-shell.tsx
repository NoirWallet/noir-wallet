import { useTranslation } from '@/i18n'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { evmApprovalIconChain } from '@/config/icons'
import { readDisplayedErc20MetadataList } from '@/core/chains/evm/displayed-erc20-metadata'
import { EvmGasFundingApproval } from '@/popup/components/dapp/EvmGasFundingApproval'
import { ShieldDappApproval } from '@/popup/components/dapp/ShieldDappApproval'
import { TaskAuthorizationApproval } from '@/popup/components/dapp/TaskAuthorizationApproval'
import { TaskFundingApproval } from '@/popup/components/dapp/TaskFundingApproval'
import { TaskKeyExportApproval } from '@/popup/components/dapp/TaskKeyExportApproval'
import { WorkbenchConnectApproval } from '@/popup/components/dapp/WorkbenchConnectApproval'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { useNavigate } from '@/popup/provider/Router'
import { bundledTrustedErc20Metadata } from '@/services/hardware/signing-review/evm-review-metadata'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { ApprovalFooter } from './components/approval-footer'
import { ConfidentialTransferReview } from './components/confidential-transfer'
import { ConnectChain } from './components/connect-chain'
import { ConnectMultichain } from './components/connect-multichain'
import { ConnectZcash } from './components/connect-zcash'
import { EvmNetworkReview } from './components/evm-network'
import { InvalidSigningRequest } from './components/invalid-signing'
import { PrivacyControl } from './components/privacy-control'
import { PrivateTransferReview } from './components/private-transfer'
import { SignMessageReview } from './components/sign-message'
import { SigningReviewHost, SigningSummaryReview } from './components/signing-review-host'
import { UnknownRequest } from './components/unknown-request'
import { ViewingKeyReview } from './components/viewing-key-review'
import { ZcashTransactionReview } from './components/zcash-transaction'
import type { useDecision } from './hooks/use-decision'
import type { useFees } from './hooks/use-fees'
import type { usePrivacy } from './hooks/use-privacy'
import type { useRequest } from './hooks/use-request'
import type { useScope } from './hooks/use-scope'
import type { useSelection } from './hooks/use-selection'
import type { ApprovalActionFlags } from './utils/actions'
import { readLabeledNetwork } from './utils/accounts'
import { readSafeNativeCurrency } from './utils/fees'
import { approvalConfirmLabel, isApprovalConfirmDisabled } from './utils/labels'
import type { parseApprovalReview } from './utils/review'

export function PageShell({
  requestId,
  fundingComplete,
  requestState,
  scope,
  flags,
  review,
  selection,
  fees,
  privacy,
  decision,
  site
}: {
  readonly requestId: string | null
  readonly fundingComplete: boolean
  readonly requestState: ReturnType<typeof useRequest>
  readonly scope: ReturnType<typeof useScope>
  readonly flags: ApprovalActionFlags
  readonly review: ReturnType<typeof parseApprovalReview>
  readonly selection: ReturnType<typeof useSelection>
  readonly fees: ReturnType<typeof useFees>
  readonly privacy: ReturnType<typeof usePrivacy>
  readonly decision: ReturnType<typeof useDecision>
  readonly site: DAppSite
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { data, action, viewingKeyReview, isLoading } = requestState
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
        fundingComplete={fundingComplete}
        isLoading={isLoading}
        onDecision={approved => void decision.handleDecision(approved)}
        onFund={navigate}
      />
    )
  }

  const evmTokenMetadata = bundledTrustedErc20Metadata(
    scope.currentNetwork,
    review.evmMessageSummary?.chainId ?? review.evmTransactionSummary?.chainId
  )
  const evmDisplayTokenMetadata = readDisplayedErc20MetadataList(data.displayTokenMetadata)

  const renderSigningReview = (reviewNode: Parameters<typeof SigningReviewHost>[0]['review']) => (
    <SigningReviewHost
      review={reviewNode}
      accountNetworksLoading={scope.accountNetworksLoading}
      account={scope.storageV2Account}
      currentNetwork={scope.currentNetwork}
      requestId={requestId}
      onSigningChange={decision.setInlineSigningActive}
      onApprove={() => decision.handleDecision(true, false, { inlineSigning: true })}
      onApproveExternal={onFailure => decision.handleDecision(true, false, { onFailure })}
      onReject={() => decision.handleDecision(false)}
    />
  )

  if (flags.isEvmMessage && review.evmMessageSummary) {
    return renderSigningReview(
      <SigningSummaryReview
        summary={review.evmMessageSummary}
        chainName="EVM"
        iconChain={evmApprovalIconChain(
          review.evmMessageSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={scope.accountDisplayName}
        accountAddress={review.evmMessageSummary.fields.signer}
        source={{ kind: 'dapp', site }}
        accountMode={review.evmExecutionMode}
        evmPresentation={{
          tokenMetadata: evmTokenMetadata,
          displayTokenMetadata: evmDisplayTokenMetadata
        }}
        typedDataJson={typeof data.typedDataJson === 'string' ? data.typedDataJson : undefined}
        isSubmitting={isLoading}
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
      />
    )
  }

  const evmPrivacyControl = privacy.privacyTransferEligible ? (
    <PrivacyControl
      privacyTransferAvailable={privacy.privacyTransferAvailable}
      sendPrivately={privacy.sendPrivately}
      isLoading={isLoading}
      privacyUpdateError={privacy.privacyUpdateError}
      privacyError={data.privacyError}
      privacyRetryEnabled={privacy.privacyRetryEnabled}
      onToggle={enabled => void privacy.handleEvmTransferPrivacyChange(enabled)}
    />
  ) : undefined

  if (flags.isEvmTransaction && privacy.sendPrivately) {
    return (
      <PrivateTransferReview
        site={site}
        transfer={privacy.selectedPrivateTransfer}
        privacyNow={privacy.privacyNow}
        privacyError={data.privacyError}
        privacyUpdateError={privacy.privacyUpdateError}
        privateTransferReady={privacy.privateTransferReady}
        isLoading={isLoading}
        privacyControl={evmPrivacyControl}
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
        onRetryPrivacy={() => void privacy.handleEvmTransferPrivacyChange(true)}
      />
    )
  }

  if (flags.isEvmTransaction && review.evmTransactionSummary) {
    const { decimals: nativeDecimals, symbol: nativeSymbol } = readSafeNativeCurrency(data)
    const feeAmount = formatBaseUnitDecimalAmount(
      review.evmTransactionSummary.fields.maximumFeeWei,
      nativeDecimals
    )
    return renderSigningReview(
      <SigningSummaryReview
        summary={review.evmTransactionSummary}
        chainName="EVM"
        iconChain={evmApprovalIconChain(
          review.evmTransactionSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={scope.accountDisplayName}
        accountAddress={review.evmTransactionSummary.fields.from}
        source={{ kind: 'dapp', site }}
        accountMode={review.evmExecutionMode}
        isSubmitting={isLoading}
        confirmDisabled={!!privacy.privacyUpdateError || !privacy.privacyRevisionReady}
        notice={evmPrivacyControl}
        evmPresentation={{
          nativeCurrency: { symbol: nativeSymbol, decimals: nativeDecimals },
          directContract: data.privacyRoute === 'direct-contract',
          tokenMetadata: evmTokenMetadata,
          displayTokenMetadata: evmDisplayTokenMetadata
        }}
        siteAmountRaw={typeof data.siteAmountRaw === 'string' ? data.siteAmountRaw : undefined}
        onEditSpendingCap={
          decision.inlineSigningActive ? undefined : fees.handleEvmApprovalAmountChange
        }
        feeControl={
          data.feeEditingAvailable ? (
            <NetworkFeeTierPicker
              chainFamily="evm"
              tier={
                fees.dappEvmFeeSelection.kind === 'tier'
                  ? fees.dappEvmFeeSelection.tier
                  : 'standard'
              }
              selection={fees.dappEvmFeeSelection}
              feeModel={
                review.evmTransactionSummary.fields.transactionType === 'legacy'
                  ? 'legacy'
                  : 'eip1559'
              }
              customDefaults={review.evmTransactionSummary.fields}
              amount={feeAmount}
              symbol={nativeSymbol}
              onTierChange={fees.handleNetworkFeeTierChange}
              onSelectionChange={fees.handleEvmFeeSelectionChange}
              loadTierPreviews={fees.loadEvmFeeTierPreviews}
              disabled={isLoading || decision.inlineSigningActive}
            />
          ) : undefined
        }
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
      />
    )
  }

  if (flags.isEvmPrivateTransfer) {
    return (
      <ConfidentialTransferReview
        site={site}
        transfer={review.evmPrivateTransfer}
        isLoading={isLoading}
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
      />
    )
  }

  if (review.bitcoinSigningSummary) {
    const address =
      review.bitcoinSigningSummary.schema === 'bitcoin.psbt.v1'
        ? review.bitcoinSigningSummary.fields.signer
        : review.bitcoinSigningSummary.fields.address
    return renderSigningReview(
      <SigningSummaryReview
        summary={review.bitcoinSigningSummary}
        chainName="Bitcoin"
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={scope.accountDisplayName}
        accountAddress={address}
        source={{ kind: 'dapp', site }}
        isSubmitting={isLoading}
        feeControl={
          flags.isBitcoinTransaction &&
          review.bitcoinSigningSummary.schema === 'bitcoin.psbt.v1' &&
          data.feeEditingAvailable ? (
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={fees.dappNetworkFeeTier}
              amount={formatBaseUnitDecimalAmount(review.bitcoinSigningSummary.fields.feeSats, 8)}
              symbol="BTC"
              onTierChange={fees.handleNetworkFeeTierChange}
              disabled={isLoading || decision.inlineSigningActive}
            />
          ) : undefined
        }
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
      />
    )
  }

  if (review.nativeSigningSummary) {
    const solana = review.nativeSigningSummary.schema.startsWith('solana.')
    const address =
      review.nativeSigningSummary.schema === 'solana.transaction.v1'
        ? review.nativeSigningSummary.fields.feePayer
        : review.nativeSigningSummary.schema === 'solana.message.v1'
          ? review.nativeSigningSummary.fields.signer
          : review.nativeSigningSummary.fields.signerId
    return renderSigningReview(
      <SigningSummaryReview
        summary={review.nativeSigningSummary}
        chainName={solana ? 'Solana' : 'NEAR'}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={scope.accountDisplayName}
        accountAddress={address}
        source={{ kind: 'dapp', site }}
        isSubmitting={isLoading}
        onReject={() => void decision.handleDecision(false)}
        onConfirm={() => void decision.handleDecision(true)}
      />
    )
  }

  if (action === 'taskAuthorization') {
    return (
      <TaskAuthorizationApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        isLoading={isLoading}
        onDecision={approved => void decision.handleDecision(approved)}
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
        onDecision={approved => void decision.handleDecision(approved)}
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
        onCancel={() => void decision.handleDecision(false)}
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
        onDecision={approved => void decision.handleDecision(approved)}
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
        onDecision={approved => void decision.handleDecision(approved)}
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
      onReject={() => void decision.handleDecision(false)}
      onConfirm={() => void decision.handleDecision(true)}
      onRetryFee={() => fees.feeEstimate.retry()}
      onShareViewingKey={() => void decision.handleDecision(true, true)}
    >
      {renderContent()}
    </ApprovalFooter>
  )

  function renderContent() {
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
        return (
          <ConnectChain
            site={site}
            data={data}
            isEvmConnect={flags.isEvmConnect}
            evmConnectionNetwork={evmConnectionNetwork}
            accountDisplayName={scope.accountDisplayName}
            selectedIds={selection.selectedIds}
            editingAccounts={selection.editingAccounts}
            onToggleAccount={selection.toggleAccount}
            onEditAccounts={() => selection.setEditingAccounts(true)}
            onDoneEditing={() => selection.setEditingAccounts(false)}
            onSelectAll={selection.setSelectedIds}
          />
        )

      case 'evmNetwork':
        return <EvmNetworkReview site={site} data={data} evmAddNetwork={review.evmAddNetwork} />

      case 'evmTransaction':
      case 'evmMessage':
        return (
          <InvalidSigningRequest
            site={site}
            message={t('dapp.invalidSummary')}
            messageRequest={action === 'evmMessage'}
          />
        )

      case 'bitcoinTransaction':
      case 'bitcoinMessage':
        return (
          <InvalidSigningRequest
            site={site}
            message={t('dapp.invalidBitcoinSummary')}
            messageRequest={action === 'bitcoinMessage'}
          />
        )

      case 'connect':
        return (
          <ConnectZcash
            site={site}
            data={data}
            accountDisplayName={scope.accountDisplayName}
            currentAccount={scope.currentAccount}
            selectedIds={selection.selectedIds}
            editingAccounts={selection.editingAccounts}
            onToggleAccount={selection.toggleAccount}
            onEditAccounts={() => selection.setEditingAccounts(true)}
            onDoneEditing={() => selection.setEditingAccounts(false)}
            onSelectAll={selection.setSelectedIds}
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

      case 'solanaTransaction':
      case 'solanaMessage':
      case 'nearTransaction':
      case 'nearMessage':
      case 'nearDelegateAction':
        return (
          <InvalidSigningRequest
            site={site}
            message={t('dapp.invalidSummary')}
            messageRequest={action === 'solanaMessage' || action === 'nearMessage'}
          />
        )

      default:
        return <UnknownRequest site={site} />
    }
  }
}
