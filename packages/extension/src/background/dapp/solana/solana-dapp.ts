import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { dappManager } from '../dapp-runtime'
import {
  createConfiguredSolanaRpcClient,
  parseSolanaPublicKey
} from '@/infrastructure/chains/solana'

import { accountContextTransition } from '../../account/account-context-transition'
import { credentialSession } from '../../wallet/credential-session'
import { createNativeDAppAccountAccess } from '../../chains/native/native-dapp-account-access'
import { createSolanaSigner } from '../../chains/native/native-signing'
import { dappHandler } from '../dapp-handler'
import { BackgroundNativeTransferDAppHandler } from '../native-transfer-dapp-handler'
import { BackgroundSolanaDAppHandler } from './solana-dapp-handler'
import { loadActiveSolanaTransferContext } from '../../chains/solana/solana-transfer'

export function createBackgroundSolanaDAppHandler(
  endpointSettings?: ChainEndpointSettings
): BackgroundSolanaDAppHandler {
  const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const native = new BackgroundNativeTransferDAppHandler({
    providerId: 'solana',
    familyName: 'Solana',
    chainId: network.chainId,
    chainName: network.displayName,
    iconChain: 'solana',
    connectApprovalAction: 'solanaConnect',
    manager: dappManager,
    approval: dappHandler,
    ...createNativeDAppAccountAccess(
      network.chainId,
      'solana',
      loadActiveSolanaTransferContext,
      parseSolanaPublicKey
    ),
    hasUnlockSession: () => credentialSession.hasUnlockSession(),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation)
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
