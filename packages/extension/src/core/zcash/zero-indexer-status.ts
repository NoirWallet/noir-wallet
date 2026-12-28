import {
  parseZeroIndexerNodeStatus,
  type ZeroIndexerEndpoint,
  type ZeroIndexerNetwork,
  type ZeroIndexerNodePreferences,
  type ZeroIndexerNodeStatus,
  type ZeroIndexerOptions,
  type ZeroIndexerRegistryDocument
} from './zero-indexer'

const PROBE_CACHE_MAX_AGE_MS = 5 * 60_000

export function buildZeroIndexerNodeStatus(
  network: ZeroIndexerNetwork,
  enabled: boolean,
  preferences: ZeroIndexerNodePreferences,
  registry: ZeroIndexerRegistryDocument,
  previous?: ZeroIndexerNodeStatus
): ZeroIndexerNodeStatus {
  const managedEndpoints = registry.networks[network]
  const customEndpoints = preferences.networks[network].customEndpoints
  const selectedEndpointId = preferences.networks[network].selectedEndpointId
  const selectedExists = [...managedEndpoints, ...customEndpoints].some(
    endpoint => endpoint.id === selectedEndpointId
  )
  const mode = preferences.networks[network].mode === 'fixed' && selectedExists ? 'fixed' : 'auto'
  const previousUrls = new Map(
    previous?.network === network
      ? [...previous.managedEndpoints, ...previous.customEndpoints].map(endpoint => [
          endpoint.id,
          endpoint.url
        ])
      : []
  )
  const probes: ZeroIndexerNodeStatus['probes'] = {}
  for (const endpoint of [...managedEndpoints, ...customEndpoints]) {
    const probe = previous?.probes[endpoint.id]
    if (probe && previousUrls.get(endpoint.id) === endpoint.url) probes[endpoint.id] = probe
  }
  const orderedEndpointIds =
    previous?.network === network &&
    JSON.stringify(previous.managedEndpoints) === JSON.stringify(managedEndpoints)
      ? previous.orderedEndpointIds
      : managedEndpoints.map(endpoint => endpoint.id)
  return parseZeroIndexerNodeStatus({
    network,
    enabled,
    mode,
    selectedEndpointId: mode === 'fixed' ? selectedEndpointId : null,
    managedEndpoints,
    customEndpoints,
    orderedEndpointIds,
    probes
  })
}

export function parseFreshZeroIndexerNodeStatus(
  value: unknown,
  now: number
): ZeroIndexerNodeStatus | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const checkedAt = (value as { checkedAt?: unknown }).checkedAt
  if (
    typeof checkedAt !== 'number' ||
    !Number.isFinite(checkedAt) ||
    checkedAt > now ||
    now - checkedAt > PROBE_CACHE_MAX_AGE_MS
  )
    return undefined
  try {
    return parseZeroIndexerNodeStatus(value)
  } catch {
    return undefined
  }
}

export function applyZeroIndexerProbeResults(
  status: ZeroIndexerNodeStatus,
  outcomes: readonly {
    endpoint: ZeroIndexerEndpoint
    probe: ZeroIndexerNodeStatus['probes'][string]
  }[]
): ZeroIndexerNodeStatus {
  const currentUrls = new Map(
    [...status.managedEndpoints, ...status.customEndpoints].map(endpoint => [
      endpoint.id,
      endpoint.url
    ])
  )
  const probes = { ...status.probes }
  for (const outcome of outcomes) {
    if (currentUrls.get(outcome.endpoint.id) === outcome.endpoint.url) {
      probes[outcome.endpoint.id] = outcome.probe
    }
  }
  const orderedEndpointIds = outcomes
    .filter(outcome =>
      status.managedEndpoints.some(endpoint => endpoint.id === outcome.endpoint.id)
    )
    .sort((left, right) => {
      const leftReachable = left.probe.status === 'ok'
      const rightReachable = right.probe.status === 'ok'
      if (leftReachable !== rightReachable) return leftReachable ? -1 : 1
      return (left.probe.latencyMs ?? Infinity) - (right.probe.latencyMs ?? Infinity)
    })
    .map(outcome => outcome.endpoint.id)
  return { ...status, probes, orderedEndpointIds }
}

export function projectZeroIndexerBroadcastOptions(
  status: ZeroIndexerNodeStatus
): ZeroIndexerOptions | null {
  if (status.mode === 'fixed') {
    const selected = [...status.managedEndpoints, ...status.customEndpoints].find(
      endpoint => endpoint.id === status.selectedEndpointId
    )
    return selected ? { urls: [selected.url] } : null
  }
  const managedById = new Map(status.managedEndpoints.map(endpoint => [endpoint.id, endpoint]))
  const urls = status.orderedEndpointIds
    .map(id => managedById.get(id)?.url)
    .filter((url): url is string => typeof url === 'string')
  return { urls }
}
