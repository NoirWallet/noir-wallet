import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import { createGasStationQuote } from '@/services/gas-station/operation'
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
  const family = chainFamilyForId(input.chainId)
  if (family === 'evm') return createEvmGasStationPreview(input)
  if (family === 'near') return createNearGasStationPreview(input)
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
