import { useCallback, useEffect, useState } from 'react'
import type {
  ExtensionUpdateCheckResult,
  ExtensionUpdateApplyResult,
  ExtensionUpdateState
} from '@/core/extension-update/types'
import {
  readExtensionUpdateState,
  refreshExtensionUpdateNotice,
  requestExtensionUpdateApply,
  requestExtensionUpdateCheck,
  subscribeToExtensionUpdateState
} from '@/services/extension-update/client'

export function useExtensionUpdate(mode: 'automatic' | 'manual' | 'notice') {
  const [state, setState] = useState<ExtensionUpdateState | null>()
  const [checkStatus, setCheckStatus] = useState<
    ExtensionUpdateCheckResult['status'] | 'checking' | null
  >(null)
  const [applyStatus, setApplyStatus] = useState<ExtensionUpdateApplyResult['status'] | null>(null)
  const manual = __EXTENSION_UPDATES_ENABLED__ && mode === 'manual'

  useEffect(() => {
    let active = true
    const unsubscribe = subscribeToExtensionUpdateState(next => {
      if (active) setState(next)
    })
    void readExtensionUpdateState().then(initial => {
      if (active) setState(current => (current === undefined ? initial : current))
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!__EXTENSION_UPDATES_ENABLED__ || mode !== 'automatic') return
    void refreshExtensionUpdateNotice()
  }, [mode])

  const checkUpdate = useCallback(async () => {
    if (!manual || state !== null || checkStatus === 'checking') return
    setApplyStatus(null)
    setCheckStatus('checking')
    const result = await requestExtensionUpdateCheck()
    setCheckStatus(result.status)
  }, [manual, state, checkStatus])

  useEffect(() => {
    if (manual && state === null && checkStatus === null) void checkUpdate()
  }, [manual, state, checkStatus, checkUpdate])

  const isSubmitting = applyStatus === 'restarting'
  const applyUpdate = async () => {
    if (!__EXTENSION_UPDATES_ENABLED__ || !state || isSubmitting) return
    setApplyStatus('restarting')
    const result = await requestExtensionUpdateApply(state.version)
    setApplyStatus(result.status)
  }

  return {
    state,
    isLoading: state === undefined,
    checkStatus: checkStatus ?? (manual ? 'checking' : null),
    canRetry:
      manual &&
      !isSubmitting &&
      checkStatus !== null &&
      checkStatus !== 'checking' &&
      checkStatus !== 'current',
    isSubmitting,
    applyError: applyStatus === 'failed' || applyStatus === 'unavailable' ? applyStatus : null,
    checkUpdate,
    applyUpdate
  }
}
