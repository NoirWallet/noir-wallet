import { Icon } from '@iconify/react'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { presentError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import { Dialog, DialogContent, DialogTitle } from '@/popup/components/ui/dialog'
import { useZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { useSettingsStore } from '@/store/settings-store'
import type {
  MigrationContext,
  MigrationDraft
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { EditForm } from './components/edit-form'
import { Result } from './components/result'
import { Review } from './components/review'
import { useForm } from './hooks/use-form'
import { useStatus } from './hooks/use-status'
import { useScope } from './hooks/use-scope'
import { Unavailable } from './components/unavailable'
import { formatZec } from './utils/format'

export function QuantumSafeMigrationPage() {
  const scope = useScope()
  if (scope.kind !== 'ready') return <Unavailable onLeave={scope.leave} />
  return (
    <ReadyMigration
      key={scope.remountKey}
      context={scope.context}
      unshieldDraft={scope.unshieldDraft}
      onBack={scope.leave}
    />
  )
}

function ReadyMigration({
  context,
  unshieldDraft,
  onBack
}: {
  readonly context: MigrationContext
  readonly unshieldDraft?: MigrationDraft
  readonly onBack: () => void
}) {
  const form = useForm(context, unshieldDraft)
  const status = useStatus(form)
  const { t } = useTranslation()
  const [editingAmount, setEditingAmount] = useState(false)
  const amountError = editingAmount ? undefined : form.amountError
  const { busy, review, amount, balance, attempt } = form
  const price = useZcashUsdPrice(context.network)
  const hidden = useSettingsStore(state => state.balancesHidden)
  const shield = context.source === 'shielded'
  const heading = shield ? 'Quantum-Safe' : t('transaction.upgradeQuantum')
  const close = review && !status.showingResult && !unshieldDraft ? form.cancelReview : onBack
  const fee = review ? formatZec(review.nu8.feeZats) : null

  return (
    <Dialog open onOpenChange={open => !open && close()}>
      <DialogContent
        position="bottom"
        scroll="body"
        aria-describedby={undefined}
        onOpenAutoFocus={event => event.preventDefault()}
        onPointerDownOutside={event => event.preventDefault()}
        overlayClassName="bg-black/50 backdrop-blur-none"
        className={cn(
          'max-h-[calc(100dvh-12px)]! gap-0 bg-popover px-4 pb-7 pt-5',
          review || unshieldDraft ? 'h-[526px]' : shield ? 'h-[598px] pb-5' : 'h-[434px]'
        )}
      >
        <div
          key={status.showingResult ? 'status' : review ? 'review' : 'edit'}
          className="-mx-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
        >
          {status.showingResult ? (
            <Result
              context={context}
              confirmed={status.confirmed}
              failed={status.failed}
              uncertain={status.uncertain}
              broadcast={status.broadcast}
              shield={shield}
              txHash={status.txHash}
              hasSubmission={status.hasSubmission}
              attempt={attempt}
              fee={fee}
              price={price}
              failureReason={presentError(
                form.result?.error ?? status.transaction?.failureReason,
                t,
                t('transaction.transactionFailed')
              )}
            />
          ) : (
            <>
              <DialogTitle className="pr-9 font-medium leading-6">{heading}</DialogTitle>
              {review || unshieldDraft ? (
                <Review
                  context={context}
                  amount={amount}
                  price={price}
                  fee={fee}
                  reviewing={busy === 'review'}
                  unshieldDraft={Boolean(unshieldDraft)}
                />
              ) : (
                <EditForm
                  context={context}
                  amount={amount}
                  balance={balance}
                  hidden={hidden}
                  busy={busy}
                  maximum={form.maximum}
                  amountError={amountError}
                  onEdit={form.edit}
                  onFocusAmount={() => setEditingAmount(true)}
                  onBlurAmount={() => setEditingAmount(false)}
                  onSelectMax={form.selectMax}
                />
              )}
              {(amountError || form.error) && (
                <TransactionNotice message={amountError || form.error} />
              )}
              {shield && (unshieldDraft ? review : !review) && (
                <label className="mt-3 flex cursor-pointer items-start gap-2 text-[13px] leading-[17px] text-muted">
                  <Checkbox
                    checked={form.acknowledged}
                    disabled={Boolean(busy)}
                    onCheckedChange={checked => form.setAcknowledged(checked === true)}
                  />
                  {t(
                    unshieldDraft
                      ? 'transaction.acknowledgeUnshield'
                      : 'transaction.acknowledgeMigration'
                  )}
                </label>
              )}
            </>
          )}
        </div>
        {status.showingResult ? (
          (status.confirmed || status.failed) && (
            <Button
              size="wallet"
              variant="secondary"
              className="mt-3 border border-white/10 font-medium"
              disabled={status.retry && busy === 'submit'}
              onClick={status.retry ? form.retry : onBack}
            >
              {status.retry && <Icon icon="lucide:refresh-cw" />}
              {t(status.retry ? 'transaction.retryMigration' : 'common.done')}
            </Button>
          )
        ) : (
          <Button
            size="wallet"
            className="mt-3"
            disabled={Boolean(busy) || (review ? !form.canConfirm : !form.canReview)}
            isLoading={busy === 'review'}
            onClick={review ? form.confirm : form.openReview}
          >
            {t(
              review
                ? 'common.confirm'
                : unshieldDraft
                  ? 'common.retry'
                  : shield
                    ? 'transaction.migrateFunds'
                    : 'transaction.upgradeQuantum'
            )}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
