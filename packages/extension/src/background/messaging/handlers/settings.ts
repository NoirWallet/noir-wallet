import { backgroundServices } from '../../bootstrap/services'
import {
  applyChainEndpointSettings,
  updateChainEndpointSettings
} from '../../bootstrap/multichain-runtime'
import {
  applyLatestZeroIndexerRuntime,
  enqueueZeroIndexerUpdate,
  getTransportPrewarmOrigins,
  getWorkerBroadcastOptions
} from '../../settings/zero-indexer-runtime'
import { chainEndpointSettingsCoordinator } from '../../bootstrap/context'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { waitForHydration } from '@/store/wallet-store'
import { syncScheduler } from '../../sync/sync-scheduler'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { readTransportRouting } from '@/core/transport/preferences'
import {
  TRANSPORT_TUNNEL_STATUS_STORAGE_KEY,
  parseTransportTunnelStatus
} from '@/core/transport/tunnel-status'
import {
  addCustomZeroIndexerNode,
  getZeroIndexerNodeStatus,
  removeCustomZeroIndexerNode,
  selectZeroIndexerNode
} from '../../settings/zero-indexer-node-settings'
import {
  readZeroIndexerEnabled,
  writeZeroIndexerEnabled
} from '@/infrastructure/chains/zero-indexer-preferences'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { accountContextTransition } from '../../account/account-context-transition'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGetZeroIndexerOptions: RuntimeHandler = (message, sender, sendResponse) => {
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
  void getWorkerBroadcastOptions()
    .then(options => sendResponse({ success: true, options }))
    .catch(() =>
      sendResponse({ success: false, error: 'Could not load privacy broadcast configuration' })
    )
  return true
}

const handleGetZeroIndexerEnabled: RuntimeHandler = (_message, _sender, sendResponse) => {
  void readZeroIndexerEnabled()
    .then(enabled => sendResponse({ success: true, enabled }))
    .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
  return true
}

const handleSetZeroIndexerEnabled: RuntimeHandler = (message, _sender, sendResponse) => {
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
}

const handleGetTransportPrivateBroadcastEnabled: RuntimeHandler = (
  _message,
  _sender,
  sendResponse
) => {
  void readTransportRouting()
    .then(routing => sendResponse({ success: true, ...routing }))
    .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
  return true
}

function respondWithTransportSave(
  sendResponse: (response?: unknown) => void,
  save: () => Promise<object>
) {
  void save().then(
    routing => sendResponse({ success: true, ...routing }),
    error =>
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Could not save privacy preference'
      })
  )
}

const handleSetTransportProvider: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithTransportSave(sendResponse, async () => {
    if (!PRIVATE_TRANSPORT.available) throw new Error('Private transport unavailable')
    return backgroundServices.transportRoutingSettings.setProvider(message.providerId)
  })
  return true
}

const handleSetTransportRouteGroup: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithTransportSave(sendResponse, async () => {
    if (!PRIVATE_TRANSPORT.available) throw new Error('Private transport unavailable')
    return backgroundServices.transportRoutingSettings.setGroup(message.group, message.enabled)
  })
  return true
}

const handleSetTransportPrivateBroadcastEnabled: RuntimeHandler = (
  message,
  _sender,
  sendResponse
) => {
  respondWithTransportSave(sendResponse, async () => {
    if (!PRIVATE_TRANSPORT.available) throw new Error('Private transport unavailable')
    return backgroundServices.transportRoutingSettings.setEnabled(message.enabled)
  })
  return true
}

const handleGetTransportSession: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundServices.transportRoutingSettings
    .getSession(message.providerId, message.reset)
    .then(
      session => sendResponse(session),
      () => sendResponse({ success: false })
    )
  return true
}

const handleGetTransportPrewarmOrigins: RuntimeHandler = (_message, _sender, sendResponse) => {
  void getTransportPrewarmOrigins()
    .then(origins => sendResponse({ success: true, origins }))
    .catch(() => sendResponse({ success: false }))
  return true
}

const handleTransportTunnelStatus: RuntimeHandler = (message, _sender, _sendResponse) => {
  if (!PRIVATE_TRANSPORT.available) return false
  // The wallet's pages read the tunnel's latest report from session storage.
  void chrome.storage.session
    .set({ [TRANSPORT_TUNNEL_STATUS_STORAGE_KEY]: parseTransportTunnelStatus(message) })
    .catch(() => undefined)
  return false
}

const handleGetZeroIndexerNodeStatus: RuntimeHandler = (message, _sender, sendResponse) => {
  if (message.refresh !== undefined && typeof message.refresh !== 'boolean') {
    sendResponse({ success: false, error: 'Invalid node refresh request' })
    return true
  }
  void getZeroIndexerNodeStatus(message.refresh === true)
    .then(async status => {
      const warning = message.refresh
        ? await enqueueZeroIndexerUpdate(applyLatestZeroIndexerRuntime)
        : undefined
      sendResponse({ success: true, status, ...(warning ? { warning } : {}) })
    })
    .catch(() => sendResponse({ success: false, error: 'Could not load broadcast nodes' }))
  return true
}

