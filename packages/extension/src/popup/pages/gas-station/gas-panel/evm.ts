import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { EvmFeeDefaults } from '@/services/send/network-fee-presentation'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { createGasStationQuote } from '@/services/gas-station/operation'
import type { GasStationFeeView } from './panel'
import type { GasStationPanelPreviewModel } from './preview'

export function createEvmGasStationPreview(input: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly networkMode: string
  readonly chainId: string
  readonly feeSelection: EvmFeeSelection
  readonly feePreview: {
    readonly amountRaw: string | null
    readonly loading: boolean
    readonly details:
      | (EvmFeeDefaults & {
          readonly tierMaximumFeeWei?: Partial<Record<'low' | 'standard' | 'fast', string>>
          readonly transactionType?: 'legacy' | 'eip1559'
          readonly l1FeeWei?: string | null
        })
      | null
    /** Combined swap totals for USD; details.tierMaximumFeeWei stays the rate basis. */
    readonly tierMaximumFeeWei?: Partial<Record<'low' | 'standard' | 'fast', string>> | null
  }
  readonly nativeDecimals: number
  readonly nativeSymbol: string
  readonly payer: GasStationPanelPreviewModel['payer']
  readonly onPayerChange: GasStationPanelPreviewModel['onPayerChange']
  readonly onSelectSpeed: GasStationFeeView['onSelectSpeed']
  readonly onFeeSelectionChange: (selection: EvmFeeSelection) => void | Promise<void>
  readonly chains?: readonly GasStationChain[] | null
}): GasStationPanelPreviewModel {
  const rateTiers = input.feePreview.details?.tierMaximumFeeWei
  const tiers = input.feePreview.tierMaximumFeeWei ?? rateTiers
  const l1FeeWei = input.feePreview.details?.l1FeeWei ?? null
  const previewFee = input.feePreview.amountRaw
    ? formatBaseUnitAmount(
        addEvmL1FeeWei(input.feePreview.amountRaw, l1FeeWei),
        input.nativeDecimals
      )
    : '—'
  return {
    operation: {
      ...createGasStationQuote({
        chainId: input.chainId,
        amount: input.feePreview.amountRaw
          ? addEvmL1FeeWei(input.feePreview.amountRaw, l1FeeWei)
          : null,
        feeLoading: input.feePreview.loading,
        chains: input.chains
      }),
      l1FeeWei
    },
    balanceScope:
      input.walletId && input.networkMode === 'mainnet'
        ? gasStationNetworkScope(input.networkMode)
        : null,
    payer: input.payer,
    onPayerChange: input.onPayerChange,
    fee: {
      selectedSpeed: input.feeSelection.kind === 'tier' ? input.feeSelection.tier : 'custom',
      tierAmounts: tiers ?? {},
      tierRateAmounts: rateTiers,
      gasLimit: input.feePreview.details?.gasLimit ?? null,
      selectedFeePerGasWei:
        input.feePreview.details?.maxFeePerGasWei ?? input.feePreview.details?.gasPriceWei ?? null,
      nativeDecimals: input.nativeDecimals,
      customFee: input.feeSelection.kind !== 'tier',
      canEditCustom: input.feePreview.details != null || input.feeSelection.kind !== 'tier',
      onSelectSpeed: input.onSelectSpeed,
      onEditCustom: () => undefined
    },
    customGas: {
      selection: input.feeSelection,
      amount: previewFee,
      symbol: input.nativeSymbol,
      customDefaults: input.feePreview.details,
      feeModel:
        input.feePreview.details?.transactionType ??
        (input.feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559'),
      onSelectionChange: input.onFeeSelectionChange
    }
  }
}
