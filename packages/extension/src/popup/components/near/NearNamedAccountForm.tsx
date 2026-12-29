import { useId, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { cn } from '@/lib/utils'
import {
  nearNamedAccountErrorText,
  nearNamedAccountErrorView,
  nearNamedAccountSubmitState,
  type NearNamedAccountViewState
} from './near-account-ui-model'

export function NearNamedAccountForm({
  namePrefix,
  validation,
  availability,
  phase,
  error,
  message,
  canAbandon,
  onNamePrefixChange,
  onSuggestName,
  onSubmit,
  onRetry,
  onAbandon,
  leading
}: NearNamedAccountViewState & {
  readonly onNamePrefixChange: (namePrefix: string) => void
  readonly onSuggestName: () => void
  readonly onSubmit: () => void
  readonly onRetry: () => void
  readonly onAbandon: () => void
  readonly leading?: ReactNode
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const hintId = useId()
  const submit = nearNamedAccountSubmitState({ validation, availability, phase })
  const errorView = nearNamedAccountErrorView(error, availability, message)
  const invalid = validation === 'invalid'
  const checking = availability === 'checking'
  const busy = phase !== 'idle'
  const availableAccount =
    validation === 'valid' && availability === 'available' && !error ? `${namePrefix}.near` : null
  const taken = error === 'taken' || (error === null && availability === 'taken')
  const otherError =
    errorView && !(errorView.kind === 'i18n' && errorView.messageKey === 'nearNameTaken')
      ? errorView
      : null

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={event => {
        event.preventDefault()
        if (!submit.disabled) onSubmit()
      }}
    >
      <div className="page-content">
        {leading}
        <label htmlFor={inputId} className="mb-2 block text-sm text-muted">
          {t('onboarding.accountName')}
        </label>
        <Input
          id={inputId}
          value={namePrefix}
          disabled={busy}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? hintId : undefined}
          aria-busy={checking || undefined}
          className={cn('h-[45px]', checking ? 'pr-36' : 'pr-28')}
          onChange={event => onNamePrefixChange(event.target.value)}
          endContent={
            <span className="flex items-center gap-2 text-sm text-muted">
              {checking && (
                <Icon
                  icon="lucide:loader-2"
                  className="animate-spin"
                  width={14}
                  height={14}
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                className="text-muted enabled:hover:text-foreground disabled:opacity-50"
                disabled={busy}
                aria-label={t('onboarding.nearSuggestName')}
                onClick={onSuggestName}
              >
                <Icon icon="lucide:refresh-cw" width={16} height={16} aria-hidden="true" />
              </button>
              <span>.near</span>
            </span>
          }
        />
        {checking && (
          <span className="sr-only" role="status">
            {t('onboarding.nearCheckingAvailability')}
          </span>
        )}
        {invalid && (
          <p id={hintId} role="alert" className="mt-1 text-xs text-danger">
            {t('onboarding.nearNameInvalid')}
          </p>
        )}
        {availableAccount && (
          <p role="status" className="mt-2 flex items-start gap-2 text-xs text-success">
            <Icon
              icon="lucide:circle-check"
              width={14}
              height={14}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span>{t('onboarding.nearNameAvailable', { account: availableAccount })}</span>
          </p>
        )}
        {taken && (
          <p role="alert" className="mt-2 flex items-start gap-2 text-xs text-danger">
            <Icon
              icon="lucide:circle-x"
              width={14}
              height={14}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span>{t('onboarding.nearNameTaken')}</span>
          </p>
        )}
        {otherError && (
          <InlineError
            className="mt-2"
            message={nearNamedAccountErrorText(otherError, t)}
            retryLabel={t('common.retry')}
            onRetry={otherError.retry ? onRetry : undefined}
          />
        )}
      </div>
      <div className="page-footer flex flex-col gap-1">
        <Button
          type="submit"
          className="h-[45px] w-full"
          disabled={submit.disabled}
          isLoading={submit.loading}
        >
          {t(`onboarding.${submit.labelKey}`)}
        </Button>
        {canAbandon && (
          <Button type="button" variant="link" className="h-auto w-full" onClick={onAbandon}>
            {t('onboarding.nearUseImplicitInstead')}
          </Button>
        )}
      </div>
    </form>
  )
}
