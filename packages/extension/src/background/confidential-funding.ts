import { getConfidentialFundingNetworkConfig, getRheaAccessTokens } from '@/config/intents'
import { getAssetProtocolSourceMappings } from '@/core/prices/asset-market-mappings'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseAssetDisplayMetadata,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import type { SwapToken } from '@/core/services/intents-api'
import { backgroundSwapTokenCatalog } from './swap-token-catalog'
import { resolveIntentsEvmAssets } from '@/core/services/intents-evm-assets'
import { resolveShieldSolanaAsset } from '@/core/services/intents-wallet-assets'
import { getSolanaNetworkConfig } from '@/config/networks'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { credentialSession } from './credential-session'
import { accountContextTransition } from './account-context-transition'
import { ConfidentialFundingApi } from '@/services/confidential/confidential-funding-api'
import {
  CONFIDENTIAL_FUNDING_MONITOR_ALARM,
  ConfidentialFundingCoordinator,
  type ConfidentialFundingCoordinatorOptions
} from './confidential-funding-coordinator'
import { ConfidentialFundingSigner } from './confidential-funding-signer'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'
import { isTaskPeaLegAddress } from './task-pea'
import { requestLedgerSignature } from './ledger-signing-coordinator'
import {
  requestKeystoneEvmPersonalSignature,
  requestKeystoneEvmTransactionSignature
} from './keystone-evm-message-signing'
import { authorizeOneClickOrderOwner, queryOneClickOrderStatus } from './one-click-status'

