import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/lib/runtime-network'
import {
  applyZeroIndexerOptionsToActiveWorker,
  closeNymTunnelInOffscreen,
  forwardNymPrivateFetchToOffscreen,
  prewarmNymTunnelInOffscreen
} from '@/core/worker/client'
import { createNymPrewarmTrigger } from '@/core/nym/prewarm'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { setNymPrivateFetchRelay } from '@/core/nym/private-fetch-relay'
import { nymPrewarmOrigins, nymRoutedCategories } from '@/core/nym/private-broadcast-protocol'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { createNymRoutingSettings } from '@/background/network/zcash/privacy-broadcast/nym-routing-settings'
import { NYM_TUNNEL_STATUS_STORAGE_KEY } from '@/core/nym/tunnel-status'
import { getZeroIndexerBroadcastOptions } from '@/background/network/zcash/privacy-broadcast/zero-indexer-node-settings'
import { readZeroIndexerEnabled } from '@/infrastructure/chains/zero-indexer-preferences'
import { SerialTaskQueue } from '@/lib/async-utils'
import { createPrivacySettingsHandlers } from './privacy-settings-messages'
import { createNymPrivateFetchHandlers } from './nym-private-fetch-messages'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'

export function createBackgroundPrivacyRuntime() {
  let zeroIndexerUpdateQueue: import('@/lib/async-utils').SerialTaskQueue
  let nymRoutingSettings: ReturnType<typeof createNymRoutingSettings>
  let prewarmNym!: () => void

  function installRelay() {
    // Background txid lookups reach the offscreen tunnel directly instead of messaging themselves.
    if (NYM_PRIVATE_BROADCAST.available) setNymPrivateFetchRelay(forwardNymPrivateFetchToOffscreen)
  }

  function initializeZeroIndexerUpdateQueue() {
    zeroIndexerUpdateQueue = new SerialTaskQueue()
  }

  function enqueueZeroIndexerUpdate<T>(operation: () => Promise<T>): Promise<T> {
    return zeroIndexerUpdateQueue.run(operation)
  }

  async function applyLatestZeroIndexerRuntime(): Promise<string | undefined> {
    try {
      const enabled = await readZeroIndexerEnabled()
      const options = await getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled)
      await applyZeroIndexerOptionsToActiveWorker(DEFAULT_NETWORK, options)
      return undefined
    } catch {
      return 'Saved. The active wallet will use this setting after it reconnects.'
    }
  }

  function createRoutingSettings() {
    nymRoutingSettings = createNymRoutingSettings({
      applySendTimeout: () => enqueueZeroIndexerUpdate(applyLatestZeroIndexerRuntime),
      openTunnel: async () => prewarmNymTunnelInOffscreen(await getNymPrewarmOrigins()),
      closeTunnel: async () => {
        await closeNymTunnelInOffscreen()
        // With no offscreen document there is nobody left to withdraw the tunnel's last report.
        await chrome.storage.session.remove(NYM_TUNNEL_STATUS_STORAGE_KEY)
      }
    })
    return nymRoutingSettings
  }

  function createNymPrewarm() {
    prewarmNym = createNymPrewarmTrigger({
      now: () => performance.now(),
      minIntervalMs: NYM_PRIVATE_BROADCAST.prewarmIntervalMs,
      loadOrigins: getNymPrewarmOrigins,
      prewarm: prewarmNymTunnelInOffscreen
    })
    return prewarmNym
  }

  function initialize() {
    initializeZeroIndexerUpdateQueue()
    createRoutingSettings()
    createNymPrewarm()
  }

  async function getNymPrewarmOrigins(): Promise<string[]> {
    const routing = await readNymRouting()
    if (!routing.enabled || !Object.values(routing.groups).some(Boolean)) return []
    const routes = nymRoutedCategories(routing)
    const zeroIndexer =
      routes.broadcast || routes.transactionLookup
        ? await readZeroIndexerEnabled()
            .then(enabled => getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled))
            .catch(() => null)
        : null
    return nymPrewarmOrigins([
      ...(zeroIndexer?.urls ?? []),
      getNetworkConfig(DEFAULT_NETWORK).rpcUrl
    ])
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createPrivacySettingsHandlers({
            applyLatestZeroIndexerRuntime,
            enqueueZeroIndexerUpdate,
            getNymPrewarmOrigins,
            nymRoutingSettings
          })
        )
      ],
      handlerValidated: [createNymPrivateFetchHandlers()]
    }
  }

  return {
    applyLatestZeroIndexerRuntime,
    enqueueZeroIndexerUpdate,
    getNymPrewarmOrigins,
    installRelay,
    initialize,
    get prewarmNym() {
      return prewarmNym
    },
    createMessageHandlers
  }
}
