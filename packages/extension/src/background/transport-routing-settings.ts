import {
  isTransportSession,
  type TransportRouteGroup,
  type TransportRouting,
  type TransportSession
} from '@/core/transport/protocol'
import {
  writeTransportPrivateBroadcastEnabled,
  writeTransportProvider,
  writeTransportRouteGroup
} from '@/core/transport/preferences'
import { SerialTaskQueue } from '@/lib/async-utils'
import { bytesToHex } from '@/lib/bytes'

interface TransportRoutingSettingsOptions {
  /**
   * Brings the Worker's ZeroIndexer send timeout in line with the saved choice. It waits for
   * the wallet's running operation, which may be a sync batch, so no reply waits for it.
   */
  applySendTimeout(): Promise<unknown>
  /** Starts building the tunnel, so the first routed requests do not wait for it. */
  openTunnel(): Promise<unknown>
  closeTunnel(): Promise<unknown>
}

/**
 * Saves the user's private routing choices for the settings page. A saved choice already applies
 * to the next request, since every request reads it again; the Worker's send timeout follows
 * in the background.
 */
export function createTransportRoutingSettings(options: TransportRoutingSettingsOptions) {
  const sessions = new SerialTaskQueue()
  let applying = false
  let savedSinceApplyStarted = false

  // One update runs at a time; a save that lands while it runs is covered by one more run.
  function scheduleSendTimeout(): void {
    if (applying) {
      savedSinceApplyStarted = true
      return
    }
    applying = true
    void (async () => {
      do {
        savedSinceApplyStarted = false
        await options.applySendTimeout().catch(() => undefined)
      } while (savedSinceApplyStarted)
      applying = false
    })()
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
      const routing = await writeTransportPrivateBroadcastEnabled(enabled)
      scheduleSendTimeout()
      void (enabled ? options.openTunnel() : options.closeTunnel()).catch(() => undefined)
      return routing
    },
    async setGroup(group: TransportRouteGroup, routed: boolean): Promise<TransportRouting> {
      const routing = await writeTransportRouteGroup(group, routed)
      if (group === 'broadcast') scheduleSendTimeout()
      return routing
    }
  }
}
