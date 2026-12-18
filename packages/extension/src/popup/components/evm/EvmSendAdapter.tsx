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
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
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
import { formatEvmWeiAsGwei } from '@/infrastructure/chains/evm'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useEvmSendTransfer, type EvmSendTransferState } from '@/popup/hooks/useEvmSendTransfer'
import { useTranslation, type Translator } from '@/i18n'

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
  const actions = getEvmSendActions(state, t('send.sendPrivately'))
  const globalNotice = fields.recipient.invalid ? null : getEvmSendGlobalNotice(state, t)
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
            networkFeeNotice={
              !fields.recipient.invalid && state.tokenFeeBalanceError
                ? { message: state.tokenFeeBalanceError }
                : null
            }
          />
        )
      }}
      review={{
        active: state.active,
        approving: state.approving,
        review: getEvmSendReview(state, t),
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
      value: state.amount,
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
  const { route, sendPrivately, feePreview, maximum } = state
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
      (sendPrivately && (!state.privatePreviewReady || state.coverDebitExceedsBalance)) ||
      state.tokenFeeBalanceError !== null ||
      (route === 'onchain' && feePreview.loading),
    loading:
      state.preparing ||
      (state.maxSelected && maximum.loading) ||
      (route === 'onchain' && feePreview.loading) ||
      (state.privatePreviewKey !== null && state.privatePreviewLoading),
    onContinue: state.handleContinue
  }
}

function getEvmSendReview(state: EvmSendTransferState, t: Translator): SendReview | null {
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
    error
  } = state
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
        content: (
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
          networkFee={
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
          }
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
