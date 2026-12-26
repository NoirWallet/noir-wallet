import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { finishExtensionPrompt } from '@/popup/services/extension-prompt-surface'

export function ErrorState({
  error,
  canRetryLoad,
  onRetry
}: {
  readonly error: string | { key: MessageKey }
  readonly canRetryLoad: boolean
  readonly onRetry: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container h-full flex flex-col">
      <div className="flex-1 flex items-center justify-center">
        <div className="w-full px-5 text-center space-y-4">
          <Icon icon="lucide:triangle-alert" className="mx-auto size-9 text-warning" />
          <h2 className="text-xl font-semibold">{t('dapp.requestIncomplete')}</h2>
          <InlineError
            tone="muted"
            role="alert"
            message={typeof error === 'string' ? error : t(error.key)}
            onRetry={canRetryLoad ? onRetry : undefined}
          />
          <div className="flex justify-center gap-3">
            <Button onClick={() => finishExtensionPrompt()} variant="outline">
              {t('common.close')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
