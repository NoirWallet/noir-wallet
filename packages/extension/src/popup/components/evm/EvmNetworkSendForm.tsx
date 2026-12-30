import { availableUsdPrice } from '@/popup/pages/send/utils/available-usd-price'
import { buildEvmSendDepositPath, resolveEvmDraftRecipient } from '@/services/send/evm-send-routing'
import { ListSkeleton } from '../ui/skeleton'
import type { RegisteredNetworkSendFormProps } from '../transaction/network-send-form-shared'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { PortfolioReadModel } from '@/core/portfolio'
import { formatEvmWeiAsGwei } from '@/core/chains/evm/fee-selection'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { Icon } from '@iconify/react'
import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import {
  TransactionNotice,
  type TransactionNoticeContent
} from '@/popup/components/transaction/TransactionNotice'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatInsufficientBalance } from '@/lib/format'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import { getSwapQuoteNotice, NO_SWAP_ROUTE_NOTICE } from '@/services/swap/swap-quote-error-message'
import { getEvmSendBalanceState } from '@/services/send/evm-send-validation'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  useNetworkFeePayerReset,
  NetworkFee,
  type NetworkFeeHandle,
  type NetworkFeeState
} from '@/popup/pages/gas-station/gas-panel'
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
import { displayedEvmMaximumFeeWei } from '@/services/send/network-fee-presentation'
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
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, state.review !== null)
  const fields = getEvmSendFields(state, t)
  const keyNotice = useNearAccessKeyUnavailableNotice(
    state.sendPrivately && !state.privatePreviewLoading ? state.privatePreviewError : null
  )
  const globalNotice = fields.recipient.invalid
    ? null
    : keyNotice && !state.error
      ? keyNotice
      : getEvmSendGlobalNotice(state, t)
  const review = getEvmSendReview(state, t)
  const reviewedFallbackFeeRaw =
    state.summary?.schema === 'evm.transaction.v1' ? state.summary.fields.maximumFeeWei : null
  const reviewFeeRaw = displayedEvmMaximumFeeWei(
    state.feeSelection,
    state.reviewedFeeDetails,
    reviewedFallbackFeeRaw
  )
  const reviewFeeAmount = reviewFeeRaw
    ? formatBaseUnitAmount(reviewFeeRaw, state.nativeDecimals)
    : state.fee
  const actions = getEvmSendActions(state, t('send.sendPrivately'))
  const reviewFeeDetails = state.reviewedFeeDetails
    ? {
        gasLimit: state.reviewedFeeDetails.gasLimit,
        maxFeePerGasWei: state.reviewedFeeDetails.maxFeePerGasWei,
        maxPriorityFeePerGasWei: state.reviewedFeeDetails.maxPriorityFeePerGasWei,
        gasPriceWei: state.reviewedFeeDetails.gasPriceWei ?? null,
        transactionType:
          state.reviewedFeeDetails.transactionType === 'legacy'
            ? ('legacy' as const)
            : ('eip1559' as const),
        ...(state.reviewedFeeDetails.tierMaximumFeeWei
          ? { tierMaximumFeeWei: state.reviewedFeeDetails.tierMaximumFeeWei }
          : {}),
        ...(state.reviewedFeeDetails.l1FeeWei
          ? { l1FeeWei: state.reviewedFeeDetails.l1FeeWei }
          : {})
      }
    : state.summary?.schema === 'evm.transaction.v1'
      ? {
          gasLimit: state.summary.fields.gasLimit,
          maxFeePerGasWei: state.summary.fields.maxFeePerGasWei ?? '0',
          maxPriorityFeePerGasWei: state.summary.fields.maxPriorityFeePerGasWei ?? '0',
          gasPriceWei: state.summary.fields.gasPriceWei,
          transactionType:
            state.summary.fields.transactionType === 'legacy'
              ? ('legacy' as const)
              : ('eip1559' as const)
        }
      : null
  const reviewFeeControl = (
    <NetworkFee
      ref={feeRef}
      transaction={
        state.review
          ? {
              intentKey: state.review.intentKey,
              chainId: state.chain.chain.id,
              family: state.chain.chain.family,
              sourceDomain: 'public',
              assetKind: state.asset.asset.kind,
              amountRaw: state.review.amountRaw,
              sourceAddress: state.review.sourceAddress,
              nativeAvailableRaw: state.nativeAvailableRaw,
              nativeSymbol: state.nativeSymbol,
              nativeDecimals: state.nativeDecimals
            }
          : undefined
      }
      fee={
        reviewFeeRaw
          ? {
              raw: reviewFeeRaw,
              symbol: state.nativeSymbol,
              decimals: state.nativeDecimals,
              l1FeeWei: state.reviewedFeeDetails?.l1FeeWei,
              details: reviewFeeDetails,
              standardFeeAmountRaw:
                state.reviewedFeeDetails?.tierMaximumFeeWei?.standard ?? reviewFeeRaw
            }
          : null
      }
      feeSelection={state.feeSelection}
      onFeeSelectionChange={state.handleReviewFeeSelectionChange}
      loading={state.updatingFee}
      onStateChange={setFeeState}
      loadTierPreviews={state.loadTierPreviews}
      fallback={
        <NetworkFeeTierPicker
          chainFamily="evm"
          tier={state.feeSelection.kind === 'tier' ? state.feeSelection.tier : 'standard'}
          selection={state.feeSelection}
          feeModel={
            reviewFeeDetails?.transactionType ??
            (state.feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559')
          }
          customDefaults={reviewFeeDetails}
          amount={reviewFeeAmount ?? '—'}
          symbol={state.nativeSymbol}
          onTierChange={tier => state.handleReviewFeeSelectionChange({ kind: 'tier', tier })}
          onSelectionChange={state.handleReviewFeeSelectionChange}
          loadTierPreviews={reviewFeeDetails ? state.loadTierPreviews : undefined}
          disabled={state.updatingFee || state.approving}
          details={
            state.summary?.schema === 'evm.transaction.v1' ? (
              <div className="space-y-2 border-t border-border/60 pt-3 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.gasLimit')}</span>
                  <span>{state.summary.fields.gasLimit}</span>
                </div>
                {state.summary.fields.transactionType === 'legacy' ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.gasPrice')}</span>
                    <AmountDisplay
                      value={formatEvmWeiAsGwei(state.summary.fields.gasPriceWei ?? '0')}
                      symbol="GWEI"
                      profile="fee"
                    />
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">{t('send.feePerGas')}</span>
                      <AmountDisplay
                        value={formatEvmWeiAsGwei(state.summary.fields.maxFeePerGasWei ?? '0')}
                        symbol="GWEI"
                        profile="fee"
                      />
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">{t('send.priorityFeePerGas')}</span>
                      <AmountDisplay
                        value={formatEvmWeiAsGwei(
                          state.summary.fields.maxPriorityFeePerGasWei ?? '0'
                        )}
                        symbol="GWEI"
                        profile="fee"
                      />
                    </div>
                  </>
                )}
              </div>
            ) : undefined
          }
        />
      }
    />
  )
  const reviewWithUsdFee = review
    ? {
        ...review,
        rows: review.rows.map(row =>
          row.label === t('send.networkFee')
            ? {
                ...row,
                content: reviewFeeControl
              }
            : row
        )
      }
    : review
  return (
    <SendTransferScreen
      form={{
        inline: !state.active,
        adapter: fields,
        footer: <SendFormActions {...actions} />,
        globalNotice,
        children: <EvmSendRouteDetails state={state} networkFeeNotice={null} />
      }}
      review={{
        active: state.active,
        approving: state.approving || Boolean(feeState?.submission),
        cancelDisabled: state.approving && !feeState?.submission,
        review: reviewWithUsdFee
          ? {
              ...reviewWithUsdFee,
              confirmDisabled:
                Boolean(reviewWithUsdFee.confirmDisabled) || Boolean(feeState?.blocked),
              error: feeState?.notice ? (
                <TransactionNotice message={feeState.notice} tone="warning" className="mt-3" />
              ) : (
                reviewWithUsdFee.error
              ),
              submissionTitle: feeState?.submission?.submissionTitle,
              submissionDescription: feeState?.submission?.submissionDescription,
              submissionAmount: feeState?.submission?.submissionAmount
            }
          : reviewWithUsdFee,
        titleId: 'evm-send-review-title',
        description: t('send.reviewEvm'),
        onCancel: () => {
          feeRef.current?.dismiss()
          void state.handleCloseReview()
        },
        onConfirm: () => {
          void (async () => {
            const funded = await feeRef.current?.confirm({
              payWithWallet: state.handleApprove,
              station: state.stationConfirm
            })
            if (funded?.error) state.setError(funded.error)
          })()
        }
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
    availableRaw: state.domainAvailableRaw,
    amountRaw: state.amountRaw,
    coversFee: sendPrivately && state.feeCoverage === 'cover',
    coverDebitExceedsBalance: state.coverDebitExceedsBalance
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
  privacyLabel: string
): ComponentProps<typeof SendFormActions> {
  const { route, sendPrivately, maximum } = state
  return {
    privacy:
      state.networkMode === 'mainnet' && state.support.support !== 'unsupported'
        ? { checked: sendPrivately, onChange: state.togglePrivacyRoute, label: privacyLabel }
        : undefined,
    disabled:
      !state.validAmount ||
      !state.validRecipient ||
      state.maximumPending ||
      !state.sourceAddress ||
      route === 'pending' ||
      (sendPrivately && (!state.privatePreviewReady || state.coverDebitExceedsBalance)),
    loading:
      state.preparing ||
      (state.maxSelected && maximum.loading) ||
      (state.privatePreviewKey !== null && state.privatePreviewLoading),
    onContinue: state.handleContinue
  }
}

function getEvmSendReview(state: EvmSendTransferState, t: Translator): SendReview | null {
  const {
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
    nativeSymbol,
    updatingFee,
    confirmationTime,
    maximumTotal,
    intentKey,
    error
  } = state
  if (!review || summary?.schema !== 'evm.transaction.v1') return null
  const common = {
    asset: {
      assetId: asset.asset.id,
      symbol: asset.metadata.symbol,
      icon: asset.metadata.iconUrl
    },
    amount: review.amount,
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
        content: <AmountDisplay value={fee} symbol={nativeSymbol} profile="fee" />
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
  t: Translator
): TransactionNoticeContent | null {
  const {
    error,
    sendPrivately,
    privatePreviewLoading,
    privatePreviewError,
    retryPrivatePreview,
    route,
    support
  } = state
  if (error) return { message: error }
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

function EvmSendRouteDetails({
  state,
  networkFeeNotice
}: {
  readonly state: EvmSendTransferState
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
    confirmationTime
  } = state
  const coverageAmounts = confidentialFeeCoverageAmounts({
    entered: state.amount,
    quotedReceive: privatePreviewReady && privatePreview ? privatePreview.estimatedReceive : null,
    exactInput: state.feeCoverage === 'deduct'
  })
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
