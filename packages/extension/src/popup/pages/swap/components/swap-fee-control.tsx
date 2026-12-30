import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { NetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/services/swap/swap-network-fee'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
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
  const feePicker = useSwapWorkflowState(state => state.feePicker)
  const customGas = feePicker !== null && liveFeePolicy[feePicker].customGas
  const gasFeeAmountRaw = useSwapWorkflowState(state => state.gasFeeAmountRaw)
  const gasFeeLoading = useSwapWorkflowState(state => state.gasFeeLoading)
  const gasNativeDecimals = useSwapWorkflowState(state => state.gasNativeDecimals)
  const gasNativeSymbol = useSwapWorkflowState(state => state.gasNativeSymbol)
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection)
  const gasFeeDetails = useSwapWorkflowState(state => state.gasFeeDetails)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const { feeRef, transaction, fee, setFeeState } = actions.gas
  if (transaction && fee) {
    return (
      <NetworkFee
        ref={feeRef}
        transaction={transaction}
        fee={fee}
        onStateChange={setFeeState}
        feeSelection={gasFeeSelection ?? { kind: 'tier', tier: networkFeeTier }}
        onFeeSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
        loading={gasFeeLoading}
      />
    )
  }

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

  if (feePicker && sourceNetworkFee) {
    const selection = (customGas ? gasFeeSelection : null) ?? {
      kind: 'tier' as const,
      tier: networkFeeTier
    }
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <NetworkFeeTierPicker
          chainFamily={feePicker}
          tier={selection.kind === 'tier' ? selection.tier : networkFeeTier}
          selection={selection.kind === 'tier' ? undefined : selection}
          feeModel={
            gasFeeDetails && 'transactionType' in gasFeeDetails
              ? (gasFeeDetails.transactionType ?? 'eip1559')
              : 'eip1559'
          }
          amount={sourceNetworkFee.amount}
          symbol={sourceNetworkFee.symbol}
          customDefaults={customGas ? gasFeeDetails : undefined}
          disabled={gasFeeLoading}
          onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
          onSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
          loadTierPreviews={
            customGas && gasFeeDetails && 'chainId' in gasFeeDetails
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
