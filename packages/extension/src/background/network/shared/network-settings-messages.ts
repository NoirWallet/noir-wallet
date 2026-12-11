import { runtimeFailure } from '@/background/runtime/response'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { type Network } from '@/types'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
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
        if (message.action === 'save-custom') {
          return chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
            message.network,
            message.expectedNetwork
          )
        }
        if (message.action === 'remove-custom') {
          return chainEndpointSettingsCoordinator.removeCustomEvmNetwork(message.network)
        }
        return chainEndpointSettingsCoordinator.selectActiveEvmChain(message.chainId as string)
      })
      .then(result => sendResponse(result))
      .catch(error =>
        sendResponse(
          runtimeFailure(
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Network settings could not be saved'
          )
        )
      )
    return true
  }
  return {
    'network/settings|mode|'(_message, _sender, sendResponse) {
      sendResponse({ networkMode: DEFAULT_NETWORK, restartRequired: getNetworkRestartRequired() })
      return true
    },
    'network/settings|switch-mode|'(message, _sender, sendResponse) {
      void switchGlobalNetworkMode(message.networkMode as Network)
        .then(result => sendResponse(result))
        .catch(error => {
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Network mode could not be switched'
            )
          )
        })
      return true
    },
    'network/settings|endpoints|'(_message, _sender, sendResponse) {
      void chainEndpointSettingsCoordinator
        .read()
        .then(result => sendResponse(result))
        .catch(() => sendResponse(runtimeFailure('Chain endpoint settings are unavailable')))
      return true
    },
    'network/settings|apply|'(message, _sender, sendResponse) {
      void applyChainEndpointSettings(message.settings, message.expectedSettings)
        .then(result => {
          sendResponse(result)
        })
        .catch(error => {
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Chain endpoint settings could not be applied'
            )
          )
        })
      return true
    },
    'network/settings|save-custom|': updateEvmNetwork,
    'network/settings|remove-custom|': updateEvmNetwork,
    'network/settings|select-chain|': updateEvmNetwork
  } satisfies MessageHandlers
}
