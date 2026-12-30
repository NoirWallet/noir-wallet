import {
  SETTINGS_STORAGE_KEY,
  decodePersistedWalletSettings,
  resolvePersistedNetworkChainEndpointSettings,
  resolvePersistedNetworkMode
} from '@/infrastructure/persistence/wallet-settings-storage'
import type { Network } from '@/types'
import { supportsBonsaiDiscovery } from '../zcash/pinned-wasm'
import { BUILD_DEFAULT_NETWORK } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import {
  fetchRpcRegistry,
  parseRpcRegistryDocument,
  setActiveRpcRegistryDocument
} from './rpc-registry-client'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import {
  RPC_DEFAULT_ENDPOINTS,
  RPC_ENDPOINT_GROUPS,
  type RpcEndpointChain,
  type RpcEndpointGroup,
  type RpcEndpointId,
  type RpcEndpointOption
} from '@/config/rpc-endpoints'

export type RpcEndpointPreferences = Record<RpcEndpointChain, RpcEndpointId>

export const DEFAULT_RPC_ENDPOINT_PREFERENCES: RpcEndpointPreferences = {
  zcash: RPC_DEFAULT_ENDPOINTS.zcash.mainnet.id
}

let activeRpcNetwork: Network = 'mainnet'

function getBundledZcashRpcOptions(network: Network): RpcEndpointOption[] {
  return network === 'mainnet'
    ? RPC_ENDPOINT_GROUPS[0].options
    : [RPC_DEFAULT_ENDPOINTS.zcash[network]]
}

function ensureRuntimeRpcGroups(): void {
  if (activeRpcNetwork === DEFAULT_NETWORK) return
  activeRpcNetwork = DEFAULT_NETWORK
  setRpcEndpointGroups([
    {
      chain: 'zcash',
      label: DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash',
      iconChain: 'zec',
      options: getBundledZcashRpcOptions(DEFAULT_NETWORK)
    }
  ])
}

let activeRpcEndpointGroups = cloneRpcEndpointGroups(RPC_ENDPOINT_GROUPS)
let rpcEndpointOptionsByChain = buildOptionsByChain(activeRpcEndpointGroups)
const RETIRED_ZCASH_RPC_URLS = new Set([
  'https://zcash-wallet-grpc-self.deltarpc.com',
  'https://zcash-mainnet.chainsafe.dev'
])

function buildOptionsByChain(groups: RpcEndpointGroup[]) {
  return groups.reduce(
    (acc, group) => {
      acc[group.chain] = group.options
      return acc
    },
    {} as Record<RpcEndpointChain, RpcEndpointOption[]>
  )
}

function cloneRpcEndpointGroups(groups: RpcEndpointGroup[]): RpcEndpointGroup[] {
  return groups.map(group => ({ ...group, options: group.options.map(option => ({ ...option })) }))
}

function setRpcEndpointGroups(groups: RpcEndpointGroup[]): void {
  activeRpcEndpointGroups = cloneRpcEndpointGroups(groups)
  rpcEndpointOptionsByChain = buildOptionsByChain(activeRpcEndpointGroups)
}

export function getRpcEndpointGroups(): RpcEndpointGroup[] {
  ensureRuntimeRpcGroups()
  return cloneRpcEndpointGroups(activeRpcEndpointGroups)
}

function getRpcEndpointPreferences(): RpcEndpointPreferences {
  return { zcash: getPreferredRpcEndpointOption('zcash').id }
}

export function getRpcEndpointOptions(chain: RpcEndpointChain): RpcEndpointOption[] {
  ensureRuntimeRpcGroups()
  return [...(rpcEndpointOptionsByChain[chain] || [])]
}

export function getPreferredRpcEndpointOption(chain: RpcEndpointChain): RpcEndpointOption {
  const [resolved] = getRpcEndpointOptions(chain)
  if (!resolved) throw new Error(`No RPC endpoints configured for ${chain}`)
  return resolved
}

