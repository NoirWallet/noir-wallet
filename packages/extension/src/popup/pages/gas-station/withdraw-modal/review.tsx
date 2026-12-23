import { formatSortAddress } from '@/lib/format'
import { Button } from '@/popup/components/ui/button'
import { GasStationReviewRow } from '../components/review-row'
import type { WithdrawalIntent } from '../hooks/use-withdraw'

interface GasStationWithdrawReviewProps {
  intent: WithdrawalIntent
  estimatedReceive: string | null
  busy: boolean
  retryPending: boolean
  error: string | null
  onBack: () => void
  onConfirm: () => void
}

export function GasStationWithdrawReview({
  intent,
  estimatedReceive,
  busy,
  retryPending,
  error,
  onBack,
  onConfirm
}: GasStationWithdrawReviewProps) {
  const confirmLabel = busy ? 'Submitting…' : retryPending ? 'Retry same withdrawal' : 'Confirm'

  return (
    <section aria-label="Review gas withdrawal" className="mt-[18px]">
      <dl>
        <GasStationReviewRow label="Amount (including fee)" value={`$${intent.amount}`} />
        <GasStationReviewRow
          label="Receive"
          value={
            estimatedReceive
              ? `${estimatedReceive} on ${intent.chain.toUpperCase()}`
              : `${intent.token} on ${intent.chain.toUpperCase()}`
          }
        />
        <GasStationReviewRow label="To" value={formatSortAddress(intent.recipient)} />
      </dl>
      {error && (
        <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
          {error}
        </p>
      )}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="wallet"
          className="border-white/10 bg-card"
          disabled={busy || retryPending}
          onClick={onBack}
        >
          Back
        </Button>
        <Button type="button" size="wallet" disabled={busy} isLoading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </section>
  )
}
