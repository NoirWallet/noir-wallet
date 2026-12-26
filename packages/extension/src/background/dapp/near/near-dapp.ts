import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { parseNearAccountId } from '@/core/chains/near'
import { dappManager } from '@/core/dapp/dapp-manager'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'

import { accountContextTransition } from '../../account/account-context-transition'
import { credentialSession } from '../../wallet/credential-session'
import { createNearSigner } from '../../chains/native/native-signing'
import { dappHandler } from '../dapp-handler'
import { BackgroundNativeTransferDAppHandler } from '../native-transfer-dapp-handler'
import { BackgroundNearDAppHandler } from './near-dapp-handler'
import { resolveNearDAppExecutionIdentity } from './near-dapp-identity'
import { loadActiveNearTransferContext } from '../../chains/near/near-transfer'
import type { ActiveNearTransferContext } from '../../chains/near/near-transfer-controller'
import {
  filterEnabledDAppContext,
  isDAppNetworkEnabled,
  listDAppChainAccounts
} from '../dapp-chain-account-catalog'

export function createBackgroundNearDAppHandler(
  endpointSettings?: ChainEndpointSettings
): BackgroundNearDAppHandler {
  const network = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const storageRepository = new IndexedDbStorageV2Repository()
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const signer = createNearSigner(rpc)
  const resolveExecutionIdentity = (account: {
    readonly context: ActiveNearTransferContext
    readonly reference: { readonly walletId: string; readonly accountId: string }
  }) =>
    resolveNearDAppExecutionIdentity({
      context: account.context,
      reference: account.reference,
      deriveNearPea: (keyDomainId, accountIndex) => signer.deriveNearPea(keyDomainId, accountIndex)
    })
  const native = new BackgroundNativeTransferDAppHandler({
    providerId: 'near',
    familyName: 'NEAR',
    chainId: network.chainId,
    chainName: network.displayName,
    iconChain: 'near',
    connectApprovalAction: 'nearConnect',
    manager: dappManager,
    approval: dappHandler,
    loadActiveContext: async () =>
      filterEnabledDAppContext(
        await loadActiveNearTransferContext(storageRepository, network.chainId),
        'near'
      ),
    listAccounts: () =>
      listDAppChainAccounts({
        repository: storageRepository,
        chainId: network.chainId,
        family: 'near',
        isNetworkEnabled: isDAppNetworkEnabled,
        resolveAddress: ({ chainAccount }) =>
          chainAccount.identity.kind === 'account-identifier'
            ? parseNearAccountId(chainAccount.identity.value)
            : null
      }),
    hasUnlockSession: () => credentialSession.hasUnlockSession(),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    parseAddress: parseNearAccountId,
    resolveExecutionIdentity: ({ context, reference }) =>
      resolveExecutionIdentity({ context, reference })
  })
  return new BackgroundNearDAppHandler({
    native,
    network,
    rpc,
    signer,
    requestApproval: (origin, action, data) =>
      dappHandler.requestExternalApproval(origin, action, data),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    loadAuthorizedAccount: origin => native.loadAuthorizedAccount(origin),
    resolveExecutionIdentity: account => resolveExecutionIdentity(account)
  })
}
