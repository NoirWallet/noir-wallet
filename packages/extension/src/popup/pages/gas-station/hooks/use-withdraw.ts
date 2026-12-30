import { useCallback, useEffect, useRef, useState } from 'react'

export type WithdrawalIntent =
  | {
      chain: string
      token: 'USDC' | 'USDT'
      recipient: string
      amount: string
    }
  | {
      asset_id: string
      recipient: string
      amount: string
    }
// Chrome does not provide MessageSender.documentId for every extension popup.
const pageId = crypto.randomUUID()
class WithdrawalCommandError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message)
  }
}
async function command(
  action: 'prepare' | 'recover' | 'confirm' | 'cancel' | 'dismiss',
  fields: Record<string, unknown>
) {
  let response: unknown
  try {
    response = await chrome.runtime.sendMessage({
      type: 'GAS_STATION_WITHDRAWAL',
      pageId,
      action,
      ...fields
    })
  } catch {
    throw new WithdrawalCommandError('Withdrawal result unknown. Retry the same withdrawal.', true)
  }
  if (!response || typeof response !== 'object' || !('result' in response))
    throw new WithdrawalCommandError(
      response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
        ? response.error
        : 'Withdrawal unavailable',
      (!!response &&
        typeof response === 'object' &&
        'retryable' in response &&
        response.retryable === true) ||
        !response
    )
  return response.result
}

function dismissRecoveredSubmission(recovered: unknown) {
  if (!recovered || typeof recovered !== 'object' || !('submission' in recovered)) return false
  const recoveryId =
    'recoveryId' in recovered && typeof recovered.recoveryId === 'string'
      ? recovered.recoveryId
      : null
  if (recoveryId) void command('dismiss', { id: recoveryId }).catch(() => {})
  return true
}

export function useWithdraw(scope: string | null, enabled: boolean, onUpdate?: () => void) {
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
        const value = (await command('prepare', { intent })) as {
          id: string
          intent: WithdrawalIntent
        }
        if (activeScope.current !== scope || !enabledRef.current) {
          void command('cancel', { id: value.id }).catch(() => {})
          return
        }
        reviewId.current = value.id
        setReview(value)
      } catch (cause) {
        if (activeScope.current === scope && enabledRef.current) {
          try {
            const recovered = await command('recover', {})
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
        setError(cause instanceof Error ? cause.message : 'Withdrawal unavailable')
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [scope, enabled]
  )
  const cancel = useCallback(() => {
    const id = reviewId.current
    reviewId.current = null
    setReview(null)
    setRetryPending(false)
    if (id && !inFlight.current) void command('cancel', { id }).catch(() => {})
  }, [])
  const confirm = useCallback(async () => {
    if (inFlight.current) return false
    const id = review?.id
    if (!id || !scope || !enabled) {
      setError('Withdrawal review is unavailable. Reopen the withdrawal and try again.')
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
      await command('confirm', { id })
      if (activeScope.current !== scope || !enabledRef.current) return false
      reviewId.current = null
      setRetryPending(false)
      void command('dismiss', { id }).catch(() => {})
      onUpdateRef.current?.()
      return true
    } catch (cause) {
      if (activeScope.current === scope) {
        if (cause instanceof WithdrawalCommandError && cause.retryable) {
          try {
            const recovered = await command('recover', {})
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
        setError(cause instanceof Error ? cause.message : 'Withdrawal unavailable')
      }
      return false
    } finally {
      inFlight.current = false
      if (activeScope.current === scope) setBusy(false)
    }
  }, [scope, enabled, review])
  useEffect(() => {
    if (!scope || !enabled) return
    let cancelled = false
    void command('recover', {})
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
      if (id && !inFlight.current) void command('cancel', { id }).catch(() => {})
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
