import { useTranslation } from '@/i18n'
import type { ZcashHistorySelection } from '@/core/wallet/zcash-history-selection'
import { useZcashHistorySelection } from '@/popup/hooks/useZcashHistorySelection'
import { Button } from '../ui/button'
import { DialogHeader, DialogTitle } from '../ui/dialog'
import { InlineError } from '../common/InlineError'
import { ZcashHistoryFields } from '../zcash/ZcashHistoryFields'

interface AddAccountZcashHistoryContentProps {
  readonly walletId: string
  readonly derivationIndex: number
  readonly priorUsageDetected: boolean
  readonly inferredHeight?: number
  readonly onConfirm: (selection: ZcashHistorySelection) => void
}

export function AddAccountZcashHistoryContent({
  walletId,
  derivationIndex,
  priorUsageDetected,
  inferredHeight,
  onConfirm
}: AddAccountZcashHistoryContentProps) {
  const { t, locale } = useTranslation()
  const { fields, recoveryFloor, submitting, error, submit } = useZcashHistorySelection(
    { kind: 'add-account', walletId, derivationIndex, priorUsageDetected, inferredHeight },
    onConfirm
  )
  const errorMessage = !error
    ? null
    : 'message' in error
      ? error.message
      : t(`onboarding.${error.key}`, { height: recoveryFloor.toLocaleString(locale) })

  return (
    <>
      <DialogHeader className="px-5 pb-4 pt-5">
        <DialogTitle className="sr-only">{t('account.historyTitle')}</DialogTitle>
        <p className="pr-8 text-sm text-muted-foreground">
          {fields.requireRestore ? t('account.recoveryStart') : t('account.receivedBefore')}
        </p>
      </DialogHeader>

      <fieldset disabled={submitting} className="min-h-0 min-w-0 overflow-y-auto px-5 pb-4">
        <ZcashHistoryFields {...fields} />
      </fieldset>

      <div className="px-5 pb-5 pt-2">
        {errorMessage && <InlineError message={errorMessage} className="mb-3" />}
        <Button
          onClick={() => void submit()}
          disabled={submitting}
          isLoading={submitting}
          className="h-[45px] w-full"
        >
          {t('common.continue')}
        </Button>
      </div>
    </>
  )
}
