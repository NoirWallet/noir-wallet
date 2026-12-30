import type { ReactNode } from 'react'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { EvmFeeDefaults, NetworkFeePreviews } from '@/popup/services/network-fee-presentation'
import { formatGasStationFeeUsd } from './fee-display'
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

export function GasStationFeeControl({
  preview,
  children
}: {
  readonly preview: GasStationPanelPreviewModel
  readonly children: ReactNode
}) {
  return <GasStationPanelPreview {...preview}>{children}</GasStationPanelPreview>
}

const DEFAULT_GAS_STATION_FEE_SELECTION: EvmFeeSelection = { kind: 'tier', tier: 'standard' }

/** Shared Gas Station network-fee control: USD quote, speed label, and panel trigger. */
export function GasStationNetworkFee({
  preview,
  usd,
  loading = false,
  amount = '—',
  symbol = '',
  feeSelection = DEFAULT_GAS_STATION_FEE_SELECTION,
  details,
  onTierChange,
  onSelectionChange,
  loadTierPreviews
}: {
  readonly preview: GasStationPanelPreviewModel
  readonly usd: string | null
  readonly loading?: boolean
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
}) {
  return (
    <GasStationFeeControl preview={preview}>
      <GasStationFeeDisplay
        amount={amount}
        symbol={symbol}
        usd={usd}
        feeSelection={feeSelection}
        details={details}
        loading={loading}
        onTierChange={onTierChange ?? (() => undefined)}
        onSelectionChange={onSelectionChange ?? (() => undefined)}
        loadTierPreviews={loadTierPreviews}
      />
    </GasStationFeeControl>
  )
}

export function GasStationFeeDisplay({
  amount,
  symbol,
  usd,
  feeSelection,
  details,
  loading = false,
  onTierChange,
  onSelectionChange,
  loadTierPreviews
}: {
  readonly amount: string
  readonly symbol: string
  readonly usd: string | null
  readonly feeSelection: EvmFeeSelection
  readonly details?:
    | (EvmFeeDefaults & {
        readonly transactionType?: 'legacy' | 'eip1559'
      })
    | null
  readonly loading?: boolean
  readonly onTierChange: (tier: NetworkFeeTier) => void | Promise<void>
  readonly onSelectionChange: (selection: EvmFeeSelection) => void | Promise<void>
  readonly loadTierPreviews?: () => Promise<NetworkFeePreviews>
}) {
  const usdReady = !loading && formatGasStationFeeUsd(usd) !== '—'
  return (
    <NetworkFeeTierPicker
      chainFamily="evm"
      tier={feeSelection.kind === 'tier' ? feeSelection.tier : 'standard'}
      selection={feeSelection}
      customDefaults={details}
      feeModel={details?.transactionType ?? (feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559')}
      amount={amount}
      symbol={symbol}
      displayValue={
        usdReady ? (
          <GasStationFeeUsd usd={usd} />
        ) : (
          <AmountDisplay value={amount} symbol={symbol} profile="fee" />
        )
      }
      layout="inline"
      presentation="display"
      disabled={loading}
      onTierChange={onTierChange}
      onSelectionChange={onSelectionChange}
      loadTierPreviews={details ? loadTierPreviews : undefined}
    />
  )
}
