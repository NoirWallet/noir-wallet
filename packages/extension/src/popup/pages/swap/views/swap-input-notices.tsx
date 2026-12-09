import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'

export function SwapInputNotices({
  balanceValidationMessage,
  amountErrorId,
  recipientError,
  recipientSelectorOpen,
  recipientErrorId,
  catalogError,
  isQuoting,
  quoteError,
  quoteNotice,
  onRetryTokenCatalog,
  onRetryQuote,
  retryQuoteLabel
}: {
  readonly balanceValidationMessage?: string
  readonly amountErrorId: string
  readonly recipientError?: string | null
  readonly recipientSelectorOpen: boolean
  readonly recipientErrorId: string
  readonly catalogError: boolean
  readonly isQuoting: boolean
  readonly quoteError?: string | null
  readonly quoteNotice?: string | null
  readonly onRetryTokenCatalog: () => void
  readonly onRetryQuote?: () => void
  readonly retryQuoteLabel?: string
}) {
  if (balanceValidationMessage) {
    return (
      <TransactionNotice
        id={amountErrorId}
        message={balanceValidationMessage}
        tone="warning"
        role="alert"
        className="mt-2"
      />
    )
  }
  if (recipientError) {
    if (recipientSelectorOpen) return null
    return <TransactionNotice id={recipientErrorId} message={recipientError} className="mt-2" />
  }
  if (catalogError) {
    return (
      <TransactionNotice
        message="Unable to load assets"
        onRetry={onRetryTokenCatalog}
        className="mt-2"
      />
    )
  }
  if (!isQuoting && quoteError) {
    return (
      <TransactionNotice
        message={quoteNotice ?? quoteError}
        tone={quoteNotice ? 'muted' : onRetryQuote ? 'warning' : 'error'}
        onRetry={onRetryQuote}
        retryLabel={retryQuoteLabel}
        className="mt-2"
      />
    )
  }
  return null
}
