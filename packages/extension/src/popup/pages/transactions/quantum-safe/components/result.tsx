import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { TransactionResultDetailRow } from '@/popup/components/transaction/TransactionResult'
import { DialogTitle } from '@/popup/components/ui/dialog'
import type { MigrationContext } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { maxAttempts } from '../utils/format'
import { MigrationDetails } from './details'
import { MigrationProgress } from './progress'
import { MigrationTransactionHash } from './tx-hash'

export function Result({
  context,
  confirmed,
  failed,
  uncertain,
  broadcast,
  shield,
  txHash,
  hasSubmission,
  attempt,
  fee,
  price,
  failureReason
}: {
  readonly context: MigrationContext
  readonly confirmed: boolean
  readonly failed: boolean
  readonly uncertain: boolean
  readonly broadcast: boolean
  readonly shield: boolean
  readonly txHash?: string
  readonly hasSubmission: boolean
  readonly attempt: number
  readonly fee: string | null
  readonly price: number
  readonly failureReason: string
}) {
  const { t } = useTranslation()
  return (
    <>
      <div role="status" className="flex flex-col items-center pt-16 text-center">
        <span className="mb-4 grid size-16 place-items-center rounded-full bg-foreground/10 text-primary">
          <Icon
            icon={
              confirmed ? 'lucide:check' : failed ? 'lucide:triangle-alert' : 'lucide:loader-circle'
            }
            className={cn(
              'size-8',
              failed && 'text-warning',
              !failed && !confirmed && 'animate-spin'
            )}
          />
        </span>
        <DialogTitle className="text-xl font-medium leading-[38px]">
          {confirmed
            ? t('transaction.migrated')
            : failed
              ? t('transaction.migrationIncomplete')
              : uncertain
                ? t('transaction.checkingMigration')
                : shield
                  ? t('transaction.migratingShielded')
                  : t('transaction.migratingLegacy')}
        </DialogTitle>
      </div>
      {confirmed ? (
        <div className="mt-12">
          {fee && <MigrationDetails context={context} fee={fee} price={price} />}
        </div>
      ) : failed ? (
        <>
          <p className="mb-6 mt-2 text-center text-sm text-muted">
            {hasSubmission
              ? t('transaction.checkActivity')
              : t(shield ? 'transaction.stillShielded' : 'transaction.stillLegacy')}
          </p>
          <TransactionResultDetailRow label={t('transaction.reason')}>
            <span className="break-normal [overflow-wrap:anywhere]">{failureReason}</span>
          </TransactionResultDetailRow>
          <TransactionResultDetailRow label={t('transaction.attempt')}>
            {t('transaction.attemptCount', { attempt, max: maxAttempts })}
          </TransactionResultDetailRow>
        </>
      ) : (
        <MigrationProgress shield={shield} submitted={broadcast} uncertain={uncertain}>
          {txHash && (
            <div className="flex items-center gap-1.5 text-xs font-normal text-muted">
              {t('transaction.txId')}:
              <MigrationTransactionHash
                key={txHash}
                hash={txHash}
                network={context.network}
                compact
              />
            </div>
          )}
        </MigrationProgress>
      )}
      {(confirmed || failed) && (
        <TransactionResultDetailRow label={t('transaction.txId')}>
          {txHash ? (
            <MigrationTransactionHash key={txHash} hash={txHash} network={context.network} />
          ) : (
            <span className="text-muted">{t('account.notAvailable')}</span>
          )}
        </TransactionResultDetailRow>
      )}
    </>
  )
}
