import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { getEvmNetworkConfig, type EvmNetworkConfig } from '@/config/networks'
import { readWalletMetadata } from '@/lib/wallet-metadata-storage'
import { decodePersistedWalletSettings, SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import {
  DAPP_EXECUTION_MODE_STORAGE_KEY,
  DAppExecutionModeCoordinator,
  DAppExecutionModeRequestGate,
  type DAppExecutionModeRepository,
  type DAppExecutionModeScope,
  type PersistedDAppExecutionModes
} from '@/core/dapp/dapp-execution-mode'
import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import {
  findEvmIdentityContext,
  privateIdentityKind,
  resolveIdentity
} from '@/infrastructure/chains/evm/evm-account-identity'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { credentialSession } from './credential-session'
import { createEvmMessageExecution } from './evm-message-execution'
import {
  prepareHardwareIncognito,
  prepareNearIncognito,
  readHardwarePrivateAddress
} from './hardware-private-account'
import type { AccountNetworksCatalog } from './account-networks'
import { supportsNearPrivateExecution } from '@/core/chains/near/execution-capability'
import { getNearNetworkConfig } from '@/config/networks'
import {
  IndexedDbPortfolioCacheRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'

export class ChromeDAppExecutionModeRepository implements DAppExecutionModeRepository {
  async read(): Promise<unknown> {
    const stored = await chrome.storage.local.get(DAPP_EXECUTION_MODE_STORAGE_KEY)
    return stored[DAPP_EXECUTION_MODE_STORAGE_KEY]
  }

  async write(value: PersistedDAppExecutionModes): Promise<void> {
    await chrome.storage.local.set({ [DAPP_EXECUTION_MODE_STORAGE_KEY]: value })
  }

  async clear(): Promise<void> {
    await chrome.storage.local.remove(DAPP_EXECUTION_MODE_STORAGE_KEY)
  }
}

const storageRepository = new IndexedDbStorageV2Repository()
const portfolioCache = new IndexedDbPortfolioCacheRepository()
export const dappMessageExecution = createEvmMessageExecution(
  new EvmMultichainSigningClient({ credentials: credentialSession })
)

export const dappExecutionModeCoordinator = new DAppExecutionModeCoordinator(
  new ChromeDAppExecutionModeRepository(),
  {
    isAvailable: async scope => {
      if (scope.network !== DEFAULT_NETWORK) return false
      const context = await loadActiveEvmPortfolioContext(
        storageRepository,
        getEvmNetworkConfig(DEFAULT_NETWORK).chainId
      )
      if (
        !context ||
        context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
        context.chainAccount.scope.accountId !== scope.accountId
      )
        return false
      const source = context.keyDomainSource
      const available = getEvmExecutionCapabilities(source, {
        network: scope.network,
        mode: 'private',
        bound: true
      }).dapp
      if (!available || privateIdentityKind(source) === 'derived') return available
      return Boolean(
        await resolveIdentity(context, 'private', {
          readHardwarePrivateAddress: account => readHardwarePrivateAddress(account, true)
        }).catch(() => null)
      )
    }
  }
)

export const dappExecutionModeRequestGate = new DAppExecutionModeRequestGate()

export async function prepareBoundIncognito(
  scope: DAppExecutionModeScope,
  catalog: AccountNetworksCatalog | null,
  networks: readonly EvmNetworkConfig[],
  available: () => boolean
) {
  const snapshot = await readActiveStorageV2Snapshot(storageRepository)
  const account = catalog?.accounts.find(
    item => item.active && item.walletId === scope.keyDomainId && item.accountId === scope.accountId
  )
  const epoch = await credentialSession.getUnlockEpoch()
  if (!snapshot || !account || !epoch || !available())
    throw new Error('Incognito is unavailable for this account.')
  const evmIds = new Set<string>(networks.map(network => network.chainId))
  const evm = account.networks.find(entry => evmIds.has(entry.chainId))
  const near = account.networks.find(
    entry => entry.chainId === getNearNetworkConfig(DEFAULT_NETWORK).chainId
  )
  const context =
    evm && !evm.privateExecutionAddress && findEvmIdentityContext(snapshot, scope, evmIds)
  const start = context && (await prepareHardwareIncognito(context, available))
  return async () => {
    if (start) await start()
    if (
      near &&
      !near.privateExecutionAddress &&
      supportsNearPrivateExecution(account.walletSource)
    ) {
      if ((await credentialSession.getUnlockEpoch()) !== epoch)
        throw new Error('Wallet session changed')
      const bind = await prepareNearIncognito(scope, catalog, available)
      return bind()
    }
    return Boolean(start || evm?.privateExecutionAddress || near?.privateExecutionAddress)
  }
}

export async function readAccountIncognitoSetup(
  scope: DAppExecutionModeScope,
  networks: readonly EvmNetworkConfig[]
): Promise<boolean> {
  if (scope.network !== DEFAULT_NETWORK) return false
  const verified = await readActiveStorageV2Snapshot(storageRepository)
  const source = verified?.keyDomains.find(item => item.id === scope.keyDomainId)?.source
  if (!verified || !source) return false
  if (source.kind === 'hardware') {
    const near = verified.chainAccounts.find(
      item =>
        item.scope.keyDomainId === scope.keyDomainId &&
        item.scope.accountId === scope.accountId &&
        item.scope.chainId === getNearNetworkConfig(DEFAULT_NETWORK).chainId
    )
    if (near && supportsNearPrivateExecution(source) && (await readHardwarePrivateAddress(near)))
      return true
    if (privateIdentityKind(source) !== 'bound') return false
    const context = findEvmIdentityContext(
      verified,
      scope,
      new Set(networks.map(network => network.chainId))
    )
    return Boolean(
      context && (await resolveIdentity(context, 'private', { readHardwarePrivateAddress }))
    )
  }
  if (await dappExecutionModeCoordinator.readPrivateSetup(scope)) return true

  const metadata = await readWalletMetadata()
  const account = metadata?.state.wallets
    .find(wallet => wallet.id === scope.keyDomainId)
    ?.accounts.find(account => account.id === scope.accountId)
  if (account?.requiresExplicitIncognitoSetup === true) return false

  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  const remembered = decodePersistedWalletSettings(
    stored[SETTINGS_STORAGE_KEY]
  )?.incognitoCardScopes
  const key = JSON.stringify([scope.network, scope.keyDomainId, scope.accountId])
  if (
    remembered &&
    typeof remembered === 'object' &&
    Object.getOwnPropertyDescriptor(remembered, key)?.value === true
  ) {
    return true
  }

  if (privateIdentityKind(source) !== 'derived') return false
  const snapshot = verified
  const chainIds = new Set<string>(networks.map(network => network.chainId))
  const accounts = snapshot.chainAccounts.filter(
    account =>
      account.scope.keyDomainId === scope.keyDomainId &&
      account.scope.accountId === scope.accountId &&
      chainIds.has(account.scope.chainId)
  )
  const records = await Promise.all(
    accounts.map(account =>
      portfolioCache.getForActiveChainAccount(snapshot.manifest.generationId, account)
    )
  )
  return records.some(record =>
    record?.source.balances.some(
      balance => BigInt(balance.privateOnchainRaw ?? balance.privateRaw ?? '0') > 0n
    )
  )
}
