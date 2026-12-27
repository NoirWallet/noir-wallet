import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  createGasStationPreview,
  GasStationNetworkFee,
  useGasStationFormFeeBalance
} from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/services/swap/swap-network-fee'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'

export function SwapFeeControl({ actions }: { readonly actions: SwapInteractions }) {
  const isZecSource = useSwapWorkflowState(state => state.isZecSource)
  const networkFee = useSwapWorkflowState(state => state.networkFee)
  const feeByTier = useSwapWorkflowState(state => state.feeByTier)
  const feeLoadingByTier = useSwapWorkflowState(state => state.feeLoadingByTier)
  const feeFastAvailable = useSwapWorkflowState(state => state.feeFastAvailable)
  const feeUnavailable = useSwapWorkflowState(state => state.feeUnavailable)
  const sourceNetworkFee = useSwapWorkflowState(state => state.sourceNetworkFee)
  const feeFamily = useSwapWorkflowState(state => state.feeFamily)
  const gasStationSupported = useSwapWorkflowState(state => state.gasStationSupported)
  const gasChainId = useSwapWorkflowState(state => state.gasChainId)
  const gasFamily = useSwapWorkflowState(state => state.gasFamily)
  const gasFeeAmountRaw = useSwapWorkflowState(state => state.gasFeeAmountRaw)
  const gasDisplayTierFeeWei = useSwapWorkflowState(state => state.gasDisplayTierFeeWei)
  const gasFeeLoading = useSwapWorkflowState(state => state.gasFeeLoading)
  const gasNativeDecimals = useSwapWorkflowState(state => state.gasNativeDecimals)
  const gasNativeSymbol = useSwapWorkflowState(state => state.gasNativeSymbol)
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection)
  const gasFeeDetails = useSwapWorkflowState(state => state.gasFeeDetails)
  const gasPayer = useSwapWorkflowState(state => state.gasPayer)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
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
            actions.invalidateQuote()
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
            onPayerChange: payer => actions.setGasPayer(payer),
            onSelectSpeed:
              gasFamily === 'evm'
                ? tier => actions.applyGasFeeSelection({ kind: 'tier', tier })
                : () => undefined,
            onFeeSelectionChange:
              gasFamily === 'evm' ? actions.applyGasFeeSelection : () => undefined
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
          onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
          onSelectionChange={actions.applyGasFeeSelection}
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
          onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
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
