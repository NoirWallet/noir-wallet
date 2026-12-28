import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import {
  supportsNearPrivateExecution,
  type NearPrivateExecutionWalletSource
} from '@/core/chains/near/execution-capability'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { getEvmNetworkConfig, type EvmNetworkConfig } from '@/config/networks'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { loadActiveNearTransferContext } from '../chains/near/near-transfer'
import { readWalletMetadata } from '@/lib/wallet-metadata-storage'
import {
  decodePersistedWalletSettings,
  SETTINGS_STORAGE_KEY
} from '@/infrastructure/persistence/wallet-settings-storage'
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
  privateIdentityKind,
  resolveIdentity
} from '@/infrastructure/chains/evm/evm-account-identity'
import { createEvmMessageExecution } from '../chains/evm/evm-signing'
import { hasBoundIncognito, readHardwarePrivateAddress } from '../hardware/private-account'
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
export const dappMessageExecution = createEvmMessageExecution()

export function accountCanUsePrivateDAppExecution(input: {
  readonly evmPrivateDapp: boolean
  readonly nearSource: NearPrivateExecutionWalletSource | null
  readonly nearAccountIndex: number
}): boolean {
  if (input.evmPrivateDapp) return true
  if (!input.nearSource) return false
  return supportsNearPrivateExecution(input.nearSource, input.nearAccountIndex)
}

async function evmPrivateDAppAvailable(scope: DAppExecutionModeScope): Promise<boolean> {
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

async function nearPrivateDAppAvailable(scope: DAppExecutionModeScope): Promise<boolean> {
  const context = await loadActiveNearTransferContext(
    storageRepository,
    resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
  )
  if (
    !context ||
    context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
    context.chainAccount.scope.accountId !== scope.accountId
  )
    return false
  return accountCanUsePrivateDAppExecution({
    evmPrivateDapp: false,
    nearSource: context.keyDomainSource,
    nearAccountIndex: context.accountIndex
  })
}

export const dappExecutionModeCoordinator = new DAppExecutionModeCoordinator(
  new ChromeDAppExecutionModeRepository(),
  {
    isAvailable: async scope => {
      if (scope.network !== DEFAULT_NETWORK) return false
      if (await evmPrivateDAppAvailable(scope)) return true
      return nearPrivateDAppAvailable(scope)
    }
  }
)

export async function readDAppExecutionModeState(
  scope: DAppExecutionModeScope,
  networks: readonly EvmNetworkConfig[]
) {
  const state = await dappExecutionModeCoordinator.read(scope)
  if (state.privateSetupCompleted) return state
  if (!(await readAccountIncognitoSetup(scope, networks))) return state
  await dappExecutionModeCoordinator.completePrivateSetup(scope)
  return dappExecutionModeCoordinator.read(scope)
}

export const dappExecutionModeRequestGate = new DAppExecutionModeRequestGate()

export async function readAccountIncognitoSetup(
  scope: DAppExecutionModeScope,
  networks: readonly EvmNetworkConfig[]
): Promise<boolean> {
  if (scope.network !== DEFAULT_NETWORK) return false
  const verified = await readActiveStorageV2Snapshot(storageRepository)
  const source = verified?.keyDomains.find(item => item.id === scope.keyDomainId)?.source
  if (!verified || !source) return false
  if (source.kind === 'hardware')
    return hasBoundIncognito(verified, scope, new Set(networks.map(network => network.chainId)))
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
