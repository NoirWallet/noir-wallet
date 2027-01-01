import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { EvmFeeDefaults, NetworkFeePreviews } from '@/services/send/network-fee-presentation'
import { formatGasStationFeeUsd } from '@/services/gas-station/fee-display'
import { GasStationPanelPreview, type GasStationPanelPreviewModel } from './preview'

export function GasStationFeeUsd({
  usd,
  loading = false
}: {
  readonly usd: string | null
  readonly loading?: boolean
}) {
  return <span>{loading ? '—' : formatGasStationFeeUsd(usd)}</span>
}

const DEFAULT_GAS_STATION_FEE_SELECTION: EvmFeeSelection = { kind: 'tier', tier: 'standard' }

/** Shared Gas Station network-fee control: USD quote, speed label, and panel trigger. */
export function GasStationNetworkFee({
  preview,
  usd,
  loading = false,
  disabled = false,
  amount = '—',
  symbol = '',
  feeSelection = DEFAULT_GAS_STATION_FEE_SELECTION,
  details,
  onTierChange,
  onSelectionChange,
  loadTierPreviews,
  onDeposit,
  appearance
}: {
  readonly preview: GasStationPanelPreviewModel
  readonly usd: string | null
  readonly loading?: boolean
  readonly disabled?: boolean
  readonly amount?: string
  readonly symbol?: string
  readonly feeSelection?: EvmFeeSelection
  readonly details?:
    | (EvmFeeDefaults & {
        readonly transactionType?: 'legacy' | 'eip1559'
      })
    | null
  readonly onTierChange?: (tier: NetworkFeeTier) => void | Promise<void>
  readonly onSelectionChange?: (selection: EvmFeeSelection) => void | Promise<void>
  readonly loadTierPreviews?: () => Promise<NetworkFeePreviews>
  readonly onDeposit?: () => void
  readonly appearance?: 'wallet' | 'approval'
}) {
  return (
    <GasStationPanelPreview {...preview} onDeposit={onDeposit} appearance={appearance}>
      <NetworkFeeTierPicker
        chainFamily="evm"
        tier={feeSelection.kind === 'tier' ? feeSelection.tier : 'standard'}
        selection={feeSelection}
        customDefaults={details}
        feeModel={
          details?.transactionType ?? (feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559')
        }
        amount={amount}
        symbol={symbol}
        displayValue={<GasStationFeeUsd usd={usd} loading={loading} />}
        layout="inline"
        presentation="display"
        disabled={loading || disabled}
        onTierChange={onTierChange ?? (() => undefined)}
        onSelectionChange={onSelectionChange ?? (() => undefined)}
        loadTierPreviews={details ? loadTierPreviews : undefined}
      />
    </GasStationPanelPreview>
  )
}
