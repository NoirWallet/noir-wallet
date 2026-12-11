import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { appendDiagnosticLog, logger } from '@/lib/logger'
import { prepareWalletStoreForUse } from '@/store/wallet-store'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { initializeExtensionUpdates } from '@/background/platform/extension-update'
import {
  enqueueExtensionDisplayModeUpdate,
  initializeExtensionDisplayMode
} from '@/background/platform/extension-display-mode'
import { createDisplayModeHandlers } from '@/background/platform/display-mode-messages'
import { diagnosticLogHandlers } from '@/background/platform/diagnostic-log-messages'
import { analyticsHandlers } from '@/background/platform/analytics/messages'
import { createWorkerHandlers } from '@/background/platform/worker-messages'
import { createExtensionUpdate } from '@/background/platform/handlers/update'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { getZcashAccountScopes } from '@/background/network/zcash/zcash-account-scopes'
import {
  ANALYTICS_OUTBOX_ALARM,
  handleAnalyticsAlarm,
  initializeAnalyticsReporting
} from '@/background/platform/analytics/reporter'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'

const LEGACY_EXTENSION_PERMISSIONS = [
  'clipboardRead',
  'windows',
  'tabs',
  'history',
  'webNavigation'
] as const

export function createBackgroundStartupRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps

  function restrictStorageAccess() {
    void Promise.all([
      chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
      chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    ])
      .then(() => context.resolveTrustedStorageAccessReady(true))
      .catch(error => {
        console.error('[Security] Failed to restrict extension storage access:', error)
        context.resolveTrustedStorageAccessReady(false)
      })
  }

  async function removeLegacyExtensionPermissions(): Promise<void> {
    const granted = await chrome.permissions.getAll()
    const obsolete = LEGACY_EXTENSION_PERMISSIONS.filter(permission =>
      granted.permissions?.includes(permission)
    )
    if (obsolete.length === 0) return

    const removed = await chrome.permissions.remove({ permissions: obsolete })
    if (removed) {
      console.log('[Background] Removed legacy extension permissions:', obsolete.join(', '))
    } else {
      console.warn(
        '[Background] Unable to remove legacy extension permissions:',
        obsolete.join(', ')
      )
    }
  }

  function removeObsoletePermissions() {
    removeLegacyExtensionPermissions().catch(error => {
      console.warn('[Background] Failed to remove legacy extension permissions:', error)
    })
  }

  function restoreDisplayMode() {
    enqueueExtensionDisplayModeUpdate(initializeExtensionDisplayMode).catch(error => {
      console.warn('[Background] Failed to restore extension display mode:', error)
    })
  }

  function startMultichain() {
    void context.runtimeNetworkReady
      .then(async () => {
        peers().swap.prepareStartupCaches()
        await prepareWalletStoreForUse()
        await accountContextTransition
          .runActiveOperation(() => credentialLifecycle.reconcileNativeWalletDeletions())
          .catch(error => {
            logger.error(
              '[Wallet] Reimported wallet metadata recovery failed',
              undefined,
              undefined,
              error
            )
          })
        await context.multichainRuntime.scheduleReload()
        peers().swap.prewarmStartupCatalogs()
      })
      .then(() => context.resolveMultichainStartupReady())
      .catch(error => context.rejectMultichainStartupReady(error))
  }

  function reconcileCredentialSession() {
    Promise.all([context.trustedStorageAccessReady, context.runtimeNetworkReady])
      .then(([storageRestricted]) => {
        if (!storageRestricted) return
        return chrome.storage.session
          .get(['session_password', 'session_key_material'])
          .then(legacy => {
            if (
              legacy.session_password !== undefined ||
              legacy.session_key_material !== undefined
            ) {
              return context.walletSessionLifecycle.lock()
            }
            return peers()
              .wallet.autoLock.reconcile()
              .then(() => undefined)
          })
      })
      .catch(error => {
        console.warn('[Background] Initial credential session reconciliation failed:', error)
      })
  }

  function initialize() {
    if (__EXTENSION_UPDATES_ENABLED__) {
      initializeExtensionUpdates()
    }
    logger.configureDiagnostics(appendDiagnosticLog)
    logger.info(
      `Background service worker started version=${__APP_VERSION__} build=${__BUILD_TIME__}`
    )
    restrictStorageAccess()
    removeObsoletePermissions()
    restoreDisplayMode()
    startMultichain()
    void context.trustedStorageAccessReady
      .then(() => initializeAnalyticsReporting())
      .catch(() => {})
  }

  function handleEarlyAlarm(name: string): boolean {
    if (name !== ANALYTICS_OUTBOX_ALARM) return false
    void handleAnalyticsAlarm(name).catch(() => {})
    return true
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    const multichainWorkerRpcMethods = new Set(['multichain.execute', 'multichain.abort'])
    if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__) {
      multichainWorkerRpcMethods.add('multichain.conformance-execute')
      multichainWorkerRpcMethods.add('multichain.conformance-restart')
    }
    const evmSigningConformanceClient = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
      ? new EvmMultichainSigningClient({ credentials: credentialSession })
      : null
    return {
      parsed: [
        publishRuntimeHandlers(createDisplayModeHandlers()),
        publishRuntimeHandlers(diagnosticLogHandlers),
        publishRuntimeHandlers(analyticsHandlers),
        publishRuntimeHandlers(createExtensionUpdate())
      ],
      handlerValidated: [
        publishRuntimeHandlers(
          createWorkerHandlers({
            MULTICHAIN_WORKER_RPC_METHODS: multichainWorkerRpcMethods,
            evmSigningConformanceClient,
            getZcashAccountScopes,
            multichainRuntime: context.multichainRuntime,
            multichainStartupReady: context.multichainStartupReady,
            rheaSwapTransactionMonitor: peers().swap.rheaSwapTransactionMonitor
          })
        )
      ]
    }
  }

  return {
    initialize,
    reconcileCredentialSession,
    handleEarlyAlarm,
    createMessageHandlers
  }
}
