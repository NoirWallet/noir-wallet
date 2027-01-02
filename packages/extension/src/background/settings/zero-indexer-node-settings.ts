import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { NetworkSettingsError } from '@/core/chains/network-settings-error'
import {
  fetchZeroIndexerRegistry,
  probeZeroIndexerNode,
  verifyZcashRpcEndpoint
} from '@/services/chains/zcash/zero-indexer-node-api'
import {
  readZeroIndexerEnabled,
  ZERO_INDEXER_NODES_STORAGE_KEY,
  ZERO_INDEXER_REGISTRY_CACHE_KEY,
  ZERO_INDEXER_RUNTIME_STORAGE_KEY
} from '@/infrastructure/chains/zero-indexer-preferences'
import { DEFAULT_ZERO_INDEXER_REGISTRY } from '@/config/zero-indexer'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import {
  applyZeroIndexerProbeResults,
  buildZeroIndexerNodeStatus,
  parseFreshZeroIndexerNodeStatus,
  projectZeroIndexerBroadcastOptions
} from '@/core/zcash/zero-indexer-status'
import {
  createCustomZeroIndexerEndpoint,
  normalizeZeroIndexerUrl,
  parseZeroIndexerNodePreferences,
  parseZeroIndexerRegistryDocument,
  type ZeroIndexerOptions,
  type ZeroIndexerNetwork,
  type ZeroIndexerNodePreferences,
  type ZeroIndexerNodeStatus,
  type ZeroIndexerRegistryDocument
} from '@/core/zcash/zero-indexer'

const REGISTRY_REFRESH_KEY = 'zero_indexer_registry_refresh_v1'
const REGISTRY_TTL_MS = 5 * 60_000
const REGISTRY_RETRY_MS = 60_000
const mutationQueue = new SerialTaskQueue()
const refreshDedup = new DedupPromise<ZeroIndexerNodeStatus>()
const registryRefresh = new DedupPromise<boolean>()

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  return mutationQueue.run(operation)
}

async function readPreferences(): Promise<ZeroIndexerNodePreferences> {
  const stored = await chrome.storage.local.get(ZERO_INDEXER_NODES_STORAGE_KEY)
  return parseZeroIndexerNodePreferences(stored[ZERO_INDEXER_NODES_STORAGE_KEY])
}

async function readRegistry(): Promise<ZeroIndexerRegistryDocument> {
  const stored = await chrome.storage.local.get(ZERO_INDEXER_REGISTRY_CACHE_KEY)
  return preferCurrentRegistry(
    parseZeroIndexerRegistryDocument(stored[ZERO_INDEXER_REGISTRY_CACHE_KEY])
  )
}

function preferCurrentRegistry(
  registry: ZeroIndexerRegistryDocument | null
): ZeroIndexerRegistryDocument {
  if (
    registry &&
    Date.parse(registry.updatedAt) >= Date.parse(DEFAULT_ZERO_INDEXER_REGISTRY.updatedAt)
  ) {
    return registry
  }
  return DEFAULT_ZERO_INDEXER_REGISTRY
}

export async function refreshZeroIndexerRegistry(force = false): Promise<boolean> {
  if (!force) {
    const stored = await chrome.storage.local.get(REGISTRY_REFRESH_KEY)
    const timing = stored[REGISTRY_REFRESH_KEY] as
      | { checkedAt?: number; success?: boolean }
      | undefined
    if (typeof timing?.checkedAt === 'number') {
      const age = Date.now() - timing.checkedAt
      if (age >= 0 && age < (timing.success ? REGISTRY_TTL_MS : REGISTRY_RETRY_MS)) return false
    }
  }
  return registryRefresh.run(async () => {
    try {
      const [current, fetched] = await Promise.all([readRegistry(), fetchZeroIndexerRegistry()])
      const accepted = Date.parse(fetched.updatedAt) >= Date.parse(current.updatedAt)
      const changed = accepted && JSON.stringify(current) !== JSON.stringify(fetched)
      await chrome.storage.local.set({
        ...(changed ? { [ZERO_INDEXER_REGISTRY_CACHE_KEY]: fetched } : {}),
        [REGISTRY_REFRESH_KEY]: { checkedAt: Date.now(), success: accepted }
      })
      return changed
    } catch {
      await chrome.storage.local
        .set({ [REGISTRY_REFRESH_KEY]: { checkedAt: Date.now(), success: false } })
        .catch(() => {})
      return false
    }
  })
}

async function statusFromLocal(network: ZeroIndexerNetwork): Promise<ZeroIndexerNodeStatus> {
  const [preferences, registry, enabled, runtime] = await Promise.all([
    readPreferences(),
    readRegistry(),
    readZeroIndexerEnabled(),
    chrome.storage.local
      .get(ZERO_INDEXER_RUNTIME_STORAGE_KEY)
      .catch((): Record<string, unknown> => ({}))
  ])
  const previous = parseFreshZeroIndexerNodeStatus(
    runtime[ZERO_INDEXER_RUNTIME_STORAGE_KEY],
    Date.now()
  )
  return buildZeroIndexerNodeStatus(network, enabled, preferences, registry, previous)
}

async function saveStatus(
  status: ZeroIndexerNodeStatus,
  checkedAt?: number
): Promise<ZeroIndexerNodeStatus> {
  const previous = await chrome.storage.local
    .get(ZERO_INDEXER_RUNTIME_STORAGE_KEY)
    .catch((): Record<string, unknown> => ({}))
  const existing = previous[ZERO_INDEXER_RUNTIME_STORAGE_KEY]
  const existingCheckedAt =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? (existing as { checkedAt?: unknown }).checkedAt
      : undefined
  await chrome.storage.local
    .set({
      [ZERO_INDEXER_RUNTIME_STORAGE_KEY]: {
        ...status,
        checkedAt: checkedAt ?? (typeof existingCheckedAt === 'number' ? existingCheckedAt : 0)
      }
    })
    .catch(() => {})
  return status
}

