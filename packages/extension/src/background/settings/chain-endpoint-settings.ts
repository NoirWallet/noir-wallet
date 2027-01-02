import { mapWithConcurrency } from '@/lib/async-utils'
import { NetworkSettingsError } from '@/core/chains/network-settings-error'
import {
  findChainEndpointOverride,
  parseChainEndpointSettings,
  withActiveEvmChainId,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import {
  assertChainEndpointSettingsUnchanged,
  assertCustomEvmNetworksHaveNoPendingTransactions,
  removeCustomEvmNetworkSettings,
  saveCustomEvmNetworkSettings
} from '@/core/chains/custom-evm-network-settings'
import {
  CUSTOM_EVM_NETWORKS_ENABLED,
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog,
  resolveReleasedChainEndpointSettings
} from '@/core/chains/evm-runtime-config'
import { getBitcoinChainId, getInitialProductChainDefinitions } from '@/core/chains/registry'
import { assertDisabledChainEndpointsUnchanged } from '@/core/chains/disabled-chain-endpoint-policy'
import { findBuiltinEvmNetworkConfig } from '@/config/networks'
import { isChainFamilyEnabled } from '@/config/multichain-feature-flags'
import { attestChainRpc, requireRpcAdapter } from '@/services/account/rpc-adapters'
import {
  SETTINGS_STORAGE_KEY,
  decodePersistedWalletSettings,
  decodePersistedChainEndpointSettings,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/infrastructure/persistence/wallet-settings-storage'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { ChromeSessionEvmPendingTransferStore } from '@/infrastructure/chains/evm'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { dappManager } from '../dapp/dapp-runtime'

const MAXIMUM_ATTESTATION_CONCURRENCY = 3

export class ChainEndpointSettingsCoordinator {
  private readonly pendingEvmTransfers = new ChromeSessionEvmPendingTransferStore()
  private readonly transactions = new IndexedDbTransactionRepository()
  private readonly storage = new IndexedDbStorageV2Repository()
  private queue: Promise<void> = Promise.resolve()

  read(): Promise<ChainEndpointSettings> {
    return this.readPersisted()
  }

  apply(value: unknown, expectedSettings?: unknown): Promise<ChainEndpointSettings> {
    return this.enqueue(async () => {
      if (expectedSettings !== undefined) {
        assertChainEndpointSettingsUnchanged(await this.readPersisted(), expectedSettings)
      }
      return this.applyValidated(value)
    })
  }

  saveCustomEvmNetwork(
    network: unknown,
    expectedNetwork?: unknown,
    beforeCommit?: () => Promise<void>
  ): Promise<ChainEndpointSettings> {
    return this.enqueue(async () => {
      const latest = await this.readPersisted()
      return this.applyValidated(
        saveCustomEvmNetworkSettings(latest, network, expectedNetwork),
        beforeCommit
      )
    })
  }

  removeCustomEvmNetwork(network: unknown): Promise<ChainEndpointSettings> {
    return this.enqueue(async () => {
      const latest = await this.readPersisted()
      return this.applyValidated(removeCustomEvmNetworkSettings(latest, network))
    })
  }

  selectActiveEvmChain(
    chainId: string,
    beforeCommit?: () => Promise<void>
  ): Promise<ChainEndpointSettings> {
    return this.enqueue(async () => {
      const latest = await this.readPersisted()
      return this.applyValidated(withActiveEvmChainId(latest, chainId), beforeCommit)
    })
  }

  private enqueue(operation: () => Promise<ChainEndpointSettings>): Promise<ChainEndpointSettings> {
    const result = this.queue.catch(() => {}).then(operation)
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async readPersisted(): Promise<ChainEndpointSettings> {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return setActiveChainEndpointSettings(
      resolveReleasedChainEndpointSettings(
        DEFAULT_NETWORK,
        decodePersistedChainEndpointSettings(stored[SETTINGS_STORAGE_KEY], DEFAULT_NETWORK)
      )
    )
  }

  private async applyValidated(
    value: unknown,
    beforeCommit?: () => Promise<void>
  ): Promise<ChainEndpointSettings> {
    const settings = parseChainEndpointSettings(value)
    if (!CUSTOM_EVM_NETWORKS_ENABLED && settings.customEvmNetworks.length > 0) {
      throw new Error('Custom EVM networks are not available in this release')
    }
    const currentSettings = await this.readPersisted()
    if (
      !isChainFamilyEnabled('evm', __ENABLED_CHAIN_FEATURE_FLAGS__) &&
      (JSON.stringify(settings.customEvmNetworks) !==
        JSON.stringify(currentSettings.customEvmNetworks) ||
        settings.activeEvmChainId !== currentSettings.activeEvmChainId)
    ) {
      throw new Error('EVM networks are not available in this build')
    }
    const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
    const supported = new Map(
      getInitialProductChainDefinitions(DEFAULT_NETWORK)
        .filter(chain => chain.family !== 'evm')
        .map(chain => [chain.id, chain.family] as const)
    )
    for (const network of catalog) supported.set(network.chainId, 'evm')
    assertDisabledChainEndpointsUnchanged(
      currentSettings,
      settings,
      [...supported]
        .filter(([, family]) => !isChainFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__))
        .map(([chainId]) => chainId)
    )
    const unsupportedChainIds = new Set(
      [...settings.overrides, ...(settings.savedRpcEndpoints ?? [])]
        .map(endpoint => endpoint.chainId)
        .filter(chainId => !supported.has(chainId))
    )
    assertDisabledChainEndpointsUnchanged(currentSettings, settings, [...unsupportedChainIds])
    if (
      settings.activeEvmChainId !== undefined &&
      settings.activeEvmChainId !== currentSettings.activeEvmChainId &&
      !catalog.some(network => network.chainId === settings.activeEvmChainId)
    ) {
      throw new Error('The selected EVM network is not configured')
    }

    await this.assertSignedPendingTransfersRemainOnActiveChain(currentSettings, settings)

    const currentCatalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, currentSettings)
    const currentByChainId = new Map(currentCatalog.map(network => [network.chainId, network]))
    const attestations = new Map<string, () => Promise<void>>()
    // A saved default must also be valid when a separate RPC override is selected.
    for (const network of settings.customEvmNetworks) {
      const current = currentSettings.customEvmNetworks.find(
        item => item.chainId === network.chainId
      )
      if (current?.rpc.url === network.rpc.url) continue
      attestations.set(`evm:${network.chainId}:${network.rpc.url}`, () =>
        attestChainRpc(network.chainId, 'evm-json-rpc', network.rpc.url)
      )
    }
    for (const network of catalog) {
      const current = currentByChainId.get(network.chainId)
      // Selecting a configured chain must still work when its RPC is temporarily unavailable.
      if (current?.rpcUrl === network.rpcUrl) continue
      if (
        findBuiltinEvmNetworkConfig(DEFAULT_NETWORK, network.chainId) &&
        !findChainEndpointOverride(settings, network.chainId)?.rpc
      ) {
        continue
      }
      attestations.set(`evm:${network.chainId}:${network.rpcUrl}`, () =>
        attestChainRpc(network.chainId, 'evm-json-rpc', network.rpcUrl)
      )
    }
    const newSavedEndpoints = (settings.savedRpcEndpoints ?? []).filter(
      endpoint =>
        !(currentSettings.savedRpcEndpoints ?? []).some(
          current =>
            current.chainId === endpoint.chainId &&
            current.rpc.url === endpoint.rpc.url &&
            current.rpc.protocol === endpoint.rpc.protocol
        )
    )
    for (const override of [...settings.overrides, ...newSavedEndpoints]) {
      const family = supported.get(override.chainId)
      if (!family) continue
      const rpc = override.rpc
      if (!rpc) continue
      const currentOverride = findChainEndpointOverride(currentSettings, override.chainId)
      if (currentOverride?.rpc?.protocol === rpc.protocol && currentOverride.rpc.url === rpc.url) {
        continue
      }
      requireRpcAdapter(family, rpc.protocol)
      attestations.set(`${family}:${override.chainId}:${rpc.url}`, () =>
        attestChainRpc(override.chainId, rpc.protocol, rpc.url)
      )
    }
    await mapWithConcurrency(
      [...attestations.values()],
      MAXIMUM_ATTESTATION_CONCURRENCY,
      async attestation => {
        try {
          await attestation()
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'chain-mismatch') {
            throw new NetworkSettingsError('networks.wrongRpcChain', 'RPC chain mismatch')
          }
          throw new NetworkSettingsError('networks.rpcUnreachable', 'RPC verification failed')
        }
      }
    )

    await beforeCommit?.()
    await credentialLifecycle.synchronizeEvmNetworkMetadata(settings)

    await withWalletSettingsLock(async () => {
      await beforeCommit?.()
      const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
      const raw = stored[SETTINGS_STORAGE_KEY]
      const current = decodePersistedWalletSettings(raw)
      if (current === null && raw !== undefined) {
        throw new Error('Persisted wallet settings are corrupted')
      }
      await chrome.storage.local.set({
        [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, {
          chainEndpointSettings: settings,
          chainEndpointSettingsByNetwork: {
            ...(current?.chainEndpointSettingsByNetwork &&
            typeof current.chainEndpointSettingsByNetwork === 'object' &&
            !Array.isArray(current.chainEndpointSettingsByNetwork)
              ? current.chainEndpointSettingsByNetwork
              : {}),
            [DEFAULT_NETWORK]: settings
          }
        })
      })
    })
    const nextEvmChainIds = new Set(catalog.map(network => network.chainId))
    const removedEvmChainIds = currentCatalog
      .map(network => network.chainId)
      .filter(chainId => !nextEvmChainIds.has(chainId))
    if (removedEvmChainIds.length > 0) {
      await dappManager.removeChainAuthorizations(removedEvmChainIds)
    }
    setActiveChainEndpointSettings(settings)
    return settings
  }

  private async assertSignedPendingTransfersRemainOnActiveChain(
    current: ChainEndpointSettings,
    next: ChainEndpointSettings
  ): Promise<void> {
    const currentChainId = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, current).chainId
    const nextChainId = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, next).chainId
    const removedChainIds = new Set(
      current.customEvmNetworks
        .filter(network => !next.customEvmNetworks.some(item => item.chainId === network.chainId))
        .map(network => network.chainId)
    )
    if (removedChainIds.size > 0) {
      const pointer = await this.storage.getActivePointer()
      if (pointer) {
        const snapshot = await this.storage.getSnapshot(pointer.generationId)
        if (
          !snapshot ||
          snapshot.manifest.status !== 'verified' ||
          snapshot.manifest.generationId !== pointer.generationId ||
          snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
        ) {
          throw new Error('Wallet metadata is unavailable. Reopen the wallet and try again.')
        }
        await assertCustomEvmNetworksHaveNoPendingTransactions(
          [...removedChainIds],
          snapshot.accounts.map(account => ({
            keyDomainId: account.keyDomainId,
            accountId: account.id
          })),
          this.transactions
        )
      }
    }
    if (currentChainId === nextChainId && removedChainIds.size === 0) return
    const pending = (await this.pendingEvmTransfers.list()).filter(item => item.phase === 'signed')
    for (const item of pending) {
      const graph = await this.transactions.get(item.scope, item.transactionId)
      const chainId = graph?.segments.find(
        segment => segment.role === 'origin' && segment.target.kind === 'onchain'
      )?.target
      if (!chainId || chainId.kind !== 'onchain') {
        throw new NetworkSettingsError(
          'networks.recoverFirst',
          'Signed EVM transaction needs recovery'
        )
      }
      if (
        removedChainIds.has(chainId.chainId as `eip155:${string}`) ||
        (currentChainId !== nextChainId && nextChainId !== chainId.chainId)
      ) {
        throw new NetworkSettingsError('networks.broadcastFirst', 'Unbroadcast EVM transaction')
      }
    }
  }
}

export function resolveConfiguredBitcoinRpcUrl(
  settings: ChainEndpointSettings
): string | undefined {
  const override = findChainEndpointOverride(settings, getBitcoinChainId(DEFAULT_NETWORK))
  return override?.rpc?.protocol === 'bitcoin-esplora' ? override.rpc.url : undefined
}
