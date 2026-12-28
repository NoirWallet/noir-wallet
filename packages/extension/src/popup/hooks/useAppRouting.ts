import { readNearImportAccountPage } from '@/infrastructure/chains/near/account-choice-session'
import { useState, useRef, useCallback, useEffect } from 'react'
import { useNavigate, useLocation } from '../provider/Router'
import { waitForHydration, rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { isWalletPageActive, watchWalletActivity } from '@/store/wallet-activity'
import { useAccountDataStore } from '@/store/account-data-store'
import { useOnboardingStore } from '@/store/onboarding-store'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { toast } from '@/store/toast-store'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import {
  didCredentialSessionEnd,
  didCredentialSessionStart
} from '@/core/wallet/credential-session-state'
import { sessionEndDestination } from '@/core/wallet/session-end-destination'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { getTransactionToastCopy } from '@/core/transactions/transaction-status-copy'
import { waitForDelayOrAbort, withTimeout } from '@/lib/async-utils'
import { resolveWalletEntryRoute } from '@/lib/wallet-entry'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { namedAccountRecoveryPath } from '@/popup/pages/near/near-named-account-view'
import { readRecoverableNamedAccount } from '@/services/chains/near/near-named-account-client'
import {
  isExtensionPromptOpen,
  isExtensionPromptPath
} from '@/popup/surface/extension-prompt-surface'
import { isPersistentHardwareWalletSurface } from '@/services/hardware/wallet-tab'

/**
 * Custom hook for application routing logic
 * Handles both normal popup windows and dApp-triggered windows
 */
export function useAppRouting() {
  const { replace } = useNavigate()
  const location = useLocation()
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const [isLoading, setIsLoading] = useState(true)
  const hasProjectedWallet = useWalletStore(state => state.wallets.length > 0)
  const [hasCatalogWallet, setHasCatalogWallet] = useState(false)
  const hasAnyWallet = hasProjectedWallet || hasCatalogWallet
  const [initializationFailure, setInitializationFailure] = useState(false)

  const { currentWalletId, currentAccountId } = useWalletStore()
  const { autoLockMs, loadSettings } = useSettingsStore()
  const { getPendingNotifications, markAsNotified } = useAccountDataStore()

  // Detect if this is a dApp-triggered window
  const isDApp = useRef(
    (() => {
      const hash = window.location.hash.slice(1)
      return hash.includes('approval') || hash.includes('from=dapp') || hash.includes('requestId=')
    })()
  )

  // Hardware wallet flows (connect/sign) run in a dedicated full tab and must
  // keep their route across init and unlock redirects
  const isHardwareTab = useRef(window.location.hash.includes('/hardware/'))
  const keepTabRoute =
    isHardwareTab.current || isPersistentHardwareWalletSurface(window.location.search)
  const isActivationDApp = useRef(window.location.hash.includes('from=dapp'))
  const walletEntryRoute = useRef(resolveWalletEntryRoute(window.location.hash))

  const routeToUnlock = useCallback(() => {
    void (async () => {
      try {
        const destinationFor = (
          presence: Awaited<ReturnType<typeof accountNetworksClient.readPresence>>
        ) =>
          sessionEndDestination({
            wiping: presence.wiping,
            hasWallet: presence.hasWallet,
            isDApp: isDApp.current,
            pathname: pathnameRef.current
          })
        const waitUntilSettled = async () => {
          let presence = await accountNetworksClient.readPresence()
          let attempt = 0
          while (destinationFor(presence) === 'wait') {
            await waitForDelayOrAbort(Math.min(50 * 2 ** Math.min(attempt++, 3), 200))
            presence = await accountNetworksClient.readPresence()
          }
          return presence
        }
        const presence = await waitUntilSettled()
        await rehydrateWalletStore()
        const destination = destinationFor(presence)
        if (destination === 'close') {
          window.close()
          return
        }
        if (destination === 'onboarding') {
          replace('/onboarding')
          return
        }
        if (destination === 'stay') return
        const target = `${pathnameRef.current}${location.search || ''}`
        replace(`/unlock?redirect=${encodeURIComponent(target)}`)
      } catch (error) {
        console.error('[useAppRouting] Session routing failed:', error)
      }
    })()
  }, [location.search, replace])

  // Auto-lock handler
  const handleAutoLock = useCallback(
    async (signal?: AbortSignal) => {
      if (!hasAnyWallet) return true
      // Another extension page may still be active (for example a hardware setup
      // tab while the side panel is idle). Only Background can decide whether
      // the shared activity deadline has expired; page timers are wakeups only.
      try {
        const response: unknown = await withTimeout(
          chrome.runtime.sendMessage({ type: 'CHECK_WALLET_AUTO_LOCK' }),
          10_000,
          'Check wallet session'
        )
        if (!response || typeof response !== 'object' || !('active' in response)) return false
        if (typeof response.active !== 'boolean') return false
        if (!response.active && !signal?.aborted) routeToUnlock()
        return true
      } catch {
        // Background's alarm remains responsible for enforcing the deadline.
        return false
      }
    },
    [hasAnyWallet, routeToUnlock]
  )

  useEffect(() => {
    const handleSessionChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionEnd(changes, areaName)) routeToUnlock()
    }
    chrome.storage.onChanged.addListener(handleSessionChange)
    return () => chrome.storage.onChanged.removeListener(handleSessionChange)
  }, [routeToUnlock])

  // Reconcile after navigation/resume too: a restarted Background may invalidate
  // the session while the UI was not observing the descriptor removal.
  useEffect(() => {
    if (
      isLoading ||
      !hasAnyWallet ||
      location.pathname === '/unlock' ||
      location.pathname === '/evm-wallet-choice' ||
      location.pathname === '/update' ||
      location.pathname === '/terms-of-use' ||
      location.pathname.startsWith('/onboarding') ||
      location.pathname === '/add-wallet' ||
      location.pathname === '/import-wallet'
    )
      return
    const controller = new AbortController()
    let checking = false
    const checkSession = async () => {
      if (checking) return
      checking = true
      try {
        let attempt = 0
        while (!controller.signal.aborted) {
          if (await handleAutoLock(controller.signal)) return
          await waitForDelayOrAbort(
            Math.min(500 * 2 ** Math.min(attempt++, 4), 5_000),
            controller.signal
          )
        }
      } finally {
        checking = false
      }
    }
    const onResume = () => {
      if (!document.hidden) void checkSession()
    }
    void checkSession()
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('focus', onResume)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('focus', onResume)
    }
  }, [hasAnyWallet, handleAutoLock, isLoading, location.pathname])

  const refreshEnabled =
    !isLoading &&
    hasAnyWallet &&
    location.pathname !== '/unlock' &&
    !location.pathname.startsWith('/onboarding') &&
    !isDApp.current &&
    !keepTabRoute
  useEffect(() => {
    if (!refreshEnabled) return
    let timer: ReturnType<typeof setInterval> | undefined
    const refresh = () => {
      if (isWalletPageActive()) {
        void chrome.runtime.sendMessage({ type: 'REFRESH_ACTIVE_WALLET' }).catch(() => {})
      }
    }
    const update = () => {
      clearInterval(timer)
      if (!isWalletPageActive()) return
      refresh()
      timer = setInterval(refresh, 5 * 60_000)
    }
    const stop = watchWalletActivity(update)
    update()
    return () => {
      stop()
      clearInterval(timer)
    }
  }, [refreshEnabled, currentWalletId, currentAccountId])

  // Idle detection: lock after autoLockMs of no user interaction while popup is open
  useEffect(() => {
    if (autoLockMs <= 0 || !hasAnyWallet || isLoading || location.pathname === '/unlock') return

    let idleTimer: ReturnType<typeof setTimeout>

    const resetIdleTimer = (recordActivity = true) => {
      clearTimeout(idleTimer)
      if (recordActivity) SecureStorage.saveLastActivityTime().catch(() => {})
      idleTimer = setTimeout(() => {
        handleAutoLock()
      }, autoLockMs)
    }

    const events = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click']
    const recordActivity = () => resetIdleTimer()
    events.forEach(e => document.addEventListener(e, recordActivity, { passive: true }))
    resetIdleTimer(false)

    return () => {
      clearTimeout(idleTimer)
      events.forEach(e => document.removeEventListener(e, recordActivity))
    }
  }, [autoLockMs, hasAnyWallet, handleAutoLock, isLoading, location.pathname])

  // Load settings
  useEffect(() => {
    loadSettings()
  }, [loadSettings])

  // Show transaction notifications
  useEffect(() => {
    const showNotifications = async () => {
      const pendingNotifications = getPendingNotifications()
      for (const tx of pendingNotifications) {
        if (tx.status === 'success' && (await markAsNotified(tx.id, tx.status))) {
          const copy = getTransactionToastCopy('success', tx.amount)
          toast.success(copy.title, copy.message)
        } else if (tx.status === 'failed' && (await markAsNotified(tx.id, tx.status))) {
          const copy = getTransactionToastCopy('failed', tx.amount)
          toast.error(copy.title, copy.message)
        }
      }
    }
    showNotifications()
  }, [getPendingNotifications, markAsNotified])

  // Initialize wallet
  useEffect(() => {
    // CRITICAL: Extract requestId BEFORE navigation
    if (isDApp.current) {
      const hash = window.location.hash.slice(1)
      if (hash.includes('requestId=')) {
        const hashParams = hash.includes('?') ? hash.split('?')[1] : ''
        const searchParams = new URLSearchParams(hashParams)
        const requestId = searchParams.get('requestId')
        if (requestId) {
          const { setDappRequestId } = useOnboardingStore.getState()
          setDappRequestId(requestId)
        }
      }
    }

    // Use unified check for all windows
    checkWalletStatus()
  }, [])

  /**
   * Unified wallet initialization for all window types
   * Handles both normal popup and dApp-triggered windows
   */
  const checkWalletStatus = async () => {
    try {
      await waitForHydration()
      await loadSettings()

      const hasRetainedV1Wallet = useWalletStore.getState().wallets.length > 0
      const hasNativeWallet = hasRetainedV1Wallet ? false : await accountNetworksClient.hasWallet()
      if (hasNativeWallet) await rehydrateWalletStore()
      setHasCatalogWallet(hasNativeWallet)
      if (!hasRetainedV1Wallet && !hasNativeWallet) {
        // Hardware connect tab handles the first-wallet case itself
        // (collects a password during setup)
        if (isHardwareTab.current) {
          return
        }

        // Preserve requestId for dApp flow
        if (isDApp.current) {
          const urlParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
          const requestId = urlParams.get('requestId')
          if (requestId) {
            replace(`/onboarding?requestId=${requestId}`)
            return
          }
        }

        replace('/onboarding')
        return
      }

      // Startup can overlap another page's unlock. Let Background recheck the
      // shared session inside its lock transition instead of locking a stale read.
      const session: unknown = await chrome.runtime.sendMessage({ type: 'CHECK_WALLET_AUTO_LOCK' })
      if (!session || typeof session !== 'object' || !('active' in session)) {
        throw new Error('Unable to check wallet auto-lock')
      }
      const unlockNeeded = session.active !== true

      if (unlockNeeded) {
        // Build redirect URL with current route and parameters
        const currentPath = location.pathname
        const urlParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
        const requestId = urlParams.get('requestId')

        const redirectParams = new URLSearchParams()

        // For dApp windows, redirect back to original route
        if (isDApp.current && currentPath !== '/unlock') {
          redirectParams.set('redirect', isActivationDApp.current ? '/' : currentPath)
          if (requestId) {
            redirectParams.set('requestId', requestId)
          }
        } else if (keepTabRoute && currentPath !== '/unlock') {
          // Hardware tabs must return to their flow (with query, e.g. sign request id)
          redirectParams.set('redirect', `${currentPath}${location.search || ''}`)
        } else {
          redirectParams.set('redirect', walletEntryRoute.current)
        }

        replace(`/unlock?${redirectParams.toString()}`)
        return
      }

      if (hasNativeWallet) {
        const catalog = await accountNetworksClient.getCatalog()
        setHasCatalogWallet((catalog?.accounts.length ?? 0) > 0)
      }
      await zcashWalletRuntimeClient.initialize()

      // Save activity time after successful unlock/init
      // This ensures activity time is updated even if user closes popup immediately
      await SecureStorage.saveLastActivityTime()

      // dApp windows and hardware tabs stay on their route; normal popup goes home.
      // A side panel prompt navigates during this startup work. Do not send it home.
      if (
        !isExtensionPromptOpen() &&
        !isExtensionPromptPath(pathnameRef.current) &&
        (!isDApp.current || isActivationDApp.current) &&
        !keepTabRoute
      ) {
        const entry = walletEntryRoute.current
        const recovered = isDApp.current
          ? null
          : namedAccountRecoveryPath(await readRecoverableNamedAccount(), entry)
        const importPage =
          recovered === null && !isDApp.current && (await readNearImportAccountPage()) !== null
            ? NEAR_NAMED_ACCOUNT_PATH
            : null
        replace(recovered ?? importPage ?? entry)
      }
    } catch (error) {
      console.error('[useAppRouting] Initialization error:', error)
      setInitializationFailure(true)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (
      isLoading ||
      keepTabRoute ||
      location.pathname !== '/onboarding' ||
      (isDApp.current && !isActivationDApp.current)
    ) {
      return
    }

    let cancelled = false
    let running = false
    let rerun = false

    const externalWalletIsReady = async (): Promise<boolean> => {
      await rehydrateWalletStore()
      if (cancelled) return false
      const projected = useWalletStore.getState().wallets.length > 0
      const native = projected ? false : await accountNetworksClient.hasWallet()
      if (cancelled || (!projected && !native)) return false
      const session: unknown = await chrome.runtime.sendMessage({
        type: 'CHECK_WALLET_AUTO_LOCK'
      })
      if (cancelled) return false
      if (!session || typeof session !== 'object' || !('active' in session)) {
        throw new Error('Unable to check wallet auto-lock')
      }
      return session.active === true
    }

    const resumeWelcome = () => {
      if (running) {
        rerun = true
        return
      }
      running = true
      void (async () => {
        try {
          do {
            rerun = false
            if (!(await externalWalletIsReady())) continue
            if (!cancelled) await checkWalletStatus()
            return
          } while (rerun && !cancelled)
        } catch (error) {
          console.error('[useAppRouting] Welcome resume failed:', error)
        } finally {
          running = false
        }
      })()
    }

    const handleAccountContextChanged = (
      message: unknown,
      sender: chrome.runtime.MessageSender
    ) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (
        typeof message !== 'object' ||
        message === null ||
        (message as { type?: unknown }).type !== 'ACCOUNT_CONTEXT_CHANGED'
      ) {
        return
      }
      resumeWelcome()
    }

    const handleSessionStart = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionStart(changes, areaName)) resumeWelcome()
    }

    chrome.runtime.onMessage.addListener(handleAccountContextChanged)
    chrome.storage.onChanged.addListener(handleSessionStart)
    return () => {
      cancelled = true
      chrome.runtime.onMessage.removeListener(handleAccountContextChanged)
      chrome.storage.onChanged.removeListener(handleSessionStart)
    }
  }, [isLoading, keepTabRoute, location.pathname])

  return {
    isLoading,
    initializationFailure
  }
}
