import { ReviewValueSkeleton } from './review-value-skeleton'

export function SwapRateLine({
  baseSymbol,
  quoteSymbol,
  rate,
  approximate = false,
  loading = false,
  title,
  presentation
}: {
  readonly baseSymbol: string
  readonly quoteSymbol: string
  readonly rate?: string
  readonly approximate?: boolean
  readonly loading?: boolean
  readonly title?: string
  readonly presentation: 'quote' | 'review'
}) {
  if (presentation === 'quote') {
    return (
      <span className="min-w-0 truncate text-right" title={title}>
        1 {baseSymbol} = {approximate ? '≈ ' : ''}
        {rate} {quoteSymbol}
      </span>
    )
  }
  if (loading) return <ReviewValueSkeleton className="w-32" />
  if (!rate) return '—'
  return (
    <span className="inline-flex max-w-full flex-col items-end gap-0.5 tabular-nums">
      <span>
        1 {baseSymbol} = {rate} {quoteSymbol}
      </span>
    </span>
  )
}
