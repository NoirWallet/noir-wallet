import { getZcashChainId } from '@/core/chains/registry'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { accountNotifications } from '../bootstrap/chain-runtime'
import { evmState } from '../chains/evm/runtime-state'
import { nearState } from '../chains/near/runtime-state'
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
    getEvmChainId: async dapp => (await evmState.origins.get(dapp.origin)).getCaip2ChainId(),
    getZcashChainId: () => getZcashChainId(DEFAULT_NETWORK),
    getNearChainId: () => resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId,
    connectEvm: async origin =>
      (await evmState.origins.get(origin)).connectCurrentAccountToDApp(origin),
    connectZcash: origin => dappHandler.connectCurrentAccountToDApp(origin),
    connectNear: async origin => {
      if (!nearState.dapp) throw new Error('NEAR dApp runtime is unavailable')
      await nearState.dapp.connectCurrentAccountToDApp(origin)
    },
    connectSession: (origin, chainIds, account) =>
      dappManager.addCaip25AuthorizedAccount(origin, chainIds, account),
    notifyChainAccountsChanged: async (origin, chainIds) => {
      const evm = await evmState.origins.get(origin)
      if (chainIds.includes(evm.getCaip2ChainId())) {
        await evm.notifyAccountsChanged(origin)
      }
      for (const accounts of accountNotifications) {
        if (chainIds.includes(accounts.chainId())) await accounts.notify(origin)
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
