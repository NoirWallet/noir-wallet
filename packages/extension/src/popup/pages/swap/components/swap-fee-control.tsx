import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { NetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'

/** Source network fee on review, derived from the prepared transfer or signing review. */
export function SwapFeeControl({ actions }: { readonly actions: SwapInteractions }) {
  const sourceNetworkFee = useSwapWorkflowState(state => state.sourceNetworkFee)
  const feePicker = useSwapWorkflowState(state => state.feePicker)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection)
  const busy = useSwapWorkflowState(state => state.sending || state.preparing || state.quoting)
  const customGas = feePicker !== null && liveFeePolicy[feePicker].customGas
  const { feeRef, transaction, fee, setFeeState, loadTierPreviews, feeState, details } = actions.gas
  if (transaction && fee) {
    const selection = gasFeeSelection ?? { kind: 'tier' as const, tier: networkFeeTier }
    const loading = busy || Boolean(feeState?.submission)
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
      <NetworkFeeTierPicker
        chainFamily={feePicker}
        tier={selection?.kind === 'tier' ? selection.tier : networkFeeTier}
        selection={selection && selection.kind !== 'tier' ? selection : undefined}
        feeModel={details?.transactionType ?? 'eip1559'}
        amount={sourceNetworkFee.amount}
        symbol={sourceNetworkFee.symbol}
        customDefaults={customGas ? details : undefined}
        disabled={busy}
        onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
        onSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
        loadTierPreviews={customGas ? loadTierPreviews : undefined}
      />
    )
  }

  return (
    <span>
      {sourceNetworkFee.amount} {sourceNetworkFee.symbol}
    </span>
  )
}
