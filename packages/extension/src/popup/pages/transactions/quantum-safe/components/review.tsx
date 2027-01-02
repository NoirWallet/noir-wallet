import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { MigrationContext } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { formatMigrationFiat, zecAsset } from '../utils/format'
import { MigrationDetails } from './details'

export function Review({
  context,
  amount,
  price,
  fee,
  reviewing,
  unshieldDraft
}: {
  readonly context: MigrationContext
  readonly amount: string
  readonly price: number
  readonly fee: string | null
  readonly reviewing: boolean
  readonly unshieldDraft: boolean
}) {
  const { t } = useTranslation()
  return (
    <>
      <div
        className={cn('mb-3 flex flex-col items-center gap-1.5', unshieldDraft ? 'mt-5' : 'mt-14')}
      >
        <TokenIcon {...zecAsset} size={46} />
        <div
          className={cn(
            'mt-1 font-medium tabular-nums',
            amount.length > 14 ? 'text-xl' : 'text-[32px] leading-10'
          )}
        >
          {amount} <span className="text-lg">ZEC</span>
        </div>
        {price > 0 && (
          <span className="text-xs text-muted">{formatMigrationFiat(amount, price)}</span>
        )}
      </div>
      {reviewing ? (
        <p role="status" className="mt-6 text-center text-sm text-muted">
          {t('common.loading')}
        </p>
      ) : (
        fee && <MigrationDetails context={context} fee={fee} price={price} />
      )}
    </>
  )
}
