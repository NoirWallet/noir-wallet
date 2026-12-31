import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { BalanceTransferAmount } from '@/popup/components/transaction/BalanceTransferFields'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { presentError } from '@/lib/errors'
import { Button } from '@/popup/components/ui/button'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import {
  parseMigrationAmount,
  type MigrationDraft
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import type { FundingSource } from '@/types'

export function NativeZcashMoveForm({
  destination,
  fundingSource,
  sourceAddress,
  retryPath,
  asset,
  accounts,
  onStateChange,
  actionLabel,
  resultReturnPath,
  slippageBps,
  migration
}: {
  readonly destination: 'transparent' | 'shielded' | 'confidential'
  readonly fundingSource: FundingSource
  readonly sourceAddress?: string
  readonly retryPath: string
  readonly asset: ReactNode
  readonly accounts: ReactNode
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly actionLabel?: 'Shield' | 'Unshield'
  readonly resultReturnPath?: string
  readonly slippageBps?: number
  readonly migration?: {
    readonly maximum: ReturnType<typeof useMaximumSelection>
    readonly open: (draft: MigrationDraft) => void
  }
}) {
  const { t } = useTranslation()
  const transfer = useZcashTransfer({
    active: !migration,
    shieldReceive: {
      destination,
      fundingSource,
      sourceAddress,
      retryPath,
      actionLabel,
      resultReturnPath,
      slippageBps
    },
    onStateChange
  })
  const { action, amountField } = transfer
  const { route, sync } = transfer
  const selectedAmount = migration?.maximum.selectedAmount ?? null
  const maxSelected = migration?.maximum.maxSelected ?? false
  const loadingMaximum = migration?.maximum.estimation.loading ?? false
  const maximumError = maxSelected ? migration?.maximum.estimation.error : null
  const migrationAmountError = migration && !maxSelected ? transfer.amountError : undefined
  const amount = selectedAmount ?? amountField.value
  const notice = migration
    ? maximumError
      ? {
          message: presentError(maximumError, t, t('swap.maxFailed'))
        }
      : migrationAmountError
        ? { message: migrationAmountError }
        : transfer.balanceError
    : (transfer.depositErrors.find(Boolean) ??
      transfer.balanceError ??
      route.maximumError ??
      route.error ??
      route.feeError)
  if (!transfer.available) {
    return (
      <div className="flex flex-1 items-center justify-center px-5">
        <p className="text-center text-muted">{t('portfolio.noAccount')}</p>
      </div>
    )
  }

  return (
    <>
      <div className="page-content min-h-0 !px-4 pt-4">
        <div className="space-y-2">
          <BalanceTransferAmount
            asset={asset}
            amount={{
              label: t('send.assetAmount', { symbol: 'ZEC' }),
              ...amountField,
              ...(migration && {
                value: amount,
                invalid: Boolean(migrationAmountError),
                disabled: loadingMaximum,
                onChange: value => {
                  migration.maximum.clearMaximum()
                  amountField.onChange(value)
                }
              })
            }}
            balance={transfer.balance ?? '—'}
            max={
              migration
                ? {
                    disabled: !transfer.balance || Number(transfer.balance) <= 0 || loadingMaximum,
                    loading: loadingMaximum,
                    selected: selectedAmount !== null,
                    onClick: migration.maximum.selectMaximum
                  }
                : transfer.maximum
            }
          />
          {accounts}
          {!migration && <ZcashTransferRoute route={route} />}
          {notice && <TransactionNotice {...notice} />}
        </div>
      </div>
      <div className="page-footer">
        {!migration && <ZcashTransferSyncStatus progress={sync.progress} />}
        <Button
          size="wallet"
          disabled={
            migration
              ? loadingMaximum ||
                migration.maximum.maximumPending ||
                Boolean(migrationAmountError) ||
                !parseMigrationAmount(amount)
              : action.disabled
          }
          isLoading={!migration && action.loading}
          onClick={
            migration
              ? () => migration.open({ kind: maxSelected ? 'max' : 'exact', amount })
              : action.onContinue
          }
          className="h-[45px] w-full"
        >
          {action.label}
        </Button>
      </div>
      {!migration && <ZcashTransferReview transfer={transfer} />}
    </>
  )
}
