import { Icon } from '@iconify/react'
import { ZEC_DECIMALS } from '@/config/wallet'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SendAmountRow } from '@/popup/components/transaction/SendInputCards'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import type { MigrationContext } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { zecAsset } from '../utils/format'

export function EditForm({
  context,
  amount,
  balance,
  hidden,
  busy,
  maximum,
  amountError,
  onEdit,
  onFocusAmount,
  onBlurAmount,
  onSelectMax
}: {
  readonly context: MigrationContext
  readonly amount: string
  readonly balance: string | null
  readonly hidden: boolean
  readonly busy: 'max' | 'review' | 'submit' | null
  readonly maximum: boolean
  readonly amountError?: string
  readonly onEdit: (value: string) => void
  readonly onFocusAmount: () => void
  readonly onBlurAmount: () => void
  readonly onSelectMax: () => void
}) {
  const { t } = useTranslation()
  const shield = context.source === 'shielded'
  const parties = [
    { label: 'swap.from' as const, address: context.from },
    { label: 'swap.to' as const, address: context.to }
  ]
  return (
    <>
      <p className="mt-3 text-sm leading-[18px] text-muted">
        {t(shield ? 'transaction.unshieldForMigration' : 'transaction.upgradeForMigration')}
      </p>
      <div className={cn('mb-4 flex items-center gap-2', shield ? 'mt-4' : 'mt-7')}>
        {parties.map(({ label, address }) => (
          <div
            key={label}
            className="min-w-0 flex-1 rounded-xl border border-white/10 p-2.5 text-sm last:relative last:ml-4"
          >
            {label === 'swap.to' && (
              <Icon
                icon="lucide:chevron-right"
                className="absolute -left-5 top-1/2 size-4 -translate-y-1/2 text-muted"
              />
            )}
            <div className="mb-1.5 flex items-center gap-1.5 text-muted">
              {t(label)}
              <ZcashFundingBadge address={address} />
            </div>
            <span title={address}>{formatSortAddress(address)}</span>
          </div>
        ))}
      </div>
      <SendAmountRow
        asset={zecAsset}
        balance={{ value: balance, hidden }}
        amount={{
          ariaLabel: t('send.assetAmount', { symbol: 'ZEC' }),
          value: amount,
          decimals: ZEC_DECIMALS,
          onChange: onEdit,
          onFocus: onFocusAmount,
          onBlur: onBlurAmount,
          disabled: Boolean(busy),
          invalid: Boolean(amountError)
        }}
        maximum={{
          selected: maximum,
          loading: busy === 'max',
          onClick: onSelectMax,
          disabled: balance === '0' || Boolean(busy)
        }}
      />
      {shield && (
        <div className="wallet-warning-panel mt-3 p-2.5 text-[13px] leading-[17px] text-muted">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-warning">
            <Icon icon="lucide:info" />
            {t('transaction.privacyWarning')}
          </h3>
          {t('transaction.migrationPublic')}
          <strong className="block font-medium text-warning">
            {t('transaction.noLongerShielded')}
          </strong>
        </div>
      )}
    </>
  )
}
