import '@/lib/buffer-polyfill'
import { backgroundState, runtimeNetworkReady } from './bootstrap/runtime-state'
import {
  mountAutoLockCoordinator,
  mountBackgroundServices,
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
import { forwardTransportPrivateFetchToOffscreen } from '@/infrastructure/worker/client'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { setTransportPrivateFetchRelay } from '@/infrastructure/transport/private-fetch-relay'
import { credentialLifecycle } from './wallet/credential-lifecycle'
import { publishNearIdentityChange } from './chains/near/near-identity-change'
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

credentialLifecycle.bindNearIdentityChangePublisher(publishNearIdentityChange)
mountBackgroundServices()
observeBackgroundTransactionCommits()
registerAccountContextInvalidators()
mountAutoLockCoordinator()

export { zcashTxMonitor }
export { BALANCE_SYNC_ALARM }

if (__EXTENSION_UPDATES_ENABLED__) {
  initializeExtensionUpdates()
}

logger.configureDiagnostics(appendDiagnosticLog)
configureLedgerSigningCoordinator(async (scope, family) => {
  if (backgroundState.networkRestartRequired || !(await credentialSession.hasUnlockSession()))
    throw new Error('Wallet is locked or restarting')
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
