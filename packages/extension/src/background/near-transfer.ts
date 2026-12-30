import { resolveKeyDomain } from '@/core/accounts/application'
import { readStoredNearImplicitAddress, resolveNearTransferSigner } from '@/core/chains/near'
import { parseAccountIndex } from '@/core/accounts/domain/account'
import { resolveNearSigner } from '@/core/chains/near/access-keys'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ChromeSessionNearPendingTransferStore,
  createConfiguredNearRpcClient,
  NearTransferOrchestrator
} from '@/infrastructure/chains/near'
import {
  nearSigningAccountIndex,
  type NearMultichainSigningClient
} from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import {
  repairLedgerNamedNearImplicitAddresses,
  storageNeedsLedgerNamedNearImplicitRepair
} from '@/infrastructure/keyring/ledger-hardware-provisioning-coordinator'
import type { StorageV2ReadRepository } from '@/ports/repositories'

import { credentialSession } from './credential-session'
import { createNearSigner } from './native-signing'
import { NEAR_TRANSACTION_MONITOR_ALARM } from './native-transaction-monitor'
import {
  isSelectedTransferScope,
  requireSelectedTransferNetwork
} from './transfer-account-network-selection'
import {
  BackgroundNearTransferController,
  type ActiveNearTransferContext
} from './near-transfer-controller'

type NearTransferStorageRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

async function repairUnlockedLedgerNamedNearImplicitAddresses(
  repository: NearTransferStorageRepository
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
  repository: NearTransferStorageRepository,
  chainId: string
): Promise<ActiveNearTransferContext | null> {
  await repairUnlockedLedgerNamedNearImplicitAddresses(repository)
  const snapshot = await readActiveStorageV2Snapshot(repository)
  if (!snapshot) return null
  const active = snapshot.manifest.activeAccount
  if (!active) return null
  const accounts = snapshot.accounts.filter(
    account => account.keyDomainId === active.keyDomainId && account.id === active.accountId
  )
  if (accounts.length !== 1) throw new Error('Active Account metadata is missing or ambiguous')
  const chainAccounts = snapshot.chainAccounts.filter(
    chainAccount =>
      chainAccount.scope.keyDomainId === active.keyDomainId &&
      chainAccount.scope.accountId === active.accountId &&
      chainAccount.scope.chainId === chainId
  )
  if (chainAccounts.length === 0) return null
  if (chainAccounts.length !== 1) throw new Error('Active Account has ambiguous NEAR ChainAccounts')
  const chainAccount = chainAccounts[0]
  const account = accounts[0]
  const keyDomain = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
  const signing = await resolveNearTransferSigner({
    chainId,
    walletAccountId: account.id,
    identityKind: chainAccount.identity.kind,
    walletKind: keyDomain.source.kind,
    nearKeyType: keyDomain.source.kind === 'private-key' ? keyDomain.source.nearKeyType : undefined,
    implicitAddress: readStoredNearImplicitAddress(
      snapshot.addresses,
      chainAccount.id,
      chainAccount.identity.kind === 'account-identifier' ? chainAccount.identity.value : ''
    ),
    resolveSigner: (walletAccountId, signerChainId, wallet) =>
      resolveNearSigner(keyDomain.id, walletAccountId, signerChainId, wallet)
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
