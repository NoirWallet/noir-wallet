import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { NetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'

/**
 * Source network fee for the review step. Fees are never estimated or shown on the input form;
 * the amount and details come from the transfer or signing review the user is confirming.
 */
export function SwapFeeControl({ actions }: { readonly actions: SwapInteractions }) {
  const sourceNetworkFee = useSwapWorkflowState(state => state.sourceNetworkFee)
  const feePicker = useSwapWorkflowState(state => state.feePicker)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection)
  const preparing = useSwapWorkflowState(state => state.preparing)
  const customGas = feePicker !== null && liveFeePolicy[feePicker].customGas
  const tierPreviews = customGas ? (actions.gas.loadTierPreviews ?? undefined) : undefined
  const { feeRef, transaction, fee, setFeeState, details } = actions.gas
  if (transaction && fee) {
    return (
      <NetworkFee
        ref={feeRef}
        transaction={transaction}
        fee={fee}
        onStateChange={setFeeState}
        feeSelection={gasFeeSelection ?? { kind: 'tier', tier: networkFeeTier }}
        onFeeSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
        loadTierPreviews={tierPreviews}
        loading={preparing}
      />
    )
  }

  if (feePicker && sourceNetworkFee) {
    const selection = customGas ? gasFeeSelection : null
    return (
      <NetworkFeeTierPicker
        chainFamily={feePicker}
        tier={selection?.kind === 'tier' ? selection.tier : networkFeeTier}
        selection={selection && selection.kind !== 'tier' ? selection : undefined}
        feeModel={details?.transactionType ?? 'eip1559'}
        amount={sourceNetworkFee.amount}
        symbol={sourceNetworkFee.symbol}
        customDefaults={customGas ? details : undefined}
        disabled={preparing}
        onTierChange={tier => actions.applyGasFeeSelection({ kind: 'tier', tier })}
        onSelectionChange={customGas ? actions.applyGasFeeSelection : undefined}
        loadTierPreviews={tierPreviews}
      />
    )
  }

  if (!sourceNetworkFee) return null
  return (
    <span>
      {sourceNetworkFee.amount} {sourceNetworkFee.symbol}
    </span>
  )
}
