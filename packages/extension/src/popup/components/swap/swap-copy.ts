import type { Translator } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { quoteReviewPrimaryAction, type QuoteTermsChange } from '@/popup/services/quote-review'

export function insufficientBalanceLabel(t: Translator, symbol?: string) {
  const displaySymbol = formatSymbol(symbol)
  return displaySymbol
    ? t('swap.insufficientAsset', { symbol: displaySymbol })
    : t('swap.insufficient')
}

export function quoteAcceptanceLabelFor(
  t: Translator,
  review: { acceptLabel?: string; changes: readonly QuoteTermsChange[] }
) {
  if (!review.acceptLabel) return undefined
  return review.changes.every(change => change.field === 'route')
    ? t('swap.acceptRoute')
    : t('swap.acceptPrice')
}

export function localizedQuoteAction(
  t: Translator,
  options: Parameters<typeof quoteReviewPrimaryAction>[0]
) {
  const action = quoteReviewPrimaryAction(options)
  if (!options.refresh) return action
  return {
    ...action,
    confirmLabel: options.refresh.retry ? t('send.tryAgain') : t('swap.newQuote')
  }
}
