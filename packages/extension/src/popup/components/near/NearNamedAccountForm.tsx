import { useId } from 'react'
import { Icon } from '@iconify/react'
import { InlineError } from '@/popup/components/common/InlineError'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { cn } from '@/lib/utils'
import {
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
  canAbandon,
  onNamePrefixChange,
  onSubmit,
  onRetry,
  onAbandon
}: NearNamedAccountViewState & {
  readonly onNamePrefixChange: (namePrefix: string) => void
  readonly onSubmit: () => void
  readonly onRetry: () => void
  readonly onAbandon: () => void
}) {
  const { t } = useOnboardingTranslation()
  const inputId = useId()
  const hintId = useId()
  const submit = nearNamedAccountSubmitState({ validation, availability, phase })
  const errorView = nearNamedAccountErrorView(error, availability)
  const invalid = validation === 'invalid'
  const checking = availability === 'checking'
  const busy = phase !== 'idle'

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
        <label htmlFor={inputId} className="mb-2 block text-sm text-muted">
          {t('accountName')}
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
          className={cn('h-[45px]', checking && 'pr-24')}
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
              <span>.near</span>
            </span>
          }
        />
        {checking && (
          <span className="sr-only" role="status">
            {t('nearCheckingAvailability')}
          </span>
        )}
        {invalid && (
          <p id={hintId} role="alert" className="mt-1 text-xs text-danger">
            {t('nearNameInvalid')}
          </p>
        )}
        {errorView && (
          <InlineError
            className="mt-2"
            message={t(errorView.messageKey)}
            retryLabel={t('retry')}
            onRetry={errorView.retry ? onRetry : undefined}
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
          {t(submit.labelKey)}
        </Button>
        {canAbandon && (
          <Button type="button" variant="link" className="h-auto w-full" onClick={onAbandon}>
            {t('nearUseImplicitInstead')}
          </Button>
        )}
      </div>
    </form>
  )
}
