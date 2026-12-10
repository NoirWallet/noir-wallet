import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { type Network } from '@/types'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { BackgroundMultichainRuntime } from './multichain-runtime'
import type { createBackgroundNetworkRuntime } from './background-network-runtime'
import type { ChainEndpointSettingsCoordinator } from './chain-endpoint-settings'

type Dependencies = Pick<
  ReturnType<typeof createBackgroundNetworkRuntime>,
  'applyChainEndpointSettings' | 'switchGlobalNetworkMode'
> & {
  chainEndpointSettingsCoordinator: ChainEndpointSettingsCoordinator
  multichainRuntime: Pick<BackgroundMultichainRuntime, 'updateChainEndpointSettings'>
  getNetworkRestartRequired: () => boolean
}

export function createNetworkSettingsHandlers({
  applyChainEndpointSettings,
  chainEndpointSettingsCoordinator,
  multichainRuntime,
  getNetworkRestartRequired,
  switchGlobalNetworkMode
}: Dependencies) {
  const updateEvmNetwork: MessageHandler = (message, _sender, sendResponse) => {
    void multichainRuntime
      .updateChainEndpointSettings(() => {
        if (message.type === 'SAVE_CUSTOM_EVM_NETWORK') {
          return chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
            message.network,
            message.expectedNetwork
          )
        }
        if (message.type === 'REMOVE_CUSTOM_EVM_NETWORK') {
          return chainEndpointSettingsCoordinator.removeCustomEvmNetwork(message.network)
        }
        return chainEndpointSettingsCoordinator.selectActiveEvmChain(message.chainId as string)
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Network settings could not be saved'
        })
      )
    return true
  }
  return {
    GET_NETWORK_MODE(_message, _sender, sendResponse) {
      sendResponse({
        result: { networkMode: DEFAULT_NETWORK, restartRequired: getNetworkRestartRequired() }
      })
      return true
    },
    SWITCH_NETWORK_MODE(message, _sender, sendResponse) {
      void switchGlobalNetworkMode(message.networkMode as Network)
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Network mode could not be switched'
          })
        })
      return true
    },
    GET_CHAIN_ENDPOINT_SETTINGS(_message, _sender, sendResponse) {
      void chainEndpointSettingsCoordinator
        .read()
        .then(result => sendResponse({ result }))
        .catch(() => sendResponse({ error: 'Chain endpoint settings are unavailable' }))
      return true
    },
    APPLY_CHAIN_ENDPOINT_SETTINGS(message, _sender, sendResponse) {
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
    },
    SAVE_CUSTOM_EVM_NETWORK: updateEvmNetwork,
    REMOVE_CUSTOM_EVM_NETWORK: updateEvmNetwork,
    SELECT_ACTIVE_EVM_CHAIN: updateEvmNetwork
  } satisfies MessageHandlers
}
