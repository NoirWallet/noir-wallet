import type { Dispatch, RefObject } from 'react'
import { suggestNearAccountName } from '@/core/chains/near/account-name'
import type { NearAccountScope } from '@/core/chains/near/account-creation'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  nearNamedAvailabilityAccountId
} from '@/core/chains/near/mnemonic-create'
import {
  requestNearNamedAccountCheck,
  requestNearNamedAccountNameAvailable,
  requestNearNamedAccountStatus
} from '@/services/chains/near/near-named-account-client'
import {
  nearNamedAccountCreationFailureSticks,
  type NearNamedAccountFormAction,
  type NearNamedAccountFormState
} from './near-named-account-state'
import { namedAccountCreationView } from './near-named-account-view'

export function suggestNamePrefix(dispatch: Dispatch<NearNamedAccountFormAction>) {
  dispatch({
    type: 'prefix',
    namePrefix: suggestNearAccountName(size => crypto.getRandomValues(new Uint8Array(size)))
  })
}

export function pollNamedAccountStatus(
  scope: RefObject<NearAccountScope | null>,
  left: RefObject<boolean>,
  dispatch: Dispatch<NearNamedAccountFormAction>,
  finish: () => void | Promise<void>
) {
  let cancelled = false
  const timer = window.setInterval(() => {
    const current = scope.current
    if (!current) return
    void requestNearNamedAccountStatus(current)
      .then(result => {
        if (cancelled || left.current) return
        const view = namedAccountCreationView(result)
        if (view.type === 'success') void finish()
        else if (view.type === 'confirming') dispatch({ type: 'confirming' })
        else if (view.type === 'failure') dispatch({ type: 'failure', error: view.error })
      })
      .catch(() => undefined)
  }, 1_000)
  return () => {
    cancelled = true
    window.clearInterval(timer)
  }
}

export function scheduleNamedAccountCheck({
  form,
  current,
  allowUnscoped,
  choice = false,
  left,
  dispatch,
  finish
}: {
  form: NearNamedAccountFormState
  current: NearAccountScope | null
  allowUnscoped: boolean
  choice?: boolean
  left: RefObject<boolean>
  dispatch: Dispatch<NearNamedAccountFormAction>
  finish: () => void | Promise<void>
}) {
  if (nearNamedAccountCreationFailureSticks(form.error)) return
  const nearAccountId = nearNamedAvailabilityAccountId(form.namePrefix)
  if (!nearAccountId || (!current && !allowUnscoped)) return
  const controller = new AbortController()
  const timer = window.setTimeout(() => {
    dispatch({ type: 'checking' })
    const request =
      current && !choice
        ? requestNearNamedAccountCheck({ ...current, nearAccountId })
        : requestNearNamedAccountNameAvailable(nearAccountId)
    void request
      .then(result => {
        if (controller.signal.aborted || left.current) return
        if (result.status === 'created') {
          if (current) void finish()
          return
        }
        if (result.status === 'available') dispatch({ type: 'available' })
        else if (result.status === 'taken') dispatch({ type: 'taken' })
        else dispatch({ type: 'check-unavailable' })
      })
      .catch(() => {
        if (!controller.signal.aborted && !left.current) dispatch({ type: 'check-unavailable' })
      })
  }, NEAR_NAME_AVAILABILITY_DEBOUNCE_MS)
  return () => {
    window.clearTimeout(timer)
    controller.abort()
  }
}
