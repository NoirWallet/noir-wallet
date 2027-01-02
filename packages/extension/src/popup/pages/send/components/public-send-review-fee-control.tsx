import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { useSettingsStore } from '@/store/settings-store'
import { createGasStationPreview, GasStationNetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { reviewFeeControls, swapFeeControls } from '@/services/swap/swap-fee-workflow'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { useCrossChainSend } from '../hooks/use-cross-chain-send'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { usePublicPrivacySend } from '@/popup/pages/send/hooks/use-public-privacy-send'

export function PublicSendReviewFeeControl({
  send
}: {
  readonly send: ReturnType<typeof useCrossChainSend | typeof usePublicPrivacySend>
}) {
  const { currentNetwork, state, feeEstimate } = send.flow
  const setZcashTier = useSettingsStore(settings => settings.setFeeTier)
  const prepared = state.preparedTransfer
  const sourceNetworkFee = send.sourceNetworkFee
  const source = send.flow.walletOwnedSource
  if (!sourceNetworkFee) return null
  const tier = send.flow.reviewedFeeTier ?? send.feeTier
  if (send.flow.swap.isZecSource && feeEstimate.fastAvailable) {
    return (
      <NetworkFeeTierPicker
        chainFamily="zcash"
        tier={send.feeTier === 'low' ? 'standard' : send.feeTier}
        onTierChange={next => {
          send.setFeeTier(next)
          setZcashTier(next)
        }}
        feeByTier={feeEstimate.feeByTier}
        loadingByTier={feeEstimate.loadingByTier}
        loading={feeEstimate.loading}
        hideLabel
      />
    )
  }
  const { picker, details, amountRaw, loadTierPreviews } = reviewFeeControls(prepared, tier)
  const feeSelection = send.flow.reviewedFeeSelection ?? { kind: 'tier' as const, tier }
  const applyTier = (next: NetworkFeeTier) => {
    send.setFeeTier(next)
    void send.flow.review({ feeTier: next })
  }
  const applySelection = (selection: EvmFeeSelection) => {
    if (selection.kind === 'tier') return applyTier(selection.tier)
    void send.flow.review({ feeEdit: { approval: state.pendingApproval !== null, selection } })
  }
  const feeProps = {
    amount: sourceNetworkFee.amount,
    symbol: sourceNetworkFee.symbol,
    onTierChange: applyTier,
    onSelectionChange: details ? applySelection : undefined,
    loadTierPreviews
  }
  if (send.flow.gasStationSupported && source && swapFeeControls(source.family).gasStation) {
    const batch = state.signingReview?.kind === 'batch' ? state.signingReview.review : null
    return (
      <GasStationNetworkFee
        {...feeProps}
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw: batch?.networkFeeYocto ?? amountRaw ?? null,
            fundingAmountRaw: batch ? send.feeAmountRaw : undefined,
            loading: state.preparing,
            details: details ?? null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: applyTier,
          onFeeSelectionChange: applySelection
        })}
        usd={send.stationFee.displayUsd}
        feeSelection={feeSelection}
        details={details ?? null}
        loading={state.preparing}
      />
    )
  }
  if (!picker)
    return (
      <span>
        {sourceNetworkFee.amount} {sourceNetworkFee.symbol}
      </span>
    )
  return (
    <NetworkFeeTierPicker
      {...feeProps}
      chainFamily={picker}
      tier={tier}
      selection={details ? send.flow.reviewedFeeSelection : undefined}
      feeModel={details?.transactionType ?? 'eip1559'}
      customDefaults={details}
      disabled={state.sending || state.preparing}
    />
  )
}
