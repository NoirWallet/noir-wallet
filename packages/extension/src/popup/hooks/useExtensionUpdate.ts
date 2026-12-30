import { useCallback, useEffect, useState } from 'react'
import { parseExtensionUpdateState } from '@/core/extension-update/policy'
import {
  EXTENSION_UPDATE_STORAGE_KEY,
  type ExtensionUpdateMessage,
  type ExtensionUpdateCheckResult,
  type ExtensionUpdateApplyResult,
  type ExtensionUpdateState
} from '@/core/extension-update/types'

export function useExtensionUpdate(mode: 'automatic' | 'manual' | 'notice') {
  const [state, setState] = useState<ExtensionUpdateState | null>()
  const [checkStatus, setCheckStatus] = useState<
    ExtensionUpdateCheckResult['status'] | 'checking' | null
  >(null)
  const [applyStatus, setApplyStatus] = useState<ExtensionUpdateApplyResult['status'] | null>(null)
  const manual = __EXTENSION_UPDATES_ENABLED__ && mode === 'manual'

  useEffect(() => {
    const installedVersion = chrome.runtime.getManifest().version
    let active = true

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') return
      const change = changes[EXTENSION_UPDATE_STORAGE_KEY]
      if (!change || !active) return
      setState(parseExtensionUpdateState(change.newValue, installedVersion))
    }

    chrome.storage.onChanged.addListener(handleStorageChanged)

    chrome.storage.local
      .get(EXTENSION_UPDATE_STORAGE_KEY)
      .then(stored =>
        parseExtensionUpdateState(stored[EXTENSION_UPDATE_STORAGE_KEY], installedVersion)
      )
      .catch(error => {
        console.warn('[Update] Failed to read extension update state:', error)
        return null
      })
      .then(initial => {
        if (active) setState(current => (current === undefined ? initial : current))
      })

    return () => {
      active = false
      chrome.storage.onChanged.removeListener(handleStorageChanged)
    }
  }, [])

  useEffect(() => {
    if (!__EXTENSION_UPDATES_ENABLED__ || mode !== 'automatic') return
    void chrome.runtime
      .sendMessage({ type: 'REFRESH_EXTENSION_UPDATE' } satisfies ExtensionUpdateMessage)
      .catch(error => {
        console.warn('[Update] Failed to request update notice refresh:', error)
      })
  }, [mode])

  const checkUpdate = useCallback(async () => {
    if (!manual || state !== null || checkStatus === 'checking') return
    setApplyStatus(null)
    setCheckStatus('checking')
    try {
      const result: ExtensionUpdateCheckResult = await chrome.runtime.sendMessage({
        type: 'CHECK_EXTENSION_UPDATE'
      } satisfies ExtensionUpdateMessage)
      setCheckStatus(result.status)
    } catch {
      setCheckStatus('failed')
    }
  }, [manual, state, checkStatus])

  useEffect(() => {
    if (manual && state === null && checkStatus === null) void checkUpdate()
  }, [manual, state, checkStatus, checkUpdate])

  const isSubmitting = applyStatus === 'restarting'
  const applyUpdate = async () => {
    if (!__EXTENSION_UPDATES_ENABLED__ || !state || isSubmitting) return
    setApplyStatus('restarting')
    try {
      const result: ExtensionUpdateApplyResult = await chrome.runtime.sendMessage({
        type: 'APPLY_EXTENSION_UPDATE',
        version: state.version
      } satisfies ExtensionUpdateMessage)
      setApplyStatus(result.status)
    } catch {
      setApplyStatus('failed')
    }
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
