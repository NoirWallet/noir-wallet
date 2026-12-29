import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { createGasStationPreview, GasStationNetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { formTierLoader, reviewFeeControls } from '@/services/swap/swap-fee-workflow'
import { useSettingsStore } from '@/store/settings-store'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { usePublicPrivacySend } from '@/popup/pages/send/hooks/use-public-privacy-send'

export function PrivacySendFeeControl({
  send,
  review
}: {
  readonly send: ReturnType<typeof usePublicPrivacySend>
  readonly review: boolean
}) {
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const { preparedTransfer } = send.flow.state
  if (send.flow.swap.isZecSource) {
    return send.flow.feeEstimate.fastAvailable ? (
      <NetworkFeeTierPicker
        chainFamily="zcash"
        tier={send.feeTier === 'low' ? 'standard' : send.feeTier}
        onTierChange={setFeeTier}
        feeByTier={send.flow.feeEstimate.feeByTier}
        loadingByTier={send.flow.feeEstimate.loadingByTier}
        loading={send.flow.feeEstimate.loading || send.formFee.loading}
        hideLabel
      />
    ) : send.sourceNetworkFee ? (
      <span>
        {send.sourceNetworkFee.amount} {send.sourceNetworkFee.symbol}
      </span>
    ) : null
  }
  const source = send.flow.walletOwnedSource
  const { gas: evm, funding, controls } = send.fees
  const preview = send.formFee.preview
  const feeSelection = send.formFeeEdit?.selection ??
    send.flow.reviewedFeeSelection ??
    evm?.feeSelection ?? { kind: 'tier' as const, tier: send.feeTier }
  const applyTier = (tier: NetworkFeeTier) => {
    if (review) {
      if (tier !== 'low') setFeeTier(tier)
      void send.flow.review({ feeTier: tier })
      return
    }
    send.selectFormFee({ kind: 'tier', tier })
  }
  const applySelection = (selection: typeof feeSelection) => {
    if (review) {
      void send.flow.review({ feeEdit: { approval: false, selection } })
      return
    }
    send.selectFormFee(selection)
  }
  if (send.flow.gasStationSupported && source && controls.gasStation) {
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: send.currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw: preview && 'amountRaw' in preview ? preview.amountRaw : null,
            fundingAmountRaw: preview?.kind === 'batch' ? funding : undefined,
            loading: review ? false : send.formFee.loading,
            details: evm?.feeEstimate ?? null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: applyTier,
          onFeeSelectionChange: applySelection
        })}
        amount={send.sourceNetworkFee?.amount}
        symbol={send.sourceNetworkFee?.symbol ?? source.networkFeeAsset.metadata.symbol}
        usd={send.stationFee.displayUsd}
        feeSelection={feeSelection}
        details={evm?.feeEstimate ?? null}
        loading={review ? false : send.formFee.loading}
        onTierChange={applyTier}
        onSelectionChange={applySelection}
        loadTierPreviews={
          evm
            ? ((review
                ? reviewFeeControls(preparedTransfer, send.flow.reviewedFeeTier ?? send.feeTier)
                    .loadTierPreviews
                : undefined) ??
              formTierLoader(
                evm,
                source,
                feeSelection.kind === 'tier' ? feeSelection.tier : undefined
              ))
            : undefined
        }
      />
    )
  }
  if (evm && source && controls.picker) {
    return (
      <NetworkFeeTierPicker
        chainFamily={controls.picker}
        tier={send.feeTier}
        selection={feeSelection.kind === 'tier' ? undefined : feeSelection}
        feeModel={evm.feeEstimate.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
        amount={evm.amount}
        symbol={evm.symbol}
        customDefaults={{
          gasLimit: evm.feeEstimate.gasLimit,
          maxFeePerGasWei: evm.feeEstimate.maxFeePerGasWei,
          maxPriorityFeePerGasWei: evm.feeEstimate.maxPriorityFeePerGasWei,
          gasPriceWei: evm.feeEstimate.gasPriceWei ?? null
        }}
        disabled={send.formFee.loading}
        onTierChange={applyTier}
        onSelectionChange={applySelection}
        loadTierPreviews={formTierLoader(evm, source, send.feeTier)}
      />
    )
  }
  if (!send.sourceNetworkFee) return null
  return (
    <span>
      {send.sourceNetworkFee.amount} {send.sourceNetworkFee.symbol}
    </span>
  )
}
