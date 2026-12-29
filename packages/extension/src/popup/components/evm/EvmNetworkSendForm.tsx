import { availableUsdPrice } from '@/popup/pages/send/utils/available-usd-price'
import { buildEvmSendDepositPath, resolveEvmDraftRecipient } from '@/services/send/evm-send-routing'
import { ListSkeleton } from '../ui/skeleton'
import type { RegisteredNetworkSendFormProps } from '../transaction/network-send-form-shared'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { PortfolioReadModel } from '@/core/portfolio'
import { formatEvmWeiAsGwei } from '@/core/chains/evm/fee-selection'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { Icon } from '@iconify/react'
import { useEffect, useRef, type ComponentProps } from 'react'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import {
  TransactionNotice,
  type TransactionNoticeContent
} from '@/popup/components/transaction/TransactionNotice'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatInsufficientBalance } from '@/lib/format'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import { getSwapQuoteNotice, NO_SWAP_ROUTE_NOTICE } from '@/services/swap/swap-quote-error-message'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  GasStationNetworkFee,
  createGasStationPreview,
  gasStationSubmissionCopy,
  useGasStationCatalog,
  useGasStationFormFeeBalance,
  resolveGasPayerBalanceNotice
} from '@/popup/pages/gas-station/gas-panel'
import {
  resolveEvmSendNetworkFeeNotice,
  getEvmSendBalanceState,
  getEvmSendNativeFeeError,
  isEvmStationReviewCurrent
} from '@/services/send/evm-send-validation'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  SendFormActions,
  SendRouteInfoCard,
  type SendFormAdapter
} from '../transaction/SendInputCards'
import { SendTransferScreen } from '../transaction/SendTransferView'
import type { SendReview } from '../transaction/TransactionReviewView'
import { ConfidentialFeeCoverage } from '../transaction/ConfidentialFeeCoverage'
import { ShieldProviderLabel } from '../portfolio/shield-providers'
import { confidentialFeeCoverageAmounts } from '@/services/send/fee-coverage'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useEvmSendTransfer, type EvmSendTransferState } from '@/popup/hooks/useEvmSendTransfer'
import { useTranslation, type Translator } from '@/i18n'
import { useNearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'

export function EvmNetworkSendForm(props: RegisteredNetworkSendFormProps) {
  const { flow } = props
  if (!flow.visibleModel || flow.requestedSourceMode === 'private') return null
  if (!flow.formCatalogAccount)
    return (
      <div className="px-4 py-6">
        {flow.accountCatalogLoading ? (
          <ListSkeleton rows={1} label={flow.t('portfolio.loadingAccount')} />
        ) : (
          <TransactionNotice
            message={flow.t('portfolio.accountLoadFailed')}
            onRetry={() => void flow.refreshAccountCatalog()}
          />
        )}
      </div>
    )
  return (
    <EvmSendForm
      {...props}
      catalogAccount={flow.formCatalogAccount}
      portfolio={flow.visibleModel}
    />
  )
}

function EvmSendForm({
  flow,
  selection,
  active,
  onSelectAsset,
  catalogAccount,
  portfolio
}: RegisteredNetworkSendFormProps & {
  readonly catalogAccount: AccountNetworksView
  readonly portfolio: PortfolioReadModel
}) {
  const assetId = selection.asset.asset.id
  const { shieldModeRequest } = flow
  const state = useEvmSendTransfer({
    active,
    catalogAccount,
    catalog: flow.accountCatalog,
    onSelectAsset,
    onSelectShield: (recipient, amount) =>
      flow.switchSource('shield', assetId, recipient, selection.chain.chain.id, amount),
    onOpenDestinationNetworks: () => flow.requestDestinationCache(attempt => attempt + 1),
    destinationNetworks: flow.destinationNetworks,
    onSelectDestinationNetwork: flow.selectDestinationNetwork,
    selection,
    portfolio,
    priceUsd: availableUsdPrice(selection.asset, flow.assetPrices),
    onFundPrivate: flow.canFundPrivate
      ? () => flow.navigate(buildEvmSendDepositPath(assetId))
      : undefined,
    initialRecipient: resolveEvmDraftRecipient(
      flow.currentSession.publicRecipient,
      flow.returnDraft?.recipient
    ),
    initialAmount: flow.returnDraft?.amount ?? flow.currentSession.publicAmount,
    initialDraft: flow.publicPrivateDraft ?? undefined,
    onSubmitted: value => flow.setSubmission({ family: 'evm', value })
  })
  const handledShieldModeRequest = useRef(shieldModeRequest)
  useEffect(() => {
    if (handledShieldModeRequest.current === shieldModeRequest) return
    handledShieldModeRequest.current = shieldModeRequest
    if (!state.active || state.preparing || state.approving || state.updatingFee || state.review)
      return
    state.selectShield('shield')
  }, [shieldModeRequest, state])

  const { t } = useTranslation()
  const fields = getEvmSendFields(state, t)
  const keyNotice = useNearAccessKeyUnavailableNotice(
    state.sendPrivately && !state.privatePreviewLoading ? state.privatePreviewError : null
  )
  const globalNotice = fields.recipient.invalid ? null : getEvmSendGlobalNotice(state, t, keyNotice)
  const gasStation = useGasStationCatalog({
    chainId: state.chain.chain.id,
    family: state.chain.chain.family,
    sourceDomain: 'public'
  })
  const nativeFeeError = getEvmSendNativeFeeError({
    assetKind: state.asset.asset.kind,
    payer: state.gasPayer,
    tokenFeeBalanceError: state.tokenFeeBalanceError,
    previewBalanceError: state.previewBalanceError
  })
  const stationFee = useGasStationFormFeeBalance({
    enabled:
      gasStation.supported && !state.feePreview.loading && state.feePreview.amountRaw !== null,
    walletId: state.walletId,
    networkMode: state.networkMode,
    chainId: state.chain.chain.id,
    feeAmountRaw: state.feePreview.amountRaw,
    standardFeeAmountRaw: state.feePreview.details?.tierMaximumFeeWei?.standard ?? null,
    nativeDecimals: state.nativeDecimals,
    feeLoading: state.feePreview.loading,
    l1FeeWei: state.feePreview.details?.l1FeeWei,
    payer: state.gasPayer
  })
  const networkFeeMessage =
    state.asset.asset.kind === 'token' && state.feePreview.amountRaw && !state.feePreview.loading
      ? (resolveGasPayerBalanceNotice(
          {
            payer: gasStation.supported ? state.gasPayer : 'token',
            nativeSymbol: state.nativeSymbol,
            nativeAvailableRaw: state.nativeAvailableRaw,
            feeRaw: state.feePreview.amountRaw,
            l1FeeWei: state.feePreview.details?.l1FeeWei,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        ) ?? (state.gasPayer === 'token' ? nativeFeeError : null))
      : resolveEvmSendNetworkFeeNotice(
          {
            nativeFeeError,
            nativeSymbol: state.nativeSymbol,
            gasStationSupported: gasStation.supported,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
  const actions = getEvmSendActions(state, t('send.sendPrivately'), Boolean(networkFeeMessage))
  const stationFeeProps = gasStation.supported ? { state, feeUsd: stationFee.displayUsd } : null
  return (
    <SendTransferScreen
      form={{
        inline: !state.active,
        adapter: fields,
        footer: <SendFormActions {...actions} />,
        globalNotice,
        children: (
          <EvmSendRouteDetails
            state={state}
            stationFee={stationFeeProps && <EvmStationFee {...stationFeeProps} mode="form" />}
            networkFeeNotice={
              !fields.recipient.invalid && networkFeeMessage
                ? { message: networkFeeMessage }
                : state.sendPrivately && state.privateFormFeeError
                  ? { message: state.privateFormFeeError, tone: 'warning' }
                  : null
            }
          />
        )
      }}
      review={{
        active: state.active,
        approving: state.approving || state.fundingPhase !== null,
        cancelDisabled: state.approving && state.fundingPhase === null,
        review: getEvmSendReview(
          state,
          t,
          stationFeeProps && <EvmStationFee {...stationFeeProps} mode="review" />
        ),
        titleId: 'evm-send-review-title',
        description: t('send.reviewEvm'),
        onCancel: () => void state.handleCloseReview(),
        onConfirm: state.handleApprove
      }}
      destinationPicker={
        fields.recipient.network.onSelect
          ? {
              open: state.networkPickerOpen,
              onOpenChange: state.setNetworkPickerOpen,
              selectedId: state.chain.chain.id,
              options: state.destinationNetworkOptions,
              onSelect: state.selectDestinationNetwork
            }
          : undefined
      }
    />
  )
}

function getEvmSendFields(state: EvmSendTransferState, t: Translator): SendFormAdapter {
  const { asset, chain, maximum, route, sendPrivately } = state
  const symbol = asset.metadata.symbol
  const network = chain.chain.displayName
  const networkIcon = resolveChainIconAlias(chain.chain.family, network, chain.chain.id)
  const canSelectNetwork =
    !sendPrivately && (state.destinationNetworks.length > 1 || state.networkPickerOpen)
  const recipientInvalid = Boolean(state.recipient && !state.validRecipient)
  const { hasBalance, insufficientBalance } = getEvmSendBalanceState({
    assetKind: asset.asset.kind,
    availableRaw: state.domainAvailableRaw,
    amountRaw: state.amountRaw,
    coversFee: sendPrivately && state.feeCoverage === 'cover',
    coverDebitExceedsBalance: state.coverDebitExceedsBalance,
    previewBalanceError: state.previewBalanceError
  })
  return {
    amount: {
      ariaLabel: t('send.assetAmount', { symbol }),
      value: state.amountDraft,
      decimals: asset.metadata.decimals,
      invalid: insufficientBalance,
      onChange: state.setInputAmount,
      notice: insufficientBalance
        ? { message: formatInsufficientBalance(symbol), tone: 'warning' }
        : !recipientInvalid && state.maximumError
          ? { message: state.maximumError, onRetry: state.handleMaximum }
          : null
    },
    asset: {
      assetId: asset.asset.id,
      symbol,
      icon: asset.metadata.iconUrl,
      networkName: network,
      blockchain: networkIcon,
      onSelectAsset: state.selectAsset
    },
    balance: {
      value:
        state.domainAvailableRaw === null
          ? null
          : formatBaseUnitDecimalAmount(state.availableRaw, asset.metadata.decimals),
      testId: 'send-available-balance'
    },
    maximum: {
      selected: state.maxHighlighted,
      disabled:
        route === 'pending' ||
        !state.sourceAddress ||
        !hasBalance ||
        (asset.asset.kind === 'native' && !state.validRecipient) ||
        maximum.loading,
      onClick: state.selectMaximum
    },
    recipient: {
      id: 'evm-send-recipient',
      value: state.recipient,
      onChange: state.setInputRecipient,
      placeholder: t('send.enterAddress'),
      invalid: recipientInvalid,
      network: {
        name: network,
        icon: networkIcon,
        onSelect: canSelectNetwork ? state.openDestinationNetworks : undefined
      },
      onSelectRecipient: () => void state.handleSelectRecipient(),
      notice: recipientInvalid
        ? {
            message: state.recipientPolicyError ?? t('transaction.nonZeroEvmAddress'),
            onRetry:
              state.canMoveRecipient && state.recipientPolicyError
                ? () => void state.handleMoveRecipient()
                : undefined,
            retryLabel: t('portfolio.deposit')
          }
        : null
    }
  }
}

function getEvmSendActions(
  state: EvmSendTransferState,
  privacyLabel: string,
  insufficientNetworkFee: boolean
): ComponentProps<typeof SendFormActions> {
  const { route, sendPrivately, feePreview, maximum } = state
  const feeLoading = feePreview.loading
  const missingStationFee =
    state.gasPayer === 'station' &&
    !feePreview.amountRaw &&
    (route === 'onchain' || feePreview.details !== null)
  return {
    privacy:
      state.networkMode === 'mainnet' && state.support.support !== 'unsupported'
        ? { checked: sendPrivately, onChange: state.togglePrivacyRoute, label: privacyLabel }
        : undefined,
    disabled:
      !state.validAmount ||
      !state.validRecipient ||
      Boolean(state.previewBalanceError) ||
      insufficientNetworkFee ||
      state.maximumPending ||
      !state.sourceAddress ||
      route === 'pending' ||
      (sendPrivately &&
        (!state.privatePreviewReady ||
          state.coverDebitExceedsBalance ||
          !state.privateFormFeeReady)) ||
      (state.tokenFeeBalanceError !== null && state.gasPayer !== 'station') ||
      missingStationFee ||
      feeLoading,
    loading:
      state.preparing ||
      (state.maxSelected && maximum.loading) ||
      feeLoading ||
      (state.privatePreviewKey !== null && state.privatePreviewLoading),
    onContinue: state.handleContinue
  }
}

function getEvmSendReview(
  state: EvmSendTransferState,
  t: Translator,
  stationFee: React.ReactElement | null
): SendReview | null {
  const {
    approving,
    review,
    summary,
    asset,
    reviewFiat,
    chain,
    bundledAsset,
    accountDisplayName,
    reviewRecipientRole,
    recipientContactName,
    fee,
    loadTierPreviews,
    nativeSymbol,
    handleReviewFeeSelectionChange,
    updatingFee,
    confirmationTime,
    maximumTotal,
    intentKey,
    error,
    stationReview,
    fundingPhase,
    fundingStatus,
    nativeDecimals,
    sourceAddress
  } = state
  if (!review && !stationReview) return null
  const common = {
    asset: { assetId: asset.asset.id, symbol: asset.metadata.symbol, icon: asset.metadata.iconUrl },
    fiatValue: reviewFiat,
    network: formatPortfolioNetworkName(chain),
    error: error ? <TransactionNotice message={error} className="mt-3" /> : undefined
  }
  const partyRows = (from: string) =>
    [
      {
        label: t('send.sendFrom'),
        showDuringSubmission: true,
        content: (
          <TransactionReviewParty
            accountName={accountDisplayName}
            domain="public"
            address={from}
            chain={chain.chain}
          />
        )
      },
      {
        label: t('send.recipient'),
        showDuringSubmission: true,
        content: (
          <TransactionReviewParty
            accountName={recipientContactName}
            domain={
              reviewRecipientRole === 'unknown'
                ? undefined
                : reviewRecipientRole === 'confidential'
                  ? 'private'
                  : 'public'
            }
            address={review?.recipient ?? state.recipient}
            chain={chain.chain}
          />
        )
      }
    ] as const
  if (stationReview && !review) {
    const submission = gasStationSubmissionCopy(fundingPhase, fundingStatus, t)
    return {
      ...common,
      amount: state.amount,
      rows: [
        ...partyRows(stationReview.sourceAddress),
        {
          label: t('send.networkFee'),
          showDuringSubmission: true,
          content: stationFee ?? (
            <AmountDisplay
              value={formatBaseUnitAmount(stationReview.feeRaw, nativeDecimals)}
              symbol={nativeSymbol}
              profile="fee"
            />
          )
        }
      ],
      confirmLabel: t('send.confirm'),
      confirmDisabled:
        !sourceAddress || !isEvmStationReviewCurrent(stationReview, intentKey, state.feeSelection),
      submissionTitle: submission?.submissionTitle,
      submissionDescription: submission?.submissionDescription
    }
  }
  if (!review || summary?.schema !== 'evm.transaction.v1') return null
  const warnCustomToken = summary.review.level === 'caution' && !bundledAsset
  return {
    ...common,
    amount: review.amount,
    notice:
      review.privacyWarning || warnCustomToken ? (
        <TransactionNotice
          className="mb-3"
          tone="warning"
          message={
            <>
              {review.privacyWarning}
              {warnCustomToken && (
                <>
                  {review.privacyWarning ? ' ' : ''}
                  {t('send.reviewCustomToken')}
                </>
              )}
            </>
          }
        />
      ) : undefined,
    rows: [
      ...partyRows(summary.fields.from),
      {
        label: t('send.networkFee'),
        content: stationFee ?? (
          <NetworkFeeTierPicker
            chainFamily="evm"
            tier={review.feeSelection.kind === 'tier' ? review.feeSelection.tier : 'standard'}
            selection={review.feeSelection}
            feeModel={summary.fields.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
            customDefaults={{
              gasLimit: summary.fields.gasLimit,
              maxFeePerGasWei: summary.fields.maxFeePerGasWei ?? '0',
              maxPriorityFeePerGasWei: summary.fields.maxPriorityFeePerGasWei ?? '0',
              gasPriceWei: summary.fields.gasPriceWei
            }}
            amount={fee}
            symbol={nativeSymbol}
            onTierChange={tier => handleReviewFeeSelectionChange({ kind: 'tier', tier })}
            onSelectionChange={handleReviewFeeSelectionChange}
            loadTierPreviews={loadTierPreviews}
            disabled={updatingFee || approving}
            details={
              <div className="space-y-2 border-t border-border/60 pt-3 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.gasLimit')}</span>
                  <span>{summary.fields.gasLimit}</span>
                </div>
                {summary.fields.transactionType === 'legacy' ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.gasPrice')}</span>
                    <AmountDisplay
                      value={formatEvmWeiAsGwei(summary.fields.gasPriceWei ?? '0')}
                      symbol="GWEI"
                      profile="fee"
                    />
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">{t('send.feePerGas')}</span>
                      <AmountDisplay
                        value={formatEvmWeiAsGwei(summary.fields.maxFeePerGasWei ?? '0')}
                        symbol="GWEI"
                        profile="fee"
                      />
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">{t('send.priorityFeePerGas')}</span>
                      <AmountDisplay
                        value={formatEvmWeiAsGwei(summary.fields.maxPriorityFeePerGasWei ?? '0')}
                        symbol="GWEI"
                        profile="fee"
                      />
                    </div>
                  </>
                )}
              </div>
            }
          />
        )
      },
      {
        label: t('send.estimatedTime'),
        content: <span title={t('send.estimateFirstConfirmation')}>{confirmationTime}</span>
      },
      ...(maximumTotal
        ? [
            {
              label: t('send.maximumTotal'),
              content: <AmountDisplay value={maximumTotal} symbol={nativeSymbol} />
            }
          ]
        : [])
    ],
    confirmLabel: t(review.privacyWarning ? 'send.sendAnyway' : 'send.confirm'),
    preparing: updatingFee,
    confirmDisabled: review.intentKey !== intentKey
  }
}

function getEvmSendGlobalNotice(
  state: EvmSendTransferState,
  t: Translator,
  keyNotice: TransactionNoticeContent | null
): TransactionNoticeContent | null {
  const {
    error,
    tokenFeeBalanceError,
    sendPrivately,
    privatePreviewLoading,
    privatePreviewError,
    retryPrivatePreview,
    route,
    support
  } = state
  if (error && error !== tokenFeeBalanceError) return { message: error }
  if (keyNotice) return keyNotice
  if (sendPrivately && state.privateFormFeeError) {
    return { message: state.privateFormFeeError, tone: 'warning' }
  }
  if (sendPrivately && !privatePreviewLoading && privatePreviewError) {
    const quoteNotice = getSwapQuoteNotice(privatePreviewError, t)
    return {
      message: quoteNotice ?? privatePreviewError,
      tone: quoteNotice ? 'muted' : 'warning',
      onRetry: privatePreviewError === NO_SWAP_ROUTE_NOTICE ? undefined : retryPrivatePreview
    }
  }
  if (route === 'pending' && !support.loading) {
    return {
      message:
        support.support === 'unsupported'
          ? t('transaction.confidentialUnsupported')
          : t('transaction.confidentialCheckFailed'),
      onRetry: support.retry
    }
  }
  return null
}

function EvmStationFee({
  state,
  feeUsd,
  mode
}: {
  readonly state: EvmSendTransferState
  readonly feeUsd: string | null
  readonly mode: 'form' | 'review'
}) {
  const { feePreview, feeSelection, nativeSymbol, previewFee, loadTierPreviews } = state
  const onSelectionChange =
    mode === 'review' ? state.handleReviewFeeSelectionChange : state.handleFormFeeSelectionChange
  return (
    <GasStationNetworkFee
      preview={createGasStationPreview({
        walletId: state.walletId,
        accountId: state.accountId,
        networkMode: state.networkMode,
        chainId: state.chain.chain.id,
        feeSelection: state.feeSelection,
        feePreview: state.feePreview,
        nativeDecimals: state.nativeDecimals,
        nativeSymbol,
        payer: state.gasPayer,
        onPayerChange: state.setGasPayer,
        onSelectSpeed: tier => state.handleFormFeeSelectionChange({ kind: 'tier', tier }),
        onFeeSelectionChange: onSelectionChange
      })}
      amount={previewFee}
      symbol={nativeSymbol}
      usd={feeUsd}
      feeSelection={feeSelection}
      details={feePreview.details}
      loading={feePreview.loading}
      onTierChange={tier => onSelectionChange({ kind: 'tier', tier })}
      onSelectionChange={onSelectionChange}
      loadTierPreviews={loadTierPreviews}
    />
  )
}

function EvmSendRouteDetails({
  state,
  stationFee,
  networkFeeNotice
}: {
  readonly state: EvmSendTransferState
  readonly stationFee: React.ReactElement | null
  readonly networkFeeNotice: TransactionNoticeContent | null
}) {
  const { t } = useTranslation()
  const {
    sendPrivately,
    privatePreviewLoading,
    privatePreviewReady,
    privatePreview,
    privateRouteCostFiat,
    asset,
    route,
    feeSelection,
    feePreview,
    loadTierPreviews,
    previewFee,
    nativeSymbol,
    handleFormFeeSelectionChange,
    confirmationTime
  } = state
  const coverageAmounts = confidentialFeeCoverageAmounts({
    entered: state.amount,
    quotedReceive: privatePreviewReady && privatePreview ? privatePreview.estimatedReceive : null,
    exactInput: state.feeCoverage === 'deduct'
  })
  const networkFeeControl = stationFee ?? (
    <NetworkFeeTierPicker
      chainFamily="evm"
      tier={feeSelection.kind === 'tier' ? feeSelection.tier : 'standard'}
      selection={feeSelection}
      customDefaults={feePreview.details}
      feeModel={
        feePreview.details?.transactionType ??
        (feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559')
      }
      amount={previewFee}
      symbol={nativeSymbol}
      layout="inline"
      disabled={feePreview.loading}
      onTierChange={tier => handleFormFeeSelectionChange({ kind: 'tier', tier })}
      onSelectionChange={handleFormFeeSelectionChange}
      loadTierPreviews={feePreview.details ? loadTierPreviews : undefined}
    />
  )
  return (
    <>
      {sendPrivately && (
        <ConfidentialFeeCoverage
          value={state.feeCoverage}
          onValueChange={state.changeFeeCoverage}
          coveredAmount={coverageAmounts.coveredAmount}
          deductedAmount={coverageAmounts.deductedAmount}
          symbol={asset.metadata.symbol}
        />
      )}
      {sendPrivately && (
        <SendRouteInfoCard
          networkFeeNotice={networkFeeNotice}
          networkFee={networkFeeControl}
          provider={
            <ShieldProviderLabel provider="near-confidential">
              {privatePreviewLoading && (
                <Icon
                  icon="lucide:loader-circle"
                  width={14}
                  height={14}
                  className="animate-spin text-muted"
                />
              )}
            </ShieldProviderLabel>
          }
          fee={
            privatePreviewReady && privatePreview ? (
              privatePreview.quote.appFeeBps ? (
                <QuoteFeeAmount
                  sourceAmountRaw={privatePreview.sourceAmountRaw}
                  decimals={asset.metadata.decimals}
                  symbol={asset.metadata.symbol}
                  bps={privatePreview.quote.appFeeBps}
                  fallbackAmount={privatePreview.routeCost}
                />
              ) : privateRouteCostFiat ? (
                `~${privateRouteCostFiat}`
              ) : privatePreview.routeCost === null ? (
                '—'
              ) : (
                <AmountDisplay
                  value={privatePreview.routeCost}
                  symbol={asset.metadata.symbol}
                  profile="fee"
                />
              )
            ) : (
              '—'
            )
          }
          estimatedReceive={
            privatePreviewReady && privatePreview
              ? state.feeCoverage === 'cover'
                ? privatePreview.quote.amountIn
                  ? {
                      value: formatBaseUnitDecimalAmount(
                        privatePreview.quote.amountIn,
                        asset.metadata.decimals
                      ),
                      symbol: asset.metadata.symbol,
                      payAtMost: true
                    }
                  : undefined
                : { value: privatePreview.estimatedReceive, symbol: asset.metadata.symbol }
              : undefined
          }
        />
      )}
      {route === 'onchain' && (
        <SendRouteInfoCard
          networkFeeNotice={networkFeeNotice}
          networkFee={networkFeeControl}
          time={
            confirmationTime === '—' ? undefined : (
              <span title={t('send.confirmationDependsOnNetwork')}>{confirmationTime}</span>
            )
          }
        />
      )}
    </>
  )
}
