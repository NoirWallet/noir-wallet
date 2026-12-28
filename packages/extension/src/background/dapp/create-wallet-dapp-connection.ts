import { getBitcoinChainId, getZcashChainId } from '@/core/chains/registry'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { dappManager, getCurrentTabDAppForWallet } from './dapp-runtime'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '../account/account-context-transition'
import { backgroundState } from '../bootstrap/runtime-state'
import { dappHandler } from './dapp-handler'
import { WalletDAppConnectionCoordinator } from './wallet-dapp-connection'

export function createWalletDAppConnection(): WalletDAppConnectionCoordinator {
  return new WalletDAppConnectionCoordinator({
    getCurrentTabDApp: getCurrentTabDAppForWallet,
    getConnection: origin => dappManager.getConnection(origin),
    loadActiveAccount: () => backgroundState.accountNetworksCoordinator.readActiveAccount(),
    getEvmChainId: async dapp =>
      (await backgroundState.evmDAppOrigins.get(dapp.origin)).getCaip2ChainId(),
    getZcashChainId: () => getZcashChainId(DEFAULT_NETWORK),
    connectEvm: async origin =>
      (await backgroundState.evmDAppOrigins.get(origin)).connectCurrentAccountToDApp(origin),
    connectZcash: origin => dappHandler.connectCurrentAccountToDApp(origin),
    connectSession: (origin, chainIds, account) =>
      dappManager.addCaip25AuthorizedAccount(origin, chainIds, account),
    notifyChainAccountsChanged: async (origin, chainIds) => {
      const evm = await backgroundState.evmDAppOrigins.get(origin)
      if (chainIds.includes(evm.getCaip2ChainId())) {
        await evm.notifyAccountsChanged(origin)
      }
      if (chainIds.includes(getBitcoinChainId(DEFAULT_NETWORK))) {
        await backgroundState.bitcoinDAppHandler.notifyAccountsChanged(origin)
      }
      if (
        backgroundState.solanaDAppHandler &&
        chainIds.includes(resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
      ) {
        await backgroundState.solanaDAppHandler.notifyAccountsChanged(origin)
      }
      if (
        backgroundState.nearDAppHandler &&
        chainIds.includes(resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
      ) {
        await backgroundState.nearDAppHandler.notifyAccountsChanged(origin)
      }
    },
    notifySessionChanged: async origin => {
      await backgroundState.multichainSessionDAppHandler?.notifySessionChanged(origin)
    },
    runActiveOperation: async operation => {
      await rehydrateWalletStore()
      await backgroundState.multichainRuntimeReady
      return accountContextTransition.runActiveOperation(operation)
    }
  })
}
