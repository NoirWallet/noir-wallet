import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { Switch } from '@/popup/components/ui/switch'

export function PrivacyControl({
  privacyTransferAvailable,
  sendPrivately,
  isLoading,
  privacyUpdateError,
  privacyError,
  privacyRetryEnabled,
  onToggle
}: {
  readonly privacyTransferAvailable: boolean
  readonly sendPrivately: boolean
  readonly isLoading: boolean
  readonly privacyUpdateError: string
  readonly privacyError: ReactNode
  readonly privacyRetryEnabled: boolean | null
  readonly onToggle: (enabled: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('dapp.transferPrivacy')} className="space-y-2">
      {privacyTransferAvailable && (
        <button
          type="button"
          role="switch"
          aria-checked={sendPrivately}
          disabled={isLoading}
          onClick={() => onToggle(!sendPrivately)}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card/35 px-3 py-2.5 text-sm text-foreground disabled:opacity-50"
        >
          <span>{t('send.sendPrivately')}</span>
          <Switch checked={sendPrivately} size="sm" />
        </button>
      )}
      {!sendPrivately && !privacyUpdateError && (
        <p className="px-1 text-xs leading-5 text-warning">{t('dapp.publicLink')}</p>
      )}
      {(privacyUpdateError || (sendPrivately && privacyError)) && (
        <InlineError
          message={privacyUpdateError || privacyError}
          onRetry={() => onToggle(privacyRetryEnabled ?? true)}
          retrying={isLoading}
        />
      )}
    </section>
  )
}
