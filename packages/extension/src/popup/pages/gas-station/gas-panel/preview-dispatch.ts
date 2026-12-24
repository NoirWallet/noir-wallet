import { createGasStationQuote } from './operation'
import { createEvmGasStationPreview } from './evm'
import type { GasStationPanelPreviewModel } from './preview'

export function createGasStationPreview(
  input: Parameters<typeof createEvmGasStationPreview>[0]
): GasStationPanelPreviewModel {
  if (input.chainId.startsWith('eip155:')) return createEvmGasStationPreview(input)
  return {
    operation: createGasStationQuote({
      chainId: input.chainId,
      amount: input.feePreview.amountRaw,
      feeLoading: input.feePreview.loading,
      chains: input.chains
    }),
    balanceScope: null,
    payer: 'token',
    onPayerChange: input.onPayerChange,
    fee: {
      selectedSpeed: 'custom',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined,
      canEditCustom: input.feePreview.details != null || input.feeSelection.kind !== 'tier',
      tierAmounts: {},
      gasLimit: null,
      selectedFeePerGasWei: null,
      nativeDecimals: input.nativeDecimals,
      customFee: true
    }
  }
}