export function createBackgroundConfidentialFundingCoordinator(
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[],
  userEvmAssets: readonly AssetDefinitionInput[],
  protocolAssets: readonly AssetDefinitionInput[],
  protocolTokens: readonly SwapToken[],
  endpointSettings: ChainEndpointSettings,
  refreshPortfolio: NonNullable<ConfidentialFundingCoordinatorOptions['refreshPortfolio']>,
  store: ChromeConfidentialFundingStore = new ChromeConfidentialFundingStore(),
  nativeZecFunding?: Required<
    Pick<
      ConfidentialFundingCoordinatorOptions,
      'getNativeZecActiveAccount' | 'quoteZcashShieldDeposit' | 'broadcastZcashShieldDeposit'
    >
  >,
  options: Readonly<{ solanaShield?: boolean }> = {}
): ConfidentialFundingCoordinator | null {
  const config = getConfidentialFundingNetworkConfig(DEFAULT_NETWORK)
  if (!config) return null
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
  const existingDefinitions = [
    ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
    ...userEvmAssets,
    ...protocolAssets
  ]
  const definitionId = (asset: AssetDefinitionInput): string =>
    `${asset.chainId}/${asset.namespace}:${asset.namespace === 'erc20' ? asset.reference.toLowerCase() : asset.reference}`
  const existingAssets = createAssetRegistry(chains, existingDefinitions)
  const confidentialEvmAssets = resolveIntentsEvmAssets(protocolTokens, evmNetworks)
  const confidentialEvmDefinitions = confidentialEvmAssets
    .filter(asset => {
      const existing = existingAssets.inspect(asset.assetId)
      // Auto-registered catalog assets remain unverified in the wallet registry.
      // A matching current protocol definition may supply this runtime's trust.
      return (
        !existing ||
        (existing.verification === 'unverified' && existing.metadata.decimals === asset.decimals)
      )
    })
    .flatMap(asset => {
      try {
        const metadata = parseAssetDisplayMetadata({
          name: asset.symbol,
          symbol: asset.symbol,
          decimals: asset.decimals,
          ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
        })
        return [
          Object.freeze({
            chainId: asset.chainId,
            namespace: 'erc20',
            reference: asset.contractAddress,
            kind: 'token' as const,
            metadata,
            source: 'protocol' as const,
            verification: 'trusted' as const
          })
        ]
      } catch {
        return []
      }
    })
  const protocolDefinitionIds = new Set(confidentialEvmDefinitions.map(definitionId))
  const assets = createAssetRegistry(chains, [
    ...existingDefinitions.filter(asset => !protocolDefinitionIds.has(definitionId(asset))),
    ...confidentialEvmDefinitions
  ])
  const storage = new IndexedDbStorageV2Repository()
  const signerClient = new EvmMultichainSigningClient({ credentials: credentialSession })
  const hardware = new HardwareEvmSigningContextResolver({
    storageRepository: storage,
    credentialRepository: new IndexedDbCredentialRepository(),
    credentials: credentialSession,
    network: DEFAULT_NETWORK
  })
  const near = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  // SOL and Solana USDC reach Shield from the account's own Solana addresses and leave it for that
  // address or task legs; builds without Solana keep no Solana route at all.
  const solanaShieldAssets = options.solanaShield
    ? protocolTokens.flatMap(token => {
        const descriptor = resolveShieldSolanaAsset(token, DEFAULT_NETWORK)
        return descriptor && assets.get(descriptor.assetId)?.metadata.decimals === token.decimals
          ? [{ assetId: descriptor.assetId, protocolAssetId: token.assetId }]
          : []
      })
    : []
  const mappings = new Map(
    [
      ...getAssetProtocolSourceMappings(DEFAULT_NETWORK, assets),
      ...confidentialEvmAssets.map(asset => ({
        assetId: asset.assetId,
        protocolAssetId: asset.protocolAssetId
      })),
      ...solanaShieldAssets
    ].map(mapping => [mapping.assetId, Object.freeze(mapping)])
  )
  return new ConfidentialFundingCoordinator({
    network: DEFAULT_NETWORK,
    api: new ConfidentialFundingApi(config, near.rpcUrl, getRheaAccessTokens()),
    authorizeOneClickOrderOwner,
    queryOneClickOrderStatus,
    store,
    getActiveGenerationId: async () => (await storage.getActivePointer())?.generationId ?? null,
    signer: new ConfidentialFundingSigner(
      signerClient,
      chainId => loadActiveEvmPortfolioContext(storage, chainId),
      operation => accountContextTransition.runActiveOperation(operation),
      DEFAULT_NETWORK === 'mainnet'
        ? {
            resolve: chainAccount => hardware.resolve(chainAccount),
            request: (vendor, request, binding, masterFingerprintHex) => {
              if (vendor === 'ledger') return requestLedgerSignature(request, binding)
              if (!masterFingerprintHex) throw new Error('Keystone account fingerprint unavailable')
              if (request.kind === 'personal-sign') {
                return requestKeystoneEvmPersonalSignature(
                  { ...request, address: request.expectedAddress, masterFingerprintHex },
                  binding
                )
              }
              return requestKeystoneEvmTransactionSignature(
                { ...request, address: request.expectedAddress, masterFingerprintHex },
                binding
              )
            }
          }
        : undefined
    ),
    repository: new IndexedDbTransactionRepository(),
    assets,
    evmNetworks,
    protocolTokens,
    getProtocolTokens: () => {
      const cached = backgroundSwapTokenCatalog.getCachedTokens()
      return cached.length > 0 ? cached : protocolTokens
    },
    ...nativeZecFunding,
    assetMappings: Object.freeze([...mappings.values()]),
    isOwnEvmTaskLeg: (scope, address) => isTaskPeaLegAddress(scope, 'evm', address),
    ...(options.solanaShield
      ? {
          // Refunds and payouts stay with this account: its own Solana address, or a task leg.
          isOwnSolanaAddress: async (scope, address) => {
            if (await isTaskPeaLegAddress(scope, 'solana', address)) return true
            const chainId = getSolanaNetworkConfig(scope.network).chainId
            const snapshot = await readActiveStorageV2Snapshot(storage)
            return Boolean(
              snapshot?.chainAccounts.some(
                candidate =>
                  candidate.scope.keyDomainId === scope.keyDomainId &&
                  candidate.scope.accountId === scope.accountId &&
                  candidate.scope.chainId === chainId &&
                  candidate.identity.kind === 'account-identifier' &&
                  candidate.identity.value === address
              )
            )
          }
        }
      : {}),
    scheduleMonitoring: async (delayInMinutes = 0.1) => {
      const alarm = await chrome.alarms.get(CONFIDENTIAL_FUNDING_MONITOR_ALARM)
      if (
        alarm &&
        alarm.scheduledTime > Date.now() &&
        alarm.scheduledTime <= Date.now() + delayInMinutes * 60_000
      )
        return
      await chrome.alarms.create(CONFIDENTIAL_FUNDING_MONITOR_ALARM, { delayInMinutes })
    },
    onActivityChanged: async scope => {
      await chrome.runtime.sendMessage({
        type: 'TRANSACTION_UPDATED',
        accountKey: buildAccountKey(scope.network, scope.keyDomainId, scope.accountId)
      })
    },
    refreshPortfolio
  })
}

export {
  CONFIDENTIAL_FUNDING_MONITOR_ALARM,
  type PrepareConfidentialFundingInput
} from './confidential-funding-coordinator'
