import { nearAccessKeys } from '@/infrastructure/chains/near/access-keys/storage'
import { readStoredNearImplicitAddress, resolveNearTransferSigner } from '@/core/chains/near'
import { parseAccountIndex } from '@/core/accounts/domain/account'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ChromeSessionNearPendingTransferStore,
  createConfiguredNearRpcClient
} from '@/infrastructure/chains/near'
import { NearTransferOrchestrator } from '@/services/chains/near/near-transfer-orchestrator'
import {
  nearSigningAccountIndex,
  type NearMultichainSigningClient
} from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  repairLedgerNamedNearImplicitAddresses,
  storageNeedsLedgerNamedNearImplicitRepair
} from '@/infrastructure/keyring/ledger-hardware-provisioning-coordinator'

import { credentialSession } from '../../wallet/credential-session'
import {
  readActiveNativeAccount,
  type NativeAccountRepository
} from '../native/active-native-account'
import { createNearSigner } from '../native/native-signing'
import { NEAR_TRANSACTION_MONITOR_ALARM } from '../native/native-transaction-monitor'
import {
  isSelectedTransferScope,
  requireSelectedTransferNetwork
} from '../../account/transfer-account-network-selection'
import {
  BackgroundNearTransferController,
  type ActiveNearTransferContext
} from './near-transfer-controller'

async function repairUnlockedLedgerNamedNearImplicitAddresses(
  repository: NativeAccountRepository
): Promise<void> {
  if (!globalThis.chrome?.storage?.session) return
  if (!(await credentialSession.hasUnlockSession())) return
  const snapshot = await readActiveStorageV2Snapshot(repository)
  if (!snapshot || !storageNeedsLedgerNamedNearImplicitRepair(snapshot)) return
  await repairLedgerNamedNearImplicitAddresses({
    storageRepository: new IndexedDbStorageV2Repository(),
    credentialRepository: new IndexedDbCredentialRepository(),
    password: await credentialSession.getProvisioningPassword()
  })
}

export async function loadActiveNearTransferContext(
  repository: NativeAccountRepository,
  chainId: string
): Promise<ActiveNearTransferContext | null> {
  await repairUnlockedLedgerNamedNearImplicitAddresses(repository)
  const active = await readActiveNativeAccount(repository, chainId, 'NEAR')
  if (!active) return null
  const { account, chainAccount, keyDomain, addresses } = active
  const signing = await resolveNearTransferSigner({
    chainId,
    walletAccountId: account.id,
    identityKind: chainAccount.identity.kind,
    walletKind: keyDomain.source.kind,
    nearKeyType: keyDomain.source.kind === 'private-key' ? keyDomain.source.nearKeyType : undefined,
    implicitAddress: readStoredNearImplicitAddress(
      addresses,
      chainAccount.id,
      chainAccount.identity.kind === 'account-identifier' ? chainAccount.identity.value : ''
    ),
    resolveSigner: (walletAccountId, signerChainId, wallet) =>
      nearAccessKeys.resolveSigner(keyDomain.id, walletAccountId, signerChainId, wallet)
  })
  const accountIndex =
    signing.resolved?.signer.kind === 'attached-key' || signing.resolved?.scheme === 'ml-dsa-65'
      ? parseAccountIndex(
          nearSigningAccountIndex(
            signing.resolved.signer,
            account.accountIndex,
            keyDomain.source.kind
          )
        )
      : account.accountIndex
  return Object.freeze({
    chainAccount,
    accountIndex,
    keyDomainSource: keyDomain.source,
    publicKey: signing.publicKey
  })
}

export function createBackgroundNearTransferController(
  protocolAssets: readonly AssetDefinitionInput[] = [],
  endpointSettings?: ChainEndpointSettings
): BackgroundNearTransferController {
  const network = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const storageRepository = new IndexedDbStorageV2Repository()
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK)
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK),
    ...protocolAssets
  ])
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const signer = createNearSigner(rpc)
  const deriveNearPea = (
    keyDomainId: Parameters<NearMultichainSigningClient['deriveNearPea']>[0],
    accountIndex: number,
    signal?: AbortSignal
  ) => signer.deriveNearPea(keyDomainId, accountIndex, signal)
  const scheduleMonitor = () =>
    chrome.alarms.create(NEAR_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
  const orchestrator = new NearTransferOrchestrator({
    chainId: network.chainId,
    repository: new IndexedDbTransactionRepository(),
    pendingStore: new ChromeSessionNearPendingTransferStore(),
    signer,
    deriveNearPea,
    rpc,
    assets,
    canBroadcastSigned: scope => isSelectedTransferScope(storageRepository, scope, 'near'),
    onPendingBroadcast: scheduleMonitor,
    onMonitoringRequired: scheduleMonitor
  })
  return new BackgroundNearTransferController({
    orchestrator,
    deriveNearPea,
    loadActiveContext: async () =>
      requireSelectedTransferNetwork(
        await loadActiveNearTransferContext(storageRepository, network.chainId),
        'near'
      )
  })
}

export { BackgroundNearTransferController } from './near-transfer-controller'
export type {
  ActiveNearTransferContext,
  BackgroundNearTransferControllerOptions,
  BackgroundNearTransferReview
} from './near-transfer-controller'
