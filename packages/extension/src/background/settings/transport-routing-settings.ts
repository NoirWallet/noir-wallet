import {
  isTransportSession,
  routesThroughTunnel,
  type TransportRouteGroup,
  type TransportRouting,
  type TransportSession
} from '@/core/transport/protocol'
import {
  readTransportRouting,
  writeTransportPrivateBroadcastEnabled,
  writeTransportProvider,
  writeTransportRouteGroup
} from '@/infrastructure/transport/preferences'
import { SerialTaskQueue } from '@/lib/async-utils'
import { bytesToHex } from '@/lib/bytes'

interface TransportRoutingSettingsOptions {
  /**
   * Brings the Worker's ZeroIndexer send timeout in line with the saved choice. It waits for
   * the wallet's running operation, which may be a sync batch, so no reply waits for it.
   */
  applySendTimeout(): Promise<unknown>
  /**
   * Rebuilds the wallets' node connections. A wallet takes its node limits when it is built,
   * so they follow a choice that starts or stops routing only once the wallet is rebuilt.
   */
  reloadWalletConnections(): Promise<unknown>
  /** Starts building the tunnel, so the first routed requests do not wait for it. */
  openTunnel(): Promise<unknown>
  closeTunnel(): Promise<unknown>
}

/** Runs `apply` one at a time; a save that lands while it runs is covered by one more run. */
function followingSaves(apply: () => Promise<unknown>): () => void {
  let applying = false
  let savedSinceApplyStarted = false
  return () => {
    if (applying) {
      savedSinceApplyStarted = true
      return
    }
    applying = true
    void (async () => {
      do {
        savedSinceApplyStarted = false
        await apply().catch(() => undefined)
      } while (savedSinceApplyStarted)
      applying = false
    })()
  }
}

/**
 * Saves the user's private routing choices for the settings page. A saved choice already applies
 * to the next request, since every request reads it again; the Worker's send timeout and the
 * wallets' node limits follow in the background.
 */
export function createTransportRoutingSettings(options: TransportRoutingSettingsOptions) {
  const sessions = new SerialTaskQueue()
  const saves = new SerialTaskQueue()
  const scheduleSendTimeout = followingSaves(() => options.applySendTimeout())
  const scheduleWalletReload = followingSaves(() => options.reloadWalletConnections())

  /** Saves one choice at a time and has the wallets rebuilt when it starts or stops routing. */
  function save(write: () => Promise<TransportRouting>): Promise<TransportRouting> {
    return saves.run(async () => {
      // A choice that cannot be read is unknown, and the wallets are rebuilt for whatever follows.
      const routed = await readTransportRouting().then(routesThroughTunnel, () => null)
      const routing = await write()
      if (routesThroughTunnel(routing) !== routed) scheduleWalletReload()
      return routing
    })
  }

  return {
    getSession(providerId: string, reset: boolean): Promise<TransportSession> {
      return sessions.run(async () => {
        const key = `transportSession:${providerId}`
        if (!reset) {
          const saved = (await chrome.storage.session.get(key))[key]
          if (isTransportSession(saved)) return saved
        }
        const session = {
          clientId: crypto.randomUUID(),
          storagePassphrase: bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
        }
        await chrome.storage.session.set({ [key]: session })
        return session
      })
    },
    async setProvider(providerId: string): Promise<TransportRouting> {
      const { routing, changed } = await writeTransportProvider(providerId)
      if (changed && routing.enabled) {
        void options
          .closeTunnel()
          .catch(() => undefined)
          .then(options.openTunnel)
          .catch(() => undefined)
      }
      return routing
    },
    async setEnabled(enabled: boolean): Promise<TransportRouting> {
      const routing = await save(() => writeTransportPrivateBroadcastEnabled(enabled))
      scheduleSendTimeout()
      void (enabled ? options.openTunnel() : options.closeTunnel()).catch(() => undefined)
      return routing
    },
    async setGroup(group: TransportRouteGroup, routed: boolean): Promise<TransportRouting> {
      const routing = await save(() => writeTransportRouteGroup(group, routed))
      if (group === 'broadcast') scheduleSendTimeout()
      return routing
    }
  }
}
