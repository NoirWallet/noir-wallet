import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  createGasStationPreview,
  GasStationNetworkFee,
  useGasStationFormFeeBalance
} from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/popup/services/swap-form-network-fee'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'

export function SwapFeeControlHost() {
  const isZecSource = useSwapPageStore(state => state.isZecSource)
  const networkFee = useSwapPageStore(state => state.networkFee)
  const feeByTier = useSwapPageStore(state => state.feeByTier)
  const feeLoadingByTier = useSwapPageStore(state => state.feeLoadingByTier)
  const feeFastAvailable = useSwapPageStore(state => state.feeFastAvailable)
  const feeUnavailable = useSwapPageStore(state => state.feeUnavailable)
  const sourceNetworkFee = useSwapPageStore(state => state.sourceNetworkFee)
  const feeFamily = useSwapPageStore(state => state.feeFamily)
  const gasStationSupported = useSwapPageStore(state => state.gasStationSupported)
  const gasChainId = useSwapPageStore(state => state.gasChainId)
  const gasFamily = useSwapPageStore(state => state.gasFamily)
  const gasFeeAmountRaw = useSwapPageStore(state => state.gasFeeAmountRaw)
  const gasDisplayTierFeeWei = useSwapPageStore(state => state.gasDisplayTierFeeWei)
  const gasFeeLoading = useSwapPageStore(state => state.gasFeeLoading)
  const gasNativeDecimals = useSwapPageStore(state => state.gasNativeDecimals)
  const gasNativeSymbol = useSwapPageStore(state => state.gasNativeSymbol)
  const gasFeeSelection = useSwapPageStore(state => state.gasFeeSelection)
  const gasFeeDetails = useSwapPageStore(state => state.gasFeeDetails)
  const gasPayer = useSwapPageStore(state => state.gasPayer)
  const networkFeeTier = useSwapPageStore(state => state.networkFeeTier)
  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const networkMode = useWalletStore(state => state.currentNetwork)
  const stationFee = useGasStationFormFeeBalance({
    enabled: gasStationSupported && Boolean(gasFeeAmountRaw),
    walletId,
    networkMode,
    chainId: gasChainId,
    feeAmountRaw: gasFeeAmountRaw,
    standardFeeAmountRaw: gasDisplayTierFeeWei?.standard ?? null,
    feeLoading: gasFeeLoading,
    nativeDecimals: gasNativeDecimals,
    l1FeeWei:
      gasFeeDetails && 'l1FeeWei' in gasFeeDetails ? (gasFeeDetails.l1FeeWei ?? null) : null,
    payer: gasPayer
  })

  if (isZecSource && feeFastAvailable && feeByTier) {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <NetworkFeeTierPicker
          chainFamily="zcash"
          tier={feeTier}
          onTierChange={tier => {
            setFeeTier(tier)
            getSwapPageActions().invalidateQuote()
          }}
          feeByTier={feeByTier}
          loadingByTier={feeLoadingByTier ?? undefined}
          loading={feeUnavailable}
          hideLabel
        />
      </div>
    )
  }

  if (gasStationSupported && gasFamily && (gasFeeAmountRaw || gasFeeLoading)) {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <GasStationNetworkFee
          preview={createGasStationPreview({
            walletId,
            accountId,
            networkMode,
            chainId: gasChainId,
            feeSelection: gasFeeSelection ?? { kind: 'tier', tier: 'standard' },
            feePreview: {
              amountRaw: gasFeeAmountRaw,
              loading: gasFeeLoading,
              details: gasFeeDetails,
              tierMaximumFeeWei: gasDisplayTierFeeWei
            },
            nativeDecimals: gasNativeDecimals,
            nativeSymbol: gasNativeSymbol,
            payer: gasPayer,
            onPayerChange: payer => getSwapPageActions().setGasPayer(payer),
            onSelectSpeed:
              gasFamily === 'evm'
                ? tier => getSwapPageActions().applyGasFeeSelection({ kind: 'tier', tier })
                : () => undefined,
            onFeeSelectionChange:
              gasFamily === 'evm'
                ? selection => getSwapPageActions().applyGasFeeSelection(selection)
                : () => undefined
          })}
          amount={sourceNetworkFee?.amount}
          symbol={sourceNetworkFee?.symbol ?? gasNativeSymbol}
          usd={stationFee.displayUsd}
          feeSelection={gasFeeSelection ?? { kind: 'tier', tier: 'standard' }}
          details={gasFeeDetails}
          loading={gasFeeLoading}
        />
      </div>
    )
  }

  if (feeFamily === 'evm' && sourceNetworkFee) {
    const selection = gasFeeSelection ?? { kind: 'tier' as const, tier: networkFeeTier }
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <NetworkFeeTierPicker
          chainFamily="evm"
          tier={selection.kind === 'tier' ? selection.tier : networkFeeTier}
          selection={selection.kind === 'tier' ? undefined : selection}
          feeModel={
            gasFeeDetails && 'transactionType' in gasFeeDetails
              ? (gasFeeDetails.transactionType ?? 'eip1559')
              : 'eip1559'
          }
          amount={sourceNetworkFee.amount}
          symbol={sourceNetworkFee.symbol}
          customDefaults={gasFeeDetails}
          disabled={gasFeeLoading}
          onTierChange={tier => getSwapPageActions().applyGasFeeSelection({ kind: 'tier', tier })}
          onSelectionChange={selection => getSwapPageActions().applyGasFeeSelection(selection)}
          loadTierPreviews={
            gasFeeDetails && 'chainId' in gasFeeDetails
              ? () =>
                  Promise.resolve(
                    swapFormEvmTierPreviews(
                      {
                        amount: sourceNetworkFee.amount,
                        symbol: sourceNetworkFee.symbol,
                        amountRaw: gasFeeAmountRaw ?? '0',
                        feeSelection: selection,
                        feeEstimate: gasFeeDetails,
                        afterApproval: null
                      },
                      gasNativeDecimals,
                      gasNativeSymbol,
                      selection.kind === 'tier' ? selection.tier : networkFeeTier
                    )
                  )
              : undefined
          }
        />
      </div>
    )
  }

  if (feeFamily === 'bitcoin' && sourceNetworkFee) {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <NetworkFeeTierPicker
          chainFamily="bitcoin"
          tier={networkFeeTier}
          amount={sourceNetworkFee.amount}
          symbol={sourceNetworkFee.symbol}
          disabled={gasFeeLoading}
          onTierChange={tier => getSwapPageActions().applyGasFeeSelection({ kind: 'tier', tier })}
        />
      </div>
    )
  }

  if (!networkFee && !sourceNetworkFee) return null
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-xs">
      <span className="text-muted">Network fee</span>
      <span>
        {sourceNetworkFee ? `${sourceNetworkFee.amount} ${sourceNetworkFee.symbol}` : networkFee}
      </span>
    </div>
  )
}
