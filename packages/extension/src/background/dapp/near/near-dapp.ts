import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { parseNearAccountId } from '@/core/chains/near'
import { dappManager } from '../dapp-runtime'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'

import { accountContextTransition } from '../../account/account-context-transition'
import { backgroundServices } from '../../bootstrap/services'
import { credentialSession } from '../../wallet/credential-session'
import { createNativeDAppAccountAccess } from '../../chains/native/native-dapp-account-access'
import { createNearSigner } from '../../chains/native/native-signing'
import { dappHandler } from '../dapp-handler'
import { BackgroundNativeTransferDAppHandler } from '../native-transfer-dapp-handler'
import { BackgroundNearDAppHandler } from './near-dapp-handler'
import { resolveNearDAppExecutionIdentity } from './near-dapp-identity'
import { loadActiveNearTransferContext } from '../../chains/near/near-transfer'
import type { ActiveNearTransferContext } from '../../chains/near/near-transfer-controller'
import type { DappGasStationEntry } from '../dapp-gas-station-entry'

export function createBackgroundNearDAppHandler(
  endpointSettings?: ChainEndpointSettings
): BackgroundNearDAppHandler {
  const network = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const accountAccess = createNativeDAppAccountAccess(
    network.chainId,
    'near',
    loadActiveNearTransferContext,
    parseNearAccountId
  )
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
    ...accountAccess,
    hasUnlockSession: () => credentialSession.hasUnlockSession(),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    resolveExecutionIdentity: ({ context, reference }) =>
      resolveExecutionIdentity({ context, reference })
  })
  // NEAR has no funded fallback flow, so the Station balance is topped up inside the review.
  // The entry pulls background state this module's import graph must stay free of, so it
  // loads on first use; testnet builds never load it at all.
  let stationEntry: Promise<DappGasStationEntry | undefined> | undefined
  const gasStation = {
    available: (walletSource: unknown) =>
      (stationEntry ??= import('../dapp-gas-station-entry').then(({ createDappGasStationEntry }) =>
        createDappGasStationEntry({ networkMode: DEFAULT_NETWORK, chainId: network.chainId })
      )).then(entry => entry?.available(walletSource) ?? false)
  }
  return new BackgroundNearDAppHandler({
    native,
    network,
    rpc,
    signer,
    gasStation,
    readDAppFundingTask: async intentKey =>
      (await backgroundServices.gasStationFundingCoordinator.getByIntent(intentKey)) ?? null,
    requestApproval: (origin, action, data, options) =>
      dappHandler.requestExternalApproval(
        origin,
        action,
        data,
        options ? { onReviewRefresh: options.onReviewRefresh } : undefined
      ),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    loadAuthorizedAccount: origin => native.loadAuthorizedAccount(origin),
    resolveExecutionIdentity: account => resolveExecutionIdentity(account)
  })
}
