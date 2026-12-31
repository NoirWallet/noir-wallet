import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { gasStationFeedback, WithdrawalCommandError } from '@/services/gas-station/errors'
import type { WithdrawalIntent } from '@/core/gas-station/asset-withdrawal-intent'
import {
  dismissRecoveredSubmission,
  sendWithdrawalCommand
} from '@/services/gas-station/withdrawal-client'

export function useWithdraw(scope: string | null, enabled: boolean, onUpdate?: () => void) {
  const { t } = useTranslation()
  const [review, setReview] = useState<{ id: string; intent: WithdrawalIntent } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [retryPending, setRetryPending] = useState(false)
  const inFlight = useRef(false)
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate
  const reviewId = useRef<string | null>(null)
  const activeScope = useRef(scope)
  const enabledRef = useRef(enabled)
  activeScope.current = scope
  enabledRef.current = enabled
  const prepare = useCallback(
    async (intent: WithdrawalIntent) => {
      if (!scope || !enabled || inFlight.current || reviewId.current) return
      inFlight.current = true
      setBusy(true)
      setError(null)
      try {
        const value = (await sendWithdrawalCommand('prepare', { intent })) as {
          id: string
          intent: WithdrawalIntent
        }
        if (activeScope.current !== scope || !enabledRef.current) {
          void sendWithdrawalCommand('cancel', { id: value.id }).catch(() => {})
          return
        }
        reviewId.current = value.id
        setReview(value)
      } catch (cause) {
        if (activeScope.current === scope && enabledRef.current) {
          try {
            const recovered = await sendWithdrawalCommand('recover', {})
            if (activeScope.current !== scope || !enabledRef.current) return
            if (dismissRecoveredSubmission(recovered)) {
              onUpdateRef.current?.()
              return
            }
            if (recovered && typeof recovered === 'object' && 'id' in recovered) {
              const value = recovered as { id: string; intent: WithdrawalIntent }
              reviewId.current = value.id
              setReview(value)
              setRetryPending(true)
              return
            }
          } catch {
            // Keep the previous submission error if recovery is unavailable.
          }
        }
        setError(gasStationFeedback(cause, t, t('gasStation.withdrawalUnavailable')))
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [scope, enabled, t]
  )
  const cancel = useCallback(() => {
    const id = reviewId.current
    reviewId.current = null
    setReview(null)
    setRetryPending(false)
    if (id && !inFlight.current) void sendWithdrawalCommand('cancel', { id }).catch(() => {})
  }, [])
  const confirm = useCallback(async () => {
    if (inFlight.current) return false
    const id = review?.id
    if (!id || !scope || !enabled) {
      setError(t('gasStation.withdrawalReviewUnavailable'))
      return false
    }
    // The review visible to the user is the authority for this click; a stale
    // ref must never turn a confirmation into an unreported no-op.
    reviewId.current = id
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      setRetryPending(true)
      await sendWithdrawalCommand('confirm', { id })
      if (activeScope.current !== scope || !enabledRef.current) return false
      reviewId.current = null
      setRetryPending(false)
      void sendWithdrawalCommand('dismiss', { id }).catch(() => {})
      onUpdateRef.current?.()
      return true
    } catch (cause) {
      if (activeScope.current === scope) {
        if (cause instanceof WithdrawalCommandError && cause.retryable) {
          try {
            const recovered = await sendWithdrawalCommand('recover', {})
            if (activeScope.current !== scope || !enabledRef.current) return false
            if (dismissRecoveredSubmission(recovered)) {
              reviewId.current = null
              setRetryPending(false)
              onUpdateRef.current?.()
              return true
            }
            if (recovered && typeof recovered === 'object' && 'id' in recovered) {
              const value = recovered as { id: string; intent: WithdrawalIntent }
              reviewId.current = value.id
              setReview(value)
            }
          } catch {
            /* Keep the review available until recovery is reachable. */
          }
        } else {
          reviewId.current = null
          setReview(null)
          setRetryPending(false)
        }
        setError(
          cause instanceof WithdrawalCommandError && cause.retryable
            ? t('gasStation.withdrawalUnknown')
            : gasStationFeedback(cause, t, t('gasStation.withdrawalUnavailable'))
        )
      }
      return false
    } finally {
      inFlight.current = false
      if (activeScope.current === scope) setBusy(false)
    }
  }, [scope, enabled, review, t])
  useEffect(() => {
    if (!scope || !enabled) return
    let cancelled = false
    void sendWithdrawalCommand('recover', {})
      .then(result => {
        if (cancelled || !result || reviewId.current) return
        if (dismissRecoveredSubmission(result)) {
          onUpdateRef.current?.()
          return
        }
        const value = result as { id: string; intent: WithdrawalIntent }
        reviewId.current = value.id
        setReview(value)
        setRetryPending(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [scope, enabled])
  useEffect(() => {
    cancel()
    setError(null)
  }, [scope, cancel])
  useEffect(
    () => () => {
      const id = reviewId.current
      if (id && !inFlight.current) void sendWithdrawalCommand('cancel', { id }).catch(() => {})
    },
    [scope]
  )
  const reset = useCallback(() => {
    cancel()
    setError(null)
  }, [cancel])
  return {
    review,
    error,
    busy,
    retryPending,
    prepare,
    confirm,
    cancel,
    reset
  }
}
