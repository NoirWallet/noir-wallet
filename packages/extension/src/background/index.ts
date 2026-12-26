import '@/lib/buffer-polyfill'
import { backgroundState, runtimeNetworkReady } from './bootstrap/runtime-state'
import {
  mountAutoLockCoordinator,
  mountBackgroundServices,
  mountNetworkBackgroundServices,
  mountTransportRoutingSettings,
  mountWalletCleanupCoordinator,
  observeBackgroundTransactionCommits,
  registerAccountContextInvalidators
} from './bootstrap/compose'
import { startBackgroundRuntime } from './bootstrap/startup'
import { registerLifecycleListeners } from './bootstrap/lifecycle-listeners'
import { registerRuntimeMessageRouter } from './messaging/router'
import { refreshManagedBroadcastNodes } from './settings/zero-indexer-runtime'
import { BALANCE_SYNC_ALARM } from './bootstrap/context'
import { registerIncognitoDeviceTabLifecycle } from './hardware/incognito-device'
import { setDismissedInlineSigningCanceller } from './dapp/dapp-handler'
import { initializeExtensionUpdates } from './surface/extension-update'
import { zcashTxMonitor } from './chains/zcash/zcash-tx-monitor'
import { appendDiagnosticLog, logger } from '@/lib/logger'
import { parseChainId } from '@/core/chains/registry'
import { forwardTransportPrivateFetchToOffscreen } from '@/core/worker/client'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { setTransportPrivateFetchRelay } from '@/core/transport/private-fetch-relay'
import { credentialLifecycle } from './wallet/credential-lifecycle'
import { credentialSession } from './wallet/credential-session'
import {
  configureLedgerSigningCoordinator,
  registerLedgerSigningTabLifecycle,
  cancelLedgerSigningForHost
} from './hardware/ledger-signing-coordinator'
import { registerKeystoneEvmSigningTabLifecycle } from './hardware/keystone-evm-message-signing'

// Background txid lookups reach the offscreen tunnel directly instead of messaging themselves.
if (PRIVATE_TRANSPORT.available)
  setTransportPrivateFetchRelay(forwardTransportPrivateFetchToOffscreen)

mountBackgroundServices()
observeBackgroundTransactionCommits()
mountNetworkBackgroundServices()
registerAccountContextInvalidators()
mountAutoLockCoordinator()

export { zcashTxMonitor }
export { BALANCE_SYNC_ALARM }

if (__EXTENSION_UPDATES_ENABLED__) {
  initializeExtensionUpdates()
}

logger.configureDiagnostics(appendDiagnosticLog)
configureLedgerSigningCoordinator(async scope => {
  if (backgroundState.networkRestartRequired || !(await credentialSession.hasUnlockSession()))
    throw new Error('Wallet is locked or restarting')
  const namespace = parseChainId(scope.chainId).namespace
  const family =
    namespace === 'eip155'
      ? 'evm'
      : namespace === 'solana'
        ? 'solana'
        : namespace === 'near'
          ? 'near'
          : namespace === 'bip122'
            ? 'bitcoin'
            : null
  if (!family) throw new Error('Unsupported Ledger chain')
  await credentialLifecycle.assertActiveAccountSupportsChain(
    scope.keyDomainId,
    scope.accountId,
    family
  )
})
registerLedgerSigningTabLifecycle()
setDismissedInlineSigningCanceller(host => {
  void cancelLedgerSigningForHost(host)
})
registerKeystoneEvmSigningTabLifecycle()
registerIncognitoDeviceTabLifecycle()

logger.info(`Background service worker started version=${__APP_VERSION__} build=${__BUILD_TIME__}`)

startBackgroundRuntime()

registerLifecycleListeners()

// Don't initialize dappHandler here - wait until wallet unlocked

mountWalletCleanupCoordinator()

void runtimeNetworkReady.then(() => refreshManagedBroadcastNodes()).catch(() => {})

mountTransportRoutingSettings()

registerRuntimeMessageRouter()
