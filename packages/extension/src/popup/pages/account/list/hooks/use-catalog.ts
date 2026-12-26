import { useCallback, useEffect, useRef, useState } from 'react'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView
} from '@/services/account/account-networks-client'

export function useCatalog() {
  const [loading, setLoading] = useState(true)
  const [networkCatalog, setNetworkCatalog] = useState<AccountNetworksCatalogView | null>(null)
  const [networksLoading, setNetworksLoading] = useState(true)
  const [catalogError, setCatalogError] = useState(false)
  const loadRequest = useRef(0)

  const loadCatalog = useCallback(async () => {
    const request = ++loadRequest.current
    setNetworksLoading(true)
    try {
      const nextCatalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
      if (request !== loadRequest.current) return
      setNetworkCatalog(nextCatalog)
      setCatalogError(false)
    } catch {
      if (request === loadRequest.current) setCatalogError(true)
    } finally {
      if (request === loadRequest.current) {
        setLoading(false)
        setNetworksLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object' || !('type' in message)) return
      if (
        message.type === 'ACCOUNT_CONTEXT_CHANGED' ||
        (message.type === 'SYNC_PROGRESS' && 'isSyncing' in message && message.isSyncing === false)
      ) {
        void loadCatalog()
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    void loadCatalog()
    return () => {
      chrome.runtime.onMessage.removeListener(listener)
      loadRequest.current += 1
    }
  }, [loadCatalog])

  return {
    loading,
    networksLoading,
    catalogError,
    networkCatalog,
    loadCatalog
  }
}
