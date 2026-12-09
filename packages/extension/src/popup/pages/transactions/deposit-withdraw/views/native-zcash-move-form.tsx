import type { ReactNode } from 'react'
import type { FundingSource } from '@/types'
import { Button } from '@/popup/components/ui/button'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { BalanceTransferAmount } from '@/popup/components/transaction/BalanceTransferFields'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'

export function NativeZcashMoveForm({
  destination,
  fundingSource,
  retryPath,
  asset,
  accounts,
  onStateChange,
  actionLabel,
  resultReturnPath,
  slippageBps
}: {
  readonly destination: 'transparent' | 'shielded' | 'confidential'
  readonly fundingSource: FundingSource
  readonly retryPath: string
  readonly asset: ReactNode
  readonly accounts: ReactNode
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly actionLabel?: 'Shield' | 'Unshield'
  readonly resultReturnPath?: string
  readonly slippageBps?: number
}) {
  const transfer = useZcashTransfer({
    shieldReceive: {
      destination,
      fundingSource,
      retryPath,
      actionLabel,
      resultReturnPath,
      slippageBps
    },
    onStateChange
  })
  const { action } = transfer
  const { route, sync } = transfer
  const notice =
    transfer.depositErrors.find(Boolean) ??
    transfer.balanceError ??
    route.maximumError ??
    route.error ??
    route.feeError ??
    (!sync.progress ? sync.error : null)
  if (!transfer.available) {
    return (
      <div className="flex flex-1 items-center justify-center px-5">
        <p className="text-center text-muted">No account available</p>
      </div>
    )
  }

  return (
    <>
      <div className="page-content min-h-0 !px-4 pt-4">
        <div className="space-y-2">
          <BalanceTransferAmount
            asset={asset}
            amount={{ label: 'ZEC amount', ...transfer.amountField }}
            balance={transfer.balance ?? '—'}
            max={transfer.maximum}
          />
          {accounts}
          <ZcashTransferRoute route={route} />
          {notice && <TransactionNotice {...notice} />}
        </div>
      </div>
      <div className="page-footer">
        <ZcashTransferSyncStatus progress={sync.progress} />
        <Button
          size="wallet"
          disabled={action.disabled}
          isLoading={action.loading}
          onClick={action.onContinue}
          className="h-[45px] w-full"
        >
          {action.label}
        </Button>
      </div>
      <ZcashTransferReview transfer={transfer} />
    </>
  )
}