export function getZcashRpcUrlsForNetwork(network: Network, bundledUrl: string): string[] {
  if (network !== DEFAULT_NETWORK) return [bundledUrl]
  return [...new Set(getRpcEndpointOptions('zcash').map(option => option.url))]
}

export const RPC_REGISTRY_CACHE_KEY = 'rpc_registry_cache_v1'
const RPC_REGISTRY_TIMING_KEY = 'rpc_registry_refresh_v1'
const REGISTRY_TTL_MS = 30 * 60_000
const CHROME_STORE_EXTENSION_ID = 'mfoghjbpfanobmnoemoepenjjcmfpmdn'
let mainnetRollout: { successAt: number; enabled: boolean } | undefined
let nymRecommendedAt: number | undefined
let installChannel: 'chromeStore' | 'nonStore' | undefined
const registryListeners = new Set<() => void>()

export function subscribeRpcRegistry(listener: () => void) {
  registryListeners.add(listener)
  return () => {
    registryListeners.delete(listener)
  }
}

function recent(value: unknown, ttl: number): value is number {
  const now = Date.now()
  return typeof value === 'number' && now >= value && now - value < ttl
}

async function getInstallChannel(): Promise<typeof installChannel> {
  const info = await chrome.management?.getSelf?.().catch(() => undefined)
  if (!info?.installType) return undefined
  if (info.installType === 'development' || info.installType === 'sideload') return 'nonStore'
  if (info.installType === 'normal' && info.id === CHROME_STORE_EXTENSION_ID) return 'chromeStore'
  return undefined
}

export function isBonsaiEnabled(network: Network): boolean {
  return (
    supportsBonsaiDiscovery(network) && (network === 'testnet' || mainnetRollout?.enabled === true)
  )
}

export function isNymRecommended(): boolean {
  return recent(nymRecommendedAt, REGISTRY_TTL_MS)
}

export async function ensureBonsaiEnabled(network: Network): Promise<boolean> {
  if (network === 'mainnet' && !recent(mainnetRollout?.successAt, REGISTRY_TTL_MS)) {
    await refreshRpcEndpointRegistry()
  }
  return isBonsaiEnabled(network)
}

function applyBonsaiRollout(
  registry: ReturnType<typeof parseRpcRegistryDocument>,
  successAt: unknown
) {
  const flags = registry?.chains.find(chain => chain.id === 'zcash-mainnet')?.bonsaiEnabled
  mainnetRollout =
    registry &&
    installChannel &&
    typeof successAt === 'number' &&
    successAt > 0 &&
    successAt <= Date.now()
      ? { successAt, enabled: flags?.[installChannel] === true }
      : undefined
}

function syncChainSettings(raw: unknown): void {
  const network = resolvePersistedNetworkMode(raw, BUILD_DEFAULT_NETWORK)
  setActiveChainEndpointSettings(resolvePersistedNetworkChainEndpointSettings(raw, network))
}

async function loadStoredChainSettings(): Promise<void> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  syncChainSettings(stored[SETTINGS_STORAGE_KEY])
}

function applyRegistryGroups(
  registry: ReturnType<typeof parseRpcRegistryDocument>,
  successAt: unknown
): void {
  ensureRuntimeRpcGroups()
  applyBonsaiRollout(registry, successAt)
  nymRecommendedAt =
    registry?.nymRecommended && recent(successAt, REGISTRY_TTL_MS) ? successAt : undefined
  if (registry) applyRegistryEndpoints(registry)
  for (const listener of registryListeners) listener()
}

