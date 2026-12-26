import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { TransactionResultDetailRow } from '@/popup/components/transaction/TransactionResult'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import type { MigrationContext } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { formatMigrationFiat } from '../utils/format'

export function MigrationDetails({
  context,
  fee,
  price
}: {
  readonly context: MigrationContext
  readonly fee: string
  readonly price: number
}) {
  const { t } = useTranslation()
  const parties = [
    { label: 'swap.from' as const, address: context.from },
    { label: 'swap.to' as const, address: context.to }
  ]
  return (
    <>
      {parties.map(({ label, address }) => (
        <TransactionResultDetailRow key={label} label={t(label)}>
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2" title={address}>
            <ZcashFundingBadge address={address} />
            {formatSortAddress(address)}
          </span>
        </TransactionResultDetailRow>
      ))}
      <TransactionResultDetailRow label={t('send.networkFee')}>
        {price > 0 && <>~ {formatMigrationFiat(fee, price)} </>}
        <span className="text-xs text-muted">{fee} ZEC</span>
      </TransactionResultDetailRow>
    </>
  )
}
