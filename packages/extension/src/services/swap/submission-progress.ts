import type { ActivityItem } from '@/core/activity'
import type { TransactionProgressStep } from '@/core/swap/transaction-progress'
import type { NativeZecIntentsSwapReview } from '@/core/transactions/native-zec-intents-swap'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { selectActivityObservation } from '@/services/activity/activity-observation'
import { getWalletActivity } from '@/services/activity/wallet-activity-client'
import { getRheaSubmissionPlan } from './rhea/rhea-review'
import type { RheaExecutionReview } from './rhea/rhea-swap-client'

function projectOriginSteps(
  initial: readonly TransactionProgressStep[],
  item: ActivityItem
): TransactionProgressStep[] {
  const origins = item.segments.filter(segment => segment.role === 'origin')
  const currentIndex = origins.findIndex(
    segment =>
      segment.status !== 'broadcast' &&
      segment.status !== 'confirming' &&
      segment.status !== 'final' &&
      segment.status !== 'failed'
  )
  return initial.map((step, index) => {
    const origin = origins[index]
    if (!origin) return step
    switch (origin.status) {
      case 'final':
        return { ...step, state: 'complete', statusLabel: 'Confirmed' }
      case 'failed':
        return { ...step, state: 'failed', statusLabel: 'Failed' }
      case 'confirming':
        return { ...step, state: 'active', statusLabel: 'Confirming' }
      case 'broadcast':
        return { ...step, state: 'active', statusLabel: 'Submitted' }
      default:
        return index === currentIndex
          ? { ...step, state: 'active', statusLabel: 'Submitting' }
          : { ...step, state: 'pending', statusLabel: 'Pending' }
    }
  })
}

export function createSwapSubmissionProgress({
  signing,
  recipientType,
  walletId,
  accountId
}: {
  signing: RheaExecutionReview | null
  recipientType: NativeZecIntentsSwapReview['recipientType']
  walletId: string | null
  accountId: string | null
}) {
  const plan = signing && getRheaSubmissionPlan(signing)
  let steps = plan?.steps
  let activity: ActivityItem | undefined

  return {
    signedOrder: signing?.kind === 'message',
    internalDestination: recipientType === 'CONFIDENTIAL_INTENTS',
    getSnapshot: () => steps,
    subscribe(notify: () => void) {
      if (!plan || !walletId || !accountId) return () => {}
      const controller = new AbortController()
      const { signal } = controller
      const poll = async () => {
        while (!signal.aborted) {
          const model = await getWalletActivity('read').catch(() => null)
          if (signal.aborted) return
          const item = model?.items.find(
            candidate =>
              candidate.scope.keyDomainId === walletId &&
              candidate.scope.accountId === accountId &&
              plan.matches(candidate)
          )
          if (item) {
            const next = activity ? selectActivityObservation(activity, item) : item
            if (next !== activity) {
              activity = next
              steps = projectOriginSteps(plan.steps, next)
              notify()
            }
          }
          await waitForDelayOrAbort(400, signal)
        }
      }
      void poll()
      return () => controller.abort()
    }
  }
}
