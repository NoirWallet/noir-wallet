import { gasStationNetworkScope } from '@/store/gas-station-store'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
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
    /** Gas budget priced on the token tab. Falls back to the expected fee. */
    readonly tokenAmountRaw?: string | null
    readonly loading: boolean
  }
  readonly nativeDecimals: number
  readonly payer: GasStationPanelPreviewModel['payer']
  readonly stationOnly?: boolean
  readonly onPayerChange: GasStationPanelPreviewModel['onPayerChange']
  readonly onSelectSpeed: GasStationPanelPreviewModel['fee']['onSelectSpeed']
  readonly chains?: readonly GasStationChain[] | null
}): GasStationPanelPreviewModel {
  const tokenAmount = input.feePreview.tokenAmountRaw ?? input.feePreview.amountRaw
  const funding = input.feePreview.fundingAmountRaw ?? null
  return {
    operation: createGasStationQuote({
      chainId: input.chainId,
      amount: funding,
      feeLoading: input.feePreview.loading,
      chains: input.chains
    }),
    balanceScope:
      input.walletId && input.networkMode === 'mainnet'
        ? gasStationNetworkScope(input.networkMode)
        : null,
    payer: input.payer,
    stationOnly: input.stationOnly === true,
    onPayerChange: input.onPayerChange,
    fee: {
      // NEAR has one protocol gas price, so the panel exposes only Standard.
      selectedSpeed: 'standard',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined,
      canEditCustom: false,
      tierAmounts: funding ? { standard: funding } : {},
      tokenAmountRaw: tokenAmount,
      gasLimit: null,
      selectedFeePerGasWei: null,
      nativeDecimals: input.nativeDecimals,
      customFee: false
    }
  }
}
