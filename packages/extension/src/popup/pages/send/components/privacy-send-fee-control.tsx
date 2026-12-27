import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { createGasStationPreview, GasStationNetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/services/swap/swap-network-fee'
import { loadQuoteDepositEvmFeePreviews } from '@/services/swap/quote-deposit-transfer-client'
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
  const evm = send.formFee.evm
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
  if (
    send.flow.gasStationSupported &&
    source &&
    (source.family === 'evm' || source.family === 'near')
  ) {
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: send.currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw:
              source.family === 'near'
                ? (send.formFee.near?.amountRaw ?? null)
                : (evm?.amountRaw ?? null),
            fundingAmountRaw:
              source.family === 'near' ? send.previewFormNearFundingAmount : undefined,
            loading: review ? false : send.formFee.loading,
            details: source.family === 'evm' ? (evm?.feeEstimate ?? null) : null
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
        details={source.family === 'evm' ? (evm?.feeEstimate ?? null) : null}
        loading={review ? false : send.formFee.loading}
        onTierChange={applyTier}
        onSelectionChange={applySelection}
        loadTierPreviews={
          source.family === 'evm' && evm
            ? () =>
                review && preparedTransfer?.family === 'evm'
                  ? loadQuoteDepositEvmFeePreviews(
                      preparedTransfer,
                      'main',
                      send.flow.reviewedFeeTier ?? send.feeTier
                    )
                  : Promise.resolve(
                      swapFormEvmTierPreviews(
                        evm,
                        source.networkFeeAsset.metadata.decimals,
                        source.networkFeeAsset.metadata.symbol,
                        feeSelection.kind === 'tier' ? feeSelection.tier : undefined
                      )
                    )
            : undefined
        }
      />
    )
  }
  if (evm && source?.family === 'evm') {
    return (
      <NetworkFeeTierPicker
        chainFamily="evm"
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
        loadTierPreviews={() =>
          Promise.resolve(
            swapFormEvmTierPreviews(
              evm,
              source.networkFeeAsset.metadata.decimals,
              source.networkFeeAsset.metadata.symbol,
              send.feeTier
            )
          )
        }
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
