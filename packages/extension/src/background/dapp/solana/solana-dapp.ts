import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { dappManager } from '@/core/dapp/dapp-manager'
import {
  createConfiguredSolanaRpcClient,
  parseSolanaPublicKey
} from '@/infrastructure/chains/solana'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'

import { accountContextTransition } from '../../account/account-context-transition'
import { credentialSession } from '../../wallet/credential-session'
import { createSolanaSigner } from '../../chains/native/native-signing'
import { dappHandler } from '../dapp-handler'
import { BackgroundNativeTransferDAppHandler } from '../native-transfer-dapp-handler'
import { BackgroundSolanaDAppHandler } from './solana-dapp-handler'
import { loadActiveSolanaTransferContext } from '../../chains/solana/solana-transfer'
import {
  filterEnabledDAppContext,
  isDAppNetworkEnabled,
  listDAppChainAccounts
} from '../dapp-chain-account-catalog'

export function createBackgroundSolanaDAppHandler(
  endpointSettings?: ChainEndpointSettings
): BackgroundSolanaDAppHandler {
  const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const storageRepository = new IndexedDbStorageV2Repository()
  const native = new BackgroundNativeTransferDAppHandler({
    providerId: 'solana',
    familyName: 'Solana',
    chainId: network.chainId,
    chainName: network.displayName,
    iconChain: 'solana',
    connectApprovalAction: 'solanaConnect',
    manager: dappManager,
    approval: dappHandler,
    loadActiveContext: async () =>
      filterEnabledDAppContext(
        await loadActiveSolanaTransferContext(storageRepository, network.chainId),
        'solana'
      ),
    listAccounts: () =>
      listDAppChainAccounts({
        repository: storageRepository,
        chainId: network.chainId,
        family: 'solana',
        isNetworkEnabled: isDAppNetworkEnabled,
        resolveAddress: ({ chainAccount }) =>
          chainAccount.identity.kind === 'account-identifier'
            ? parseSolanaPublicKey(chainAccount.identity.value)
            : null
      }),
    hasUnlockSession: () => credentialSession.hasUnlockSession(),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    parseAddress: parseSolanaPublicKey
  })
  const rpc = createConfiguredSolanaRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  return new BackgroundSolanaDAppHandler({
    native,
    network,
    signer: createSolanaSigner(rpc),
    rpc,
    requestApproval: (origin, action, data) =>
      dappHandler.requestExternalApproval(origin, action, data),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    loadAuthorizedAccount: origin => native.loadAuthorizedAccount(origin)
  })
}
