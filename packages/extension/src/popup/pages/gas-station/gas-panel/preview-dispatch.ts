import { createGasStationQuote } from './operation'
import { createEvmGasStationPreview } from './evm'
import { createNearGasStationPreview } from './near'
import type { GasStationPanelPreviewModel } from './preview'

export function createGasStationPreview(
  input: Parameters<typeof createEvmGasStationPreview>[0] & {
    /** The sender cannot pay from the wallet. Only NEAR has such accounts. */
    readonly stationOnly?: boolean
    readonly feePreview: Parameters<typeof createEvmGasStationPreview>[0]['feePreview'] & {
      readonly fundingAmountRaw?: string | null
      readonly tokenAmountRaw?: string | null
    }
  }
): GasStationPanelPreviewModel {
  if (input.chainId.startsWith('eip155:')) return createEvmGasStationPreview(input)
  if (input.chainId.startsWith('near:')) {
    return createNearGasStationPreview({
      walletId: input.walletId,
      accountId: input.accountId,
      networkMode: input.networkMode,
      chainId: input.chainId,
      feePreview: input.feePreview,
      nativeDecimals: input.nativeDecimals,
      payer: input.payer,
      stationOnly: input.stationOnly,
      onPayerChange: input.onPayerChange,
      onSelectSpeed: input.onSelectSpeed,
      chains: input.chains
    })
  }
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
