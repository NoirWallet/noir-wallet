import { useTranslation } from '@/i18n'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { BUILD_DEFAULT_NETWORK } from '@/config/networks'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'
import { resolvePersistedNetworkMode, SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { useWalletStore } from '@/store/wallet-store'
import type { ReadyExportViewingKeyScope } from '../utils/scope'

export function useExport(scope: ReadyExportViewingKeyScope) {
  const { t } = useTranslation()
  const [password, setPasswordState] = useState('')
  const [viewingKey, setViewingKey] = useState('')
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [expired, setExpired] = useState(false)
  const active = useRef(false)
  const exportInFlight = useRef(false)
  const { copyToClipboard, copyFailed, showToast } = useCopyToClipboard()
  const { walletId, accountId, network } = scope

  useLayoutEffect(() => {
    active.current = true

    const expire = () => {
      active.current = false
      setPasswordState('')
      setViewingKey('')
      setExpired(true)
    }
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionEnd(changes, areaName)) {
        expire()
        return
      }
      const settings = areaName === 'local' ? changes[SETTINGS_STORAGE_KEY] : undefined
      if (settings) {
        try {
          if (resolvePersistedNetworkMode(settings.newValue, BUILD_DEFAULT_NETWORK) !== network) {
            expire()
          }
        } catch {
          expire()
        }
      }
    }
    chrome.storage.onChanged.addListener(onStorageChange)
    window.addEventListener('pagehide', expire)
    return () => {
      active.current = false
      chrome.storage.onChanged.removeListener(onStorageChange)
      window.removeEventListener('pagehide', expire)
    }
  }, [network])

  const canUseExport = () => active.current && useWalletStore.getState().currentNetwork === network

  const setPassword = (value: string) => {
    setPasswordState(value)
    setError('')
  }

  const reveal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!password || exportInFlight.current || !canUseExport()) return

    exportInFlight.current = true
    setExporting(true)
    setError('')
    setPasswordState('')
    try {
      const result = await zcashWalletRuntimeClient.exportViewingKey(walletId, accountId, password)
      if (canUseExport()) setViewingKey(result)
    } catch (reason) {
      if (canUseExport()) {
        setError(reason instanceof Error ? reason.message : t('account.viewingKeyFailed'))
      }
    } finally {
      exportInFlight.current = false
      if (canUseExport()) setExporting(false)
    }
  }

  const copy = () => {
    if (canUseExport()) {
      void copyToClipboard(viewingKey, undefined, { toastOnSuccess: true })
    }
  }

  return {
    password,
    viewingKey,
    error,
    exporting,
    expired,
    copyFailed,
    showToast,
    setPassword,
    reveal,
    copy
  }
}
