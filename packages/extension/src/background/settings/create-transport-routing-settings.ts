import {
  closeTransportTunnelInOffscreen,
  prewarmTransportTunnelInOffscreen
} from '@/infrastructure/worker/client'
import { TRANSPORT_TUNNEL_STATUS_STORAGE_KEY } from '@/core/transport/tunnel-status'
import { waitForHydration } from '@/store/wallet-store'
import { accountContextTransition } from '../account/account-context-transition'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { syncScheduler } from '../sync/sync-scheduler'
import {
  applyLatestZeroIndexerRuntime,
  enqueueZeroIndexerUpdate,
  getTransportPrewarmOrigins
} from './zero-indexer-runtime'
import { createTransportRoutingSettings } from './transport-routing-settings'

export function createBackgroundTransportRoutingSettings() {
  return createTransportRoutingSettings({
    applySendTimeout: () => enqueueZeroIndexerUpdate(applyLatestZeroIndexerRuntime),
    reloadWalletConnections: async () => {
      if (backgroundState.networkRestartRequired) return
      await waitForHydration()
      await accountContextTransition.runActiveOperation(() =>
        backgroundZcashWalletRuntime.reloadZcashRpcConnections('routing_switch')
      )
      syncScheduler.onRequestSync()
    },
    openTunnel: async () => prewarmTransportTunnelInOffscreen(await getTransportPrewarmOrigins()),
    closeTunnel: async () => {
      await closeTransportTunnelInOffscreen()
      // With no offscreen document there is nobody left to withdraw the tunnel's last report.
      await chrome.storage.session.remove(TRANSPORT_TUNNEL_STATUS_STORAGE_KEY)
    }
  })
}
