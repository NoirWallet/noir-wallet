import { useState, type ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { CustomGasDialog } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { EvmFeeDefaults } from '@/services/send/network-fee-presentation'
import { GasStationPanel, type GasStationFeeView } from './panel'
import { useNavigate } from '../../../provider/Router'
import type { GasStationQuoteTarget } from '@/services/gas-station/operation'

export type { GasStationQuoteTarget } from '@/services/gas-station/operation'

export interface GasStationCustomGasDialog {
  readonly selection: EvmFeeSelection
  readonly amount: string
  readonly symbol: string
  readonly customDefaults?: EvmFeeDefaults | null
  readonly feeModel?: 'eip1559' | 'legacy'
  readonly onSelectionChange: (selection: EvmFeeSelection) => void | Promise<void>
}

export interface GasStationPanelPreviewModel {
  readonly operation: GasStationQuoteTarget
  readonly balanceScope: string | null
  readonly fee: GasStationFeeView
  readonly payer: 'token' | 'station'
  readonly stationOnly?: boolean
  readonly onPayerChange: (payer: 'token' | 'station') => void
  readonly customGas?: GasStationCustomGasDialog
}

interface GasStationPanelPreviewProps extends GasStationPanelPreviewModel {
  /** Replaces the in-window Deposit navigation; dApp approvals open a wallet tab instead. */
  readonly onDeposit?: () => void
  /** Approval windows use the review surface instead of the wallet's dark popover. */
  readonly appearance?: 'wallet' | 'approval'
  readonly children: ReactNode
}

export function GasStationPanelPreview({
  children,
  operation,
  balanceScope,
  fee,
  payer,
  stationOnly,
  onPayerChange,
  customGas,
  onDeposit,
  appearance = 'wallet'
}: GasStationPanelPreviewProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [customGasOpen, setCustomGasOpen] = useState(false)
  const navigate = useNavigate()
  const deposit =
    onDeposit ??
    (() => {
      setOpen(false)
      navigate.navigate('/gas-station')
    })

  return (
    <>
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            aria-label={t('gasStation.gasOptions')}
            aria-expanded={open}
            className="group inline-flex min-w-0 border-0 bg-transparent p-0 text-inherit"
          >
            {children}
          </button>
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            side="bottom"
            align="end"
            sideOffset={8}
            onOpenAutoFocus={event => event.preventDefault()}
            onCloseAutoFocus={event => event.preventDefault()}
            className="z-50 outline-none"
          >
            <GasStationPanel
              operation={operation}
              balanceScope={balanceScope}
              fee={{
                ...fee,
                onSelectSpeed: async speed => {
                  await fee.onSelectSpeed(speed)
                  setOpen(false)
                },
                onEditCustom: () => {
                  setOpen(false)
                  setCustomGasOpen(true)
                }
              }}
              payer={payer}
              stationOnly={stationOnly}
              onPayerChange={onPayerChange}
              onDeposit={deposit}
              appearance={appearance}
            />
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      {customGas && (
        <CustomGasDialog
          open={customGasOpen}
          onOpenChange={setCustomGasOpen}
          selection={customGas.selection}
          amount={customGas.amount}
          symbol={customGas.symbol}
          customDefaults={customGas.customDefaults}
          feeModel={customGas.feeModel}
          onSelectionChange={customGas.onSelectionChange}
        />
      )}
    </>
  )
}
