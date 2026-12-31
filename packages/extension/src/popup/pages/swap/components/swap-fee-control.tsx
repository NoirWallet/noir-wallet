import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { NetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/services/swap/swap-network-fee'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'

export function SwapFeeControl({ actions }: { readonly actions: SwapInteractions }) {
  const busy = useSwapWorkflowState(state => state.sending || state.preparing || state.quoting)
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
  const { feeRef, transaction, fee, setFeeState, loadTierPreviews, feeState } = actions.gas
  if (transaction && fee) {
    const selection = gasFeeSelection ?? { kind: 'tier' as const, tier: networkFeeTier }
    const loading =
      busy || Boolean(feeState?.submission) || (transaction.family !== 'evm' && gasFeeLoading)
    return (
      <NetworkFee
        ref={feeRef}
        transaction={transaction}
        fee={fee}
        onStateChange={setFeeState}
        feeSelection={selection}
        onFeeSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
        loading={loading}
        loadTierPreviews={loadTierPreviews}
        fallback={
          transaction.family === 'evm' && loadTierPreviews ? (
            <NetworkFeeTierPicker
              chainFamily="evm"
              tier={selection.kind === 'tier' ? selection.tier : networkFeeTier}
              selection={selection}
              feeModel={fee.details?.transactionType ?? 'eip1559'}
              customDefaults={fee.details}
              amount={formatBaseUnitAmount(fee.raw, fee.decimals)}
              symbol={fee.symbol}
              disabled={loading}
              onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
              onSelectionChange={fee.details ? actions.applyGasFeeSelection : undefined}
              loadTierPreviews={loadTierPreviews}
            />
          ) : undefined
        }
      />
    )
  }

  if (!sourceNetworkFee) return null
  if (feePicker) {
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

  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-xs">
      <span className="text-muted">Network fee</span>
      <span>
        {sourceNetworkFee.amount} {sourceNetworkFee.symbol}
      </span>
    </div>
  )
}