export function getZeroIndexerNodeStatus(refresh = false): Promise<ZeroIndexerNodeStatus> {
  if (!refresh) return statusFromLocal(DEFAULT_NETWORK)
  return refreshDedup.run(refreshZeroIndexerNodeStatus)
}

async function refreshZeroIndexerNodeStatus(): Promise<ZeroIndexerNodeStatus> {
  await refreshZeroIndexerRegistry(true)
  const registry = await readRegistry()
  const network = DEFAULT_NETWORK
  const preferencesAtProbeStart = await readPreferences()
  const endpoints = [
    ...registry.networks[network],
    ...preferencesAtProbeStart.networks[network].customEndpoints
  ]
  const outcomes = await Promise.all(
    endpoints.map(async endpoint => ({
      endpoint,
      probe: await probeZeroIndexerNode(endpoint, network)
    }))
  )

  return enqueue(async () => {
    const [preferences, enabled] = await Promise.all([readPreferences(), readZeroIndexerEnabled()])
    const status = buildZeroIndexerNodeStatus(network, enabled, preferences, registry)
    return saveStatus(applyZeroIndexerProbeResults(status, outcomes), Date.now())
  })
}

export function selectZeroIndexerNode(endpointId: string | null): Promise<ZeroIndexerNodeStatus> {
  return enqueue(async () => {
    if (endpointId !== null && typeof endpointId !== 'string') {
      throw new Error('Invalid ZeroIndexer endpoint')
    }
    const network = DEFAULT_NETWORK
    const [preferences, registry] = await Promise.all([readPreferences(), readRegistry()])
    const endpoints = [
      ...registry.networks[network],
      ...preferences.networks[network].customEndpoints
    ]
    if (endpointId !== null && !endpoints.some(endpoint => endpoint.id === endpointId)) {
      throw new Error('ZeroIndexer endpoint is no longer available')
    }
    preferences.networks[network].mode = endpointId === null ? 'auto' : 'fixed'
    preferences.networks[network].selectedEndpointId = endpointId
    await chrome.storage.local.set({ [ZERO_INDEXER_NODES_STORAGE_KEY]: preferences })
    return saveStatus(await statusFromLocal(network))
  })
}

export async function addCustomZeroIndexerNode(
  label: unknown,
  url: unknown
): Promise<ZeroIndexerNodeStatus> {
  const endpoint = createCustomZeroIndexerEndpoint(label, url)
  const [existingPreferences, existingRegistry] = await Promise.all([
    readPreferences(),
    readRegistry()
  ])
  const existing = [
    ...existingRegistry.networks[DEFAULT_NETWORK],
    ...existingPreferences.networks[DEFAULT_NETWORK].customEndpoints
  ]
  if (existing.some(item => normalizeZeroIndexerUrl(item.url) === endpoint.url)) {
    throw new NetworkSettingsError('networks.duplicateNode', 'Duplicate ZeroIndexer endpoint')
  }
  const latencyMs = await verifyZcashRpcEndpoint(endpoint, DEFAULT_NETWORK)
  return enqueue(async () => {
    const network = DEFAULT_NETWORK
    const [preferences, registry] = await Promise.all([readPreferences(), readRegistry()])
    const configured = [
      ...registry.networks[network],
      ...preferences.networks[network].customEndpoints
    ]
    if (configured.some(item => normalizeZeroIndexerUrl(item.url) === endpoint.url)) {
      throw new NetworkSettingsError('networks.duplicateNode', 'Duplicate ZeroIndexer endpoint')
    }
    preferences.networks[network].customEndpoints.push(endpoint)
    await chrome.storage.local.set({ [ZERO_INDEXER_NODES_STORAGE_KEY]: preferences })
    const status = await statusFromLocal(network)
    status.probes[endpoint.id] = { status: 'ok', latencyMs }
    return saveStatus(status, Date.now())
  })
}

export function removeCustomZeroIndexerNode(endpointId: string): Promise<ZeroIndexerNodeStatus> {
  return enqueue(async () => {
    const network = DEFAULT_NETWORK
    const preferences = await readPreferences()
    const current = preferences.networks[network]
    if (!current.customEndpoints.some(endpoint => endpoint.id === endpointId)) {
      throw new Error('Custom ZeroIndexer endpoint was not found')
    }
    current.customEndpoints = current.customEndpoints.filter(endpoint => endpoint.id !== endpointId)
    if (current.selectedEndpointId === endpointId) {
      current.mode = 'auto'
      current.selectedEndpointId = null
    }
    await chrome.storage.local.set({ [ZERO_INDEXER_NODES_STORAGE_KEY]: preferences })
    return saveStatus(await statusFromLocal(network))
  })
}

export async function getZeroIndexerBroadcastOptions(
  network: ZeroIndexerNetwork,
  enabled: boolean
): Promise<ZeroIndexerOptions | null> {
  if (!enabled) return null
  const [preferences, registry, runtime] = await Promise.all([
    readPreferences(),
    readRegistry(),
    chrome.storage.local
      .get(ZERO_INDEXER_RUNTIME_STORAGE_KEY)
      .catch((): Record<string, unknown> => ({}))
  ])
  const status = buildZeroIndexerNodeStatus(
    network,
    enabled,
    preferences,
    registry,
    parseFreshZeroIndexerNodeStatus(runtime[ZERO_INDEXER_RUNTIME_STORAGE_KEY], Date.now())
  )
  return projectZeroIndexerBroadcastOptions(status)
}
