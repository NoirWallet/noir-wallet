import { formatBaseUnitAmount } from '@/lib/number-format'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import type { GasStationChain } from '@/services/gas-station/api/endpoints'
import { createGasStationQuote } from '@/services/gas-station/operation'
import type { GasStationPanelPreviewModel } from './preview'

export function createNearGasStationPreview(input: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly networkMode: string
  readonly chainId: string
  readonly feePreview: {
    readonly amountRaw: string | null
    readonly fundingAmountRaw?: string | null
    readonly loading: boolean
  }
  readonly nativeDecimals: number
  readonly payer: GasStationPanelPreviewModel['payer']
  readonly onPayerChange: GasStationPanelPreviewModel['onPayerChange']
  readonly onSelectSpeed: GasStationPanelPreviewModel['fee']['onSelectSpeed']
  readonly chains?: readonly GasStationChain[] | null
}): GasStationPanelPreviewModel {
  const amount = input.feePreview.fundingAmountRaw ?? input.feePreview.amountRaw
  return {
    operation: createGasStationQuote({
      chainId: input.chainId,
      amount,
      feeLoading: input.feePreview.loading,
      chains: input.chains
    }),
    balanceScope:
      input.walletId && input.networkMode === 'mainnet'
        ? gasStationNetworkScope(input.networkMode)
        : null,
    payer: input.payer,
    onPayerChange: input.onPayerChange,
    fee: {
      // NEAR has one protocol gas price, so the panel exposes only Standard.
      selectedSpeed: 'standard',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined,
      canEditCustom: false,
      tierAmounts: amount ? { standard: amount } : {},
      gasLimit: null,
      selectedFeePerGasWei: null,
      nativeDecimals: input.nativeDecimals,
      customFee: false
    }
  }
}

export function formatNearGasStationFee(amountRaw: string, decimals: number): string {
  return formatBaseUnitAmount(amountRaw, decimals)
}
