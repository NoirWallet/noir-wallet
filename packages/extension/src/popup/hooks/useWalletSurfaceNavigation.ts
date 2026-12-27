import { useEffect, useRef } from 'react'
import { parseTransactionId } from '@/core/transactions/domain'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { resolveWalletEntryRoute } from '@/lib/wallet-entry'
import { useLocation, useNavigate } from '../provider/Router'

export function useWalletSurfaceNavigation(initialized: boolean): void {
  const { pathname, search } = useLocation()
  const { navigate, replace } = useNavigate()
  const surfaceWindowId = useRef<number | null>(null)
  const ready = initialized && pathname !== '/onboarding'

  useEffect(() => {
    const standalone = resolveWalletEntryRoute(window.location.hash) !== '/'
    if (!ready || (window.location.hash && !standalone)) return
    let active = true
    void Promise.all([chrome.windows.getCurrent(), chrome.tabs.getCurrent()])
      .then(([currentWindow, tab]) => {
        if (!active || currentWindow.id === undefined) return
        if (standalone ? currentWindow.type !== 'popup' : tab !== undefined) return
        surfaceWindowId.current = currentWindow.id
        return chrome.runtime.sendMessage({
          type: 'WALLET_SURFACE_READY',
          sidePanel: isSidePanelSurface(window.location.search),
          windowId: currentWindow.id
        })
      })
      .catch(() => {})
    return () => {
      active = false
      surfaceWindowId.current = null
    }
  }, [ready])

  useEffect(() => {
    if (!ready) return
    const sidePanel = isSidePanelSurface(window.location.search)
    const handleMessage = (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response: boolean) => void
    ) => {
      if (
        !isRuntimeRecord(message) ||
        surfaceWindowId.current === null ||
        message.windowId !== surfaceWindowId.current ||
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker'
      )
        return

      if (message.type === 'OPEN_WALLET_ENTRY' && message.sidePanel === sidePanel) {
        if (typeof message.route !== 'string') return
        const route = resolveWalletEntryRoute(`#${message.route}`)
        if (route === '/') return
        const activity = route.startsWith('/?')
        if (pathname === '/') {
          if (activity) replace(route)
          else navigate(route)
        } else if (pathname === '/unlock' && activity) {
          const redirect = new URLSearchParams(search).get('redirect') ?? '/'
          if (redirect !== '/' && !redirect.startsWith('/?')) return sendResponse(false)
          replace(`/unlock?redirect=${encodeURIComponent(route)}`)
        } else if (`${pathname}${search}` !== route) {
          return sendResponse(false)
        }
        sendResponse(true)
        return
      }
      if (message.type === 'SWAP_APPROVAL_SIGNED' && sidePanel) {
        let transactionId: string
        try {
          transactionId = parseTransactionId(message.transactionId)
        } catch {
          return
        }
        navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
        sendResponse(true)
      }
    }

    chrome.runtime.onMessage.addListener(handleMessage)
    return () => chrome.runtime.onMessage.removeListener(handleMessage)
  }, [ready, navigate, replace, pathname, search])
}