function respondWithZeroIndexerNodeUpdate(
  sendResponse: (response?: unknown) => void,
  update: () => Promise<unknown>
) {
  void enqueueZeroIndexerUpdate(async () => {
    const status = await update()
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
}

const handleSelectZeroIndexerNode: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithZeroIndexerNodeUpdate(sendResponse, () => selectZeroIndexerNode(message.endpointId))
  return true
}

const handleAddCustomZeroIndexerNode: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithZeroIndexerNodeUpdate(sendResponse, () =>
    addCustomZeroIndexerNode(message.label, message.url)
  )
  return true
}

const handleRemoveCustomZeroIndexerNode: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithZeroIndexerNodeUpdate(sendResponse, () =>
    removeCustomZeroIndexerNode(message.endpointId)
  )
  return true
}

const handleGetChainEndpointSettings: RuntimeHandler = (_message, _sender, sendResponse) => {
  void chainEndpointSettingsCoordinator
    .read()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'Chain endpoint settings are unavailable' }))
  return true
}

const handleApplyChainEndpointSettings: RuntimeHandler = (message, _sender, sendResponse) => {
  void applyChainEndpointSettings(message.settings, message.expectedSettings)
    .then(result => {
      sendResponse({ result })
    })
    .catch(error => {
      sendResponse({
        error:
          error instanceof Error && error.message.length <= 256
            ? error.message
            : 'Chain endpoint settings could not be applied'
      })
    })
  return true
}

function respondWithCustomEvmNetworkUpdate(
  sendResponse: (response?: unknown) => void,
  update: () => Promise<Awaited<ReturnType<typeof chainEndpointSettingsCoordinator.read>>>
) {
  void updateChainEndpointSettings(update)
    .then(result => sendResponse({ result }))
    .catch(error =>
      sendResponse({
        error:
          error instanceof Error && error.message.length <= 256
            ? error.message
            : 'Network settings could not be saved'
      })
    )
}

const handleSaveCustomEvmNetwork: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithCustomEvmNetworkUpdate(sendResponse, () =>
    chainEndpointSettingsCoordinator.saveCustomEvmNetwork(message.network, message.expectedNetwork)
  )
  return true
}

const handleRemoveCustomEvmNetwork: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithCustomEvmNetworkUpdate(sendResponse, () =>
    chainEndpointSettingsCoordinator.removeCustomEvmNetwork(message.network)
  )
  return true
}

const handleSelectActiveEvmChain: RuntimeHandler = (message, _sender, sendResponse) => {
  respondWithCustomEvmNetworkUpdate(sendResponse, () =>
    chainEndpointSettingsCoordinator.selectActiveEvmChain(message.chainId as string)
  )
  return true
}

const handleRpcEndpointChanged: RuntimeHandler = (_message, _sender, sendResponse) => {
  waitForHydration()
    .then(() =>
      accountContextTransition.runActiveOperation(() =>
        backgroundZcashWalletRuntime.applyRpcEndpointChange()
      )
    )
    .then(() => {
      syncScheduler.onRequestSync()
      sendResponse({ success: true })
    })
    .catch(error => sendResponse({ error: error.message }))
  return true
}

export const settingsHandlers: RuntimeHandlerMap = {
  GET_ZERO_INDEXER_OPTIONS: handleGetZeroIndexerOptions,
  GET_ZERO_INDEXER_ENABLED: handleGetZeroIndexerEnabled,
  SET_ZERO_INDEXER_ENABLED: handleSetZeroIndexerEnabled,
  GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: handleGetTransportPrivateBroadcastEnabled,
  SET_TRANSPORT_PROVIDER: handleSetTransportProvider,
  SET_TRANSPORT_ROUTE_GROUP: handleSetTransportRouteGroup,
  SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: handleSetTransportPrivateBroadcastEnabled,
  GET_TRANSPORT_SESSION: handleGetTransportSession,
  GET_TRANSPORT_PREWARM_ORIGINS: handleGetTransportPrewarmOrigins,
  TRANSPORT_TUNNEL_STATUS: handleTransportTunnelStatus,
  GET_ZERO_INDEXER_NODE_STATUS: handleGetZeroIndexerNodeStatus,
  SELECT_ZERO_INDEXER_NODE: handleSelectZeroIndexerNode,
  ADD_CUSTOM_ZERO_INDEXER_NODE: handleAddCustomZeroIndexerNode,
  REMOVE_CUSTOM_ZERO_INDEXER_NODE: handleRemoveCustomZeroIndexerNode,
  GET_CHAIN_ENDPOINT_SETTINGS: handleGetChainEndpointSettings,
  APPLY_CHAIN_ENDPOINT_SETTINGS: handleApplyChainEndpointSettings,
  SAVE_CUSTOM_EVM_NETWORK: handleSaveCustomEvmNetwork,
  REMOVE_CUSTOM_EVM_NETWORK: handleRemoveCustomEvmNetwork,
  SELECT_ACTIVE_EVM_CHAIN: handleSelectActiveEvmChain,
  RPC_ENDPOINT_CHANGED: handleRpcEndpointChanged
}
