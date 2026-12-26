import { useTranslation } from '@/i18n'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const styles = {
  error: { text: 'text-danger', background: 'bg-danger/10' },
  warning: { text: 'text-warning', background: 'wallet-warning-panel' },
  muted: { text: 'text-wallet-secondary', background: 'bg-wallet-surface' }
} as const

const inlineActionClass =
  'inline cursor-pointer whitespace-nowrap rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50'

export interface TransactionNoticeContent {
  readonly message: ReactNode
  readonly tone?: keyof typeof styles
  readonly onRetry?: () => void
  readonly retryLabel?: string
  readonly retrying?: boolean
  readonly action?: { readonly label: string; readonly onClick: () => void }
  readonly role?: 'alert' | 'status'
}

interface TransactionNoticeProps extends TransactionNoticeContent {
  readonly id?: string
  readonly className?: string
  readonly presentation?: 'banner' | 'field'
}

export function TransactionNotice({
  message,
  onRetry,
  action,
  tone = onRetry ? 'warning' : 'error',
  retryLabel,
  retrying = false,
  role = tone === 'error' ? 'alert' : 'status',
  id,
  className,
  presentation = 'banner'
}: TransactionNoticeProps) {
  const { t } = useTranslation()
  if (!message) return null

  return (
    <div
      id={id}
      role={role}
      data-transaction-notice={tone}
      className={cn(
        'min-w-0 text-left text-xs leading-4 [overflow-wrap:anywhere]',
        presentation === 'field' ? 'px-1' : cn('rounded-lg px-3 py-2', styles[tone].background),
        className,
        styles[tone].text
      )}
    >
      {message}
      {onRetry && (
        <>
          {' '}
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            aria-busy={retrying || undefined}
            className={inlineActionClass}
          >
            {retryLabel ?? t('send.tryAgain')}
          </button>
        </>
      )}
      {action && (
        <>
          {' '}
          <button type="button" onClick={action.onClick} className={inlineActionClass}>
            {action.label}
          </button>
        </>
      )}
    </div>
  )
}
