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
import { formatPortfolioNetworkName } from '@/popup/services/portfolio-format'
import { getSwapQuoteNotice, NO_SWAP_ROUTE_NOTICE } from '@/popup/services/swap-quote-error-message'
import { formatEvmWeiAsGwei } from '@/infrastructure/chains/evm'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  createGasStationPreview,
  gasStationSubmissionCopy,
  NetworkFee,
  useGasStationCatalog,
  useGasStationFormFeeBalance,
  resolveContinueGasPayer,
  resolveFormGasPayerBalanceNotice
} from '@/popup/pages/gas-station/gas-panel'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  SendFormActions,
  SendRouteInfoCard,
  type SendFormAdapter
} from '../transaction/SendInputCards'
import { SendTransferScreen } from '../transaction/SendTransferView'
import type { SendReview } from '../transaction/TransactionReviewView'
import {
  NearConfidentialFeeChoice,
  NearConfidentialProviderLabel
} from '@/popup/components/transaction/NearConfidentialFeeChoice'
import { confidentialFeeCoverageAmounts } from '@/popup/services/near-confidential-send'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { displayedEvmMaximumFeeWei } from '@/popup/services/network-fee-presentation'
import { useEvmSendTransfer, type EvmSendTransferState } from '@/popup/hooks/useEvmSendTransfer'
import { useTranslation, type Translator } from '@/i18n'
import { useNearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'

export type EvmSendAdapterProps = Parameters<typeof useEvmSendTransfer>[0] & {
  readonly shieldModeRequest?: number
}

export function EvmSendAdapter(props: EvmSendAdapterProps) {
  const state = useEvmSendTransfer(props)
  const handledShieldModeRequest = useRef(props.shieldModeRequest ?? 0)
  useEffect(() => {
    if (handledShieldModeRequest.current === props.shieldModeRequest) return
    handledShieldModeRequest.current = props.shieldModeRequest ?? 0
    if (!state.active || state.preparing || state.approving || state.updatingFee || state.review)
      return
    state.selectShield('shield')
  }, [props.shieldModeRequest, state])

  const { t } = useTranslation()
  const fields = getEvmSendFields(state, t)
  const keyNotice = useNearAccessKeyUnavailableNotice(
    state.sendPrivately && !state.privatePreviewLoading ? state.privatePreviewError : null
  )
  const globalNotice = fields.recipient.invalid
    ? null
    : keyNotice && !(state.error && state.error !== state.tokenFeeBalanceError)
      ? keyNotice
      : getEvmSendGlobalNotice(state, t)
  const gasStation = useGasStationCatalog({
    chainId: state.chain.chain.id,
    family: state.chain.chain.family,
    sourceDomain: 'public'
  })
  const review = getEvmSendReview(state, t)
  const reviewedFallbackFeeRaw =
    state.stationReview && !state.review
      ? state.stationReview.feeRaw
      : state.summary?.schema === 'evm.transaction.v1'
        ? state.summary.fields.maximumFeeWei
        : (state.stationReview?.feeRaw ?? null)
  const reviewFeeRaw = displayedEvmMaximumFeeWei(
    state.feeSelection,
    state.reviewedFeeDetails,
    reviewedFallbackFeeRaw
  )
  const reviewFeeAmount = reviewFeeRaw
    ? formatBaseUnitAmount(reviewFeeRaw, state.nativeDecimals)
    : state.stationReview && !state.review
      ? formatBaseUnitAmount(state.stationReview.feeRaw, state.nativeDecimals)
      : state.fee
  const reviewing = review !== null
  const stationFee = useGasStationFormFeeBalance({
    enabled: gasStation.supported && reviewing && reviewFeeRaw !== null,
    walletId: state.walletId,
    networkMode: state.networkMode,
    chainId: state.chain.chain.id,
    feeAmountRaw: reviewFeeRaw,
    standardFeeAmountRaw:
      state.reviewedFeeDetails?.tierMaximumFeeWei?.standard ?? reviewedFallbackFeeRaw,
    nativeDecimals: state.nativeDecimals,
    feeLoading: state.updatingFee,
    l1FeeWei: state.reviewedFeeDetails?.l1FeeWei ?? null,
    payer: state.gasPayer
  })
  const reviewFeeNotice =
    reviewing && reviewFeeRaw
      ? resolveFormGasPayerBalanceNotice(
          {
            gasStationSupported: gasStation.supported,
            nativeSymbol: state.nativeSymbol,
            nativeAvailableRaw: state.nativeAvailableRaw,
            feeRaw: reviewFeeRaw,
            l1FeeWei: state.reviewedFeeDetails?.l1FeeWei,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  useEffect(() => {
    if (!reviewing || state.updatingFee || state.approving || !reviewFeeRaw) return
    if (gasStation.supported && stationFee.freezeUsd === null && stationFee.available !== '0')
      return
    const next = resolveContinueGasPayer({
      supported: gasStation.supported,
      payer: state.gasPayer,
      nativeAvailableRaw: state.nativeAvailableRaw,
      feeRaw: reviewFeeRaw,
      l1FeeWei: state.reviewedFeeDetails?.l1FeeWei,
      stationAvailable: stationFee.available,
      stationFreezeUsd: stationFee.freezeUsd
    })
    if (next !== state.gasPayer) void state.handleReviewGasPayerChange(next)
  }, [
    gasStation.supported,
    reviewing,
    reviewFeeRaw,
    state.approving,
    state.gasPayer,
    state.handleReviewGasPayerChange,
    state.nativeAvailableRaw,
    state.reviewedFeeDetails?.l1FeeWei,
    state.updatingFee,
    stationFee.available,
    stationFee.freezeUsd
  ])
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
      chainId={state.chain.chain.id}
      family={state.chain.chain.family}
      sourceDomain="public"
      preview={createGasStationPreview({
        walletId: state.walletId,
        accountId: state.accountId,
        networkMode: state.networkMode,
        chainId: state.chain.chain.id,
        feeSelection: state.feeSelection,
        feePreview: {
          amountRaw: reviewFeeRaw,
          loading: state.updatingFee,
          details: reviewFeeDetails
        },
        nativeDecimals: state.nativeDecimals,
        nativeSymbol: state.nativeSymbol,
        payer: state.gasPayer,
        onPayerChange: next => void state.handleReviewGasPayerChange(next),
        onSelectSpeed: tier => void state.handleReviewFeeSelectionChange({ kind: 'tier', tier }),
        onFeeSelectionChange: state.handleReviewFeeSelectionChange
      })}
      usd={stationFee.displayUsd}
      amount={reviewFeeAmount}
      symbol={state.nativeSymbol}
      feeSelection={state.feeSelection}
      details={reviewFeeDetails}
      loading={state.updatingFee}
      onTierChange={tier => void state.handleReviewFeeSelectionChange({ kind: 'tier', tier })}
      onSelectionChange={state.handleReviewFeeSelectionChange}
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
        approving: state.approving || state.fundingPhase !== null,
        cancelDisabled: state.approving && state.fundingPhase === null,
        review: reviewWithUsdFee
          ? {
              ...reviewWithUsdFee,
              confirmDisabled:
                Boolean(reviewWithUsdFee.confirmDisabled) || Boolean(reviewFeeNotice),
              error: reviewFeeNotice ? (
                <TransactionNotice message={reviewFeeNotice} tone="warning" className="mt-3" />
              ) : (
                reviewWithUsdFee.error
              )
            }
          : reviewWithUsdFee,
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
  const insufficientBalance =
    state.coverDebitExceedsBalance ||
    (state.domainAvailableRaw !== null &&
      state.amountRaw !== null &&
      !(sendPrivately && state.feeCoverage === 'cover') &&
      BigInt(state.amountRaw) > BigInt(state.availableRaw))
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
        BigInt(state.availableRaw) <= 0n ||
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
      state.sourceMode === 'main' &&
      state.networkMode === 'mainnet' &&
      state.support.support !== 'unsupported'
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
    error,
    stationReview,
    fundingPhase,
    fundingStatus,
    nativeDecimals,
    sourceAddress
  } = state
  if (stationReview && !review) {
    const submission = gasStationSubmissionCopy(fundingPhase, fundingStatus, t)
    return {
      asset: {
        assetId: asset.asset.id,
        symbol: asset.metadata.symbol,
        icon: asset.metadata.iconUrl
      },
      amount: state.amount,
      fiatValue: reviewFiat,
      network: formatPortfolioNetworkName(chain),
      rows: [
        {
          label: t('send.sendFrom'),
          showDuringSubmission: true,
          content: (
            <TransactionReviewParty
              accountName={accountDisplayName}
              domain="public"
              address={stationReview.sourceAddress}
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
              address={state.recipient}
              chain={chain.chain}
            />
          )
        },
        {
          label: t('send.networkFee'),
          showDuringSubmission: true,
          content: (
            <AmountDisplay
              value={formatBaseUnitAmount(stationReview.feeRaw, nativeDecimals)}
              symbol={nativeSymbol}
              profile="fee"
            />
          )
        },
        {
          label: t('send.estimatedTime'),
          content: <span title={t('send.estimateFirstConfirmation')}>{confirmationTime}</span>
        }
      ],
      confirmLabel: t('send.confirm'),
      confirmDisabled: stationReview.intentKey !== intentKey || !sourceAddress,
      submissionTitle: submission?.submissionTitle,
      submissionDescription: submission?.submissionDescription,
      error: error ? <TransactionNotice message={error} className="mt-3" /> : undefined
    }
  }
  if (!review || summary?.schema !== 'evm.transaction.v1') return null
  return {
    asset: {
      assetId: asset.asset.id,
      symbol: asset.metadata.symbol,
      icon: asset.metadata.iconUrl
    },
    amount: review.amount,
    fiatValue: reviewFiat,
    network: formatPortfolioNetworkName(chain),
    notice:
      review.privacyWarning || (summary.review.level === 'caution' && !bundledAsset) ? (
        <TransactionNotice
          className="mb-3"
          tone="warning"
          message={
            <>
              {review.privacyWarning}
              {summary.review.level === 'caution' && !bundledAsset && (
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
      {
        label: t('send.sendFrom'),
        showDuringSubmission: true,
        content: (
          <TransactionReviewParty
            accountName={accountDisplayName}
            domain={review.sourceMode === 'private' ? 'private' : 'public'}
            address={summary.fields.from}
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
            address={review.recipient}
            chain={chain.chain}
          />
        )
      },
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
    confirmDisabled: review.intentKey !== intentKey,
    error: error ? <TransactionNotice message={error} className="mt-3" /> : undefined
  }
}

function getEvmSendGlobalNotice(
  state: EvmSendTransferState,
  t: Translator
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
        <NearConfidentialFeeChoice
          showProvider={false}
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
            <NearConfidentialProviderLabel>
              {privatePreviewLoading && (
                <Icon
                  icon="lucide:loader-circle"
                  width={14}
                  height={14}
                  className="animate-spin text-muted"
                />
              )}
            </NearConfidentialProviderLabel>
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
