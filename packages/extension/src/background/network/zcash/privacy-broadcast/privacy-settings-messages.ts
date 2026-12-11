import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  readZeroIndexerEnabled,
  writeZeroIndexerEnabled
} from '@/infrastructure/chains/zero-indexer-preferences'
import {
  getZeroIndexerBroadcastOptions,
  getZeroIndexerNodeStatus,
  selectZeroIndexerNode,
  addCustomZeroIndexerNode,
  removeCustomZeroIndexerNode
} from './zero-indexer-node-settings'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { isNymRouteGroup } from '@/core/nym/private-broadcast-protocol'
import {
  NYM_TUNNEL_STATUS_STORAGE_KEY,
  parseNymTunnelStatus,
  NYM_TUNNEL_STATUS_ACTION,
  NYM_TUNNEL_STATUS_TYPE
} from '@/core/nym/tunnel-status'
import type { MessageHandlers, MessageHandler } from '../../../message-dispatch'
import type { createBackgroundPrivacyRuntime } from './background-privacy-runtime'
import type { createNymRoutingSettings } from './nym-routing-settings'

type Dependencies = Pick<
  ReturnType<typeof createBackgroundPrivacyRuntime>,
  'applyLatestZeroIndexerRuntime' | 'enqueueZeroIndexerUpdate' | 'getNymPrewarmOrigins'
> & { nymRoutingSettings: ReturnType<typeof createNymRoutingSettings> }

export function createPrivacySettingsHandlers({
  applyLatestZeroIndexerRuntime,
  enqueueZeroIndexerUpdate,
  getNymPrewarmOrigins,
  nymRoutingSettings
}: Dependencies) {
  const handleSelectZeroIndexerNode: MessageHandler = (message, _sender, sendResponse) => {
    void enqueueZeroIndexerUpdate(async () => {
      const status =
        message.action === 'select-node'
          ? await selectZeroIndexerNode(message.endpointId)
          : message.action === 'add-node'
            ? await addCustomZeroIndexerNode(message.label, message.url)
            : await removeCustomZeroIndexerNode(message.endpointId)
      const warning = await applyLatestZeroIndexerRuntime()
      return { status, warning }
    })
      .then(({ status, warning }) => {
        sendResponse({ success: true, status, ...(warning ? { warning } : {}) })
      })
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Could not update broadcast nodes'
        })
      )
    return true
  }
  return {
    'network/privacy|options|'(message, sender, sendResponse) {
      if (
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document' ||
        (message.network !== 'mainnet' && message.network !== 'testnet')
      ) {
        sendResponse({ success: false, error: 'Invalid privacy broadcast network' })
        return true
      }
      if (message.network !== DEFAULT_NETWORK) {
        sendResponse({ success: true, options: null })
        return true
      }
      void readZeroIndexerEnabled()
        .then(enabled => getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled))
        .then(options => sendResponse({ success: true, options }))
        .catch(() =>
          sendResponse({ success: false, error: 'Could not load privacy broadcast configuration' })
        )
      return true
    },
    'network/privacy|enabled|'(_message, _sender, sendResponse) {
      void readZeroIndexerEnabled()
        .then(enabled => sendResponse({ success: true, enabled }))
        .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
      return true
    },
    'network/privacy|set-enabled|'(message, _sender, sendResponse) {
      if (typeof message.enabled !== 'boolean') {
        sendResponse({ success: false, error: 'Invalid privacy broadcast preference' })
        return true
      }
      void enqueueZeroIndexerUpdate(async () => {
        await writeZeroIndexerEnabled(message.enabled)
        const warning = await applyLatestZeroIndexerRuntime()
        return { enabled: message.enabled, warning }
      })
        .then(({ enabled, warning }) => {
          sendResponse({ success: true, enabled, ...(warning ? { warning } : {}) })
        })
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Could not save privacy preference'
          })
        )
      return true
    },
    'network/privacy|nym-enabled|'(_message, _sender, sendResponse) {
      void readNymRouting()
        .then(routing => sendResponse({ success: true, ...routing }))
        .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
      return true
    },
    'network/privacy|nym-route|'(message, _sender, sendResponse) {
      const { group, enabled } = message
      if (
        !NYM_PRIVATE_BROADCAST.available ||
        !isNymRouteGroup(group) ||
        typeof enabled !== 'boolean'
      ) {
        sendResponse({ success: false, error: 'Invalid Nym route group' })
        return true
      }
      void nymRoutingSettings.setGroup(group, enabled).then(
        routing => sendResponse({ success: true, ...routing }),
        error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Could not save privacy preference'
          })
      )
      return true
    },
    'network/privacy|set-nym|'(message, _sender, sendResponse) {
      if (!NYM_PRIVATE_BROADCAST.available || typeof message.enabled !== 'boolean') {
        sendResponse({ success: false, error: 'Invalid privacy broadcast preference' })
        return true
      }
      void nymRoutingSettings.setEnabled(message.enabled).then(
        routing => sendResponse({ success: true, ...routing }),
        error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Could not save privacy preference'
          })
      )
      return true
    },
    'network/privacy|prewarm|'(_message, _sender, sendResponse) {
      void getNymPrewarmOrigins()
        .then(origins => sendResponse({ success: true, origins }))
        .catch(() => sendResponse({ success: false }))
      return true
    },
    [`${NYM_TUNNEL_STATUS_TYPE}|${NYM_TUNNEL_STATUS_ACTION}|`](message, _sender, _sendResponse) {
      // The wallet's pages read the tunnel's latest report from session storage.
      void chrome.storage.session
        .set({ [NYM_TUNNEL_STATUS_STORAGE_KEY]: parseNymTunnelStatus(message) })
        .catch(() => undefined)
      return false
    },
    'network/privacy|node-status|'(message, _sender, sendResponse) {
      if (message.refresh !== undefined && typeof message.refresh !== 'boolean') {
        sendResponse({ success: false, error: 'Invalid node refresh request' })
        return true
      }
      void getZeroIndexerNodeStatus(message.refresh === true)
        .then(status => sendResponse({ success: true, status }))
        .catch(() => sendResponse({ success: false, error: 'Could not load broadcast nodes' }))
      return true
    },
    'network/privacy|select-node|': handleSelectZeroIndexerNode,
    'network/privacy|add-node|': handleSelectZeroIndexerNode,
    'network/privacy|remove-node|': handleSelectZeroIndexerNode
  } satisfies MessageHandlers
}
