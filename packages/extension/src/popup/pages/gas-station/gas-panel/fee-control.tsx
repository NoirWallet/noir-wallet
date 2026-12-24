import type { ReactNode } from 'react'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { EvmFeeDefaults, NetworkFeePreviews } from '@/popup/services/network-fee-presentation'
import { GasStationPanelPreview, type GasStationPanelPreviewModel } from './preview'

export function GasStationFeeControl({
  preview,
  children
}: {
  readonly preview: GasStationPanelPreviewModel
  readonly children: ReactNode
}) {
  return <GasStationPanelPreview {...preview}>{children}</GasStationPanelPreview>
}

export function GasStationFeeDisplay({
  amount,
  symbol,
  feeSelection,
  details,
  loading = false,
  onTierChange,
  onSelectionChange,
  loadTierPreviews
}: {
  readonly amount: string
  readonly symbol: string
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
  return (
    <NetworkFeeTierPicker
      chainFamily="evm"
      tier={feeSelection.kind === 'tier' ? feeSelection.tier : 'standard'}
      selection={feeSelection}
      customDefaults={details}
      feeModel={details?.transactionType ?? (feeSelection.kind === 'legacy' ? 'legacy' : 'eip1559')}
      amount={amount}
      symbol={symbol}
      layout="inline"
      presentation="display"
      disabled={loading}
      onTierChange={onTierChange}
      onSelectionChange={onSelectionChange}
      loadTierPreviews={details ? loadTierPreviews : undefined}
    />
  )
}
