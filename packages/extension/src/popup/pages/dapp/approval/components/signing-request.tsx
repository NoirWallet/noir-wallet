import type { Translator } from '@/i18n'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { evmApprovalIconChain } from '@/config/icons'
import { readDisplayedErc20MetadataList } from '@/core/chains/evm/displayed-erc20-metadata'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  SigningSummaryReview,
  type SigningSummaryReviewProps
} from '@/popup/components/signing/SigningSummaryReview'
import { bundledTrustedErc20Metadata } from '@/services/hardware/signing-review/evm-review-metadata'
import type { DAppSite } from '@/services/dapp/dapp-site'
import type { ApprovalActionFlags } from '../utils/actions'
import { readSafeNativeCurrency } from '../utils/fees'
import type { parseApprovalReview } from '../utils/review'
import type { useDecision } from '../hooks/use-decision'
import type { useFees } from '../hooks/use-fees'
import type { usePrivacy } from '../hooks/use-privacy'
import type { ApprovalRequestState } from '../hooks/use-request'
import type { useScope } from '../hooks/use-scope'
import { ConfidentialTransferReview } from './confidential-transfer'
import { PrivacyControl } from './privacy-control'
import { PrivateTransferReview } from './private-transfer'
import { SigningReviewHost } from './signing-review-host'

export function renderSigningRequest({
  t,
  requestState: { requestId, data, isLoading },
  site,
  scope,
  flags,
  review,
  fees,
  privacy,
  decision,
  onReject,
  onConfirm
}: {
  readonly t: Translator
  readonly requestState: ApprovalRequestState
  readonly site: DAppSite
  readonly scope: ReturnType<typeof useScope>
  readonly flags: ApprovalActionFlags
  readonly review: ReturnType<typeof parseApprovalReview>
  readonly fees: ReturnType<typeof useFees>
  readonly privacy: ReturnType<typeof usePrivacy>
  readonly decision: ReturnType<typeof useDecision>
  readonly onReject: () => void
  readonly onConfirm: () => void
}) {
  const actions = { onReject, onConfirm }
  const summaryProps = {
    networkName: typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork'),
    accountName: scope.accountDisplayName,
    source: { kind: 'dapp', site },
    isSubmitting: isLoading,
    ...actions
  } satisfies Partial<SigningSummaryReviewProps>
  const evmProps = {
    chainName: 'EVM',
    accountMode: review.evmExecutionMode
  }
  const feeDisabled = isLoading || decision.inlineSigningActive
  const evmTokenMetadata = bundledTrustedErc20Metadata(
    scope.currentNetwork,
    review.evmMessageSummary?.chainId ?? review.evmTransactionSummary?.chainId
  )
  const evmDisplayTokenMetadata = readDisplayedErc20MetadataList(data.displayTokenMetadata)

  const renderSigningReview = (reviewNode: Parameters<typeof SigningReviewHost>[0]['review']) => (
    <SigningReviewHost
      review={reviewNode}
      scope={scope}
      requestId={requestId}
      decision={decision}
    />
  )

  if (flags.isEvmMessage && review.evmMessageSummary) {
    return renderSigningReview(
      <SigningSummaryReview
        {...summaryProps}
        {...evmProps}
        summary={review.evmMessageSummary}
        iconChain={evmApprovalIconChain(
          review.evmMessageSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        accountAddress={review.evmMessageSummary.fields.signer}
        evmPresentation={{
          tokenMetadata: evmTokenMetadata,
          displayTokenMetadata: evmDisplayTokenMetadata
        }}
        typedDataJson={typeof data.typedDataJson === 'string' ? data.typedDataJson : undefined}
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
        {...actions}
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
        {...summaryProps}
        {...evmProps}
        summary={review.evmTransactionSummary}
        iconChain={evmApprovalIconChain(
          review.evmTransactionSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        accountAddress={review.evmTransactionSummary.fields.from}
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
              disabled={feeDisabled}
            />
          ) : undefined
        }
      />
    )
  }

  if (flags.isEvmPrivateTransfer) {
    return (
      <ConfidentialTransferReview
        site={site}
        transfer={review.evmPrivateTransfer}
        isLoading={isLoading}
        {...actions}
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
        {...summaryProps}
        summary={review.bitcoinSigningSummary}
        chainName="Bitcoin"
        accountAddress={address}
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
              disabled={feeDisabled}
            />
          ) : undefined
        }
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
        {...summaryProps}
        summary={review.nativeSigningSummary}
        chainName={solana ? 'Solana' : 'NEAR'}
        accountAddress={address}
      />
    )
  }

  return null
}