function applyRegistryEndpoints(
  registry: NonNullable<ReturnType<typeof parseRpcRegistryDocument>>
) {
  setActiveRpcRegistryDocument(registry)
  const zcash = registry.chains.find(
    chain =>
      chain.chain === 'zcash' &&
      chain.network === DEFAULT_NETWORK &&
      chain.probe === 'zcash-lightwalletd-grpc-web'
  )
  const endpoints = zcash?.endpoints.filter(endpoint => !RETIRED_ZCASH_RPC_URLS.has(endpoint.url))

  setRpcEndpointGroups([
    {
      chain: 'zcash',
      label: zcash?.label ?? (DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash'),
      iconChain: zcash?.iconChain ?? 'zec',
      options: endpoints?.length ? endpoints : getBundledZcashRpcOptions(DEFAULT_NETWORK)
    }
  ])
}

async function loadRegistryGroups(refresh = false): Promise<void> {
  const stored = await chrome.storage.local
    .get([RPC_REGISTRY_CACHE_KEY, RPC_REGISTRY_TIMING_KEY])
    .catch(() => ({}) as Record<string, unknown>)
  const cached = parseRpcRegistryDocument(stored[RPC_REGISTRY_CACHE_KEY])
  const timing = stored[RPC_REGISTRY_TIMING_KEY] as
    | { successAt?: unknown; attemptAt?: unknown }
    | undefined
  if (
    !refresh ||
    (cached && recent(timing?.successAt, REGISTRY_TTL_MS)) ||
    recent(timing?.attemptAt, 60_000)
  ) {
    applyRegistryGroups(cached, timing?.successAt)
    return
  }
  await chrome.storage.local
    .set({ [RPC_REGISTRY_TIMING_KEY]: { ...timing, attemptAt: Date.now() } })
    .catch(() => {})
  try {
    const registry = await fetchRpcRegistry()
    const successAt = Date.now()
    await chrome.storage.local
      .set({
        [RPC_REGISTRY_CACHE_KEY]: registry,
        [RPC_REGISTRY_TIMING_KEY]: { successAt, attemptAt: successAt }
      })
      .catch(() => {})
    applyRegistryGroups(registry, successAt)
  } catch {
    applyRegistryGroups(cached, timing?.successAt)
  }
}

export async function syncActiveRpcEndpointPreferencesFromStorage(): Promise<RpcEndpointPreferences> {
  installChannel = await getInstallChannel()
  await Promise.all([loadStoredChainSettings().catch(() => {}), loadRegistryGroups()])
  return getRpcEndpointPreferences()
}

let loadPromise: Promise<RpcEndpointPreferences> | null = null

/**
 * Loads manual overrides and the cached registry before creating wallet cores.
 */
export function ensureRpcEndpointPreferencesLoaded(): Promise<RpcEndpointPreferences> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return Promise.resolve(getRpcEndpointPreferences())
  }
  if (!loadPromise) {
    loadPromise = syncActiveRpcEndpointPreferencesFromStorage()
  }
  return loadPromise.then(getRpcEndpointPreferences)
}

let registryRefreshPromise: Promise<RpcEndpointPreferences> | null = null

/** Refreshes the ordered endpoint pool without delaying wallet startup. */
export function refreshRpcEndpointRegistry(): Promise<RpcEndpointPreferences> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return Promise.resolve(getRpcEndpointPreferences())
  }
  if (!registryRefreshPromise) {
    const refresh = (async () => {
      await ensureRpcEndpointPreferencesLoaded()
      await loadRegistryGroups(true)
      return getRpcEndpointPreferences()
    })().catch(() => syncActiveRpcEndpointPreferencesFromStorage())
    registryRefreshPromise = refresh
    const clear = () => {
      if (registryRefreshPromise === refresh) registryRefreshPromise = null
    }
    void refresh.then(clear, clear)
  }
  return registryRefreshPromise
}

// Kick off the initial read in any chrome context (popup/background/offscreen).
// Guarded because this module is also reachable from the Web Worker bundle
// where chrome APIs are unavailable.
if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  syncActiveRpcEndpointPreferencesFromStorage().catch(() => {})

  // Keep every extension context in sync when the preference changes elsewhere
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    if (changes[RPC_REGISTRY_CACHE_KEY] || changes[RPC_REGISTRY_TIMING_KEY]) {
      void loadRegistryGroups()
    }
    const change = changes[SETTINGS_STORAGE_KEY]
    if (!change) return
    const settings = decodePersistedWalletSettings(change.newValue)
    if (!settings) return
    try {
      syncChainSettings(change.newValue)
    } catch {
      return
    }
  })
}
