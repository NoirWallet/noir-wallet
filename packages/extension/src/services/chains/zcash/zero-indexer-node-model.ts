import { normalizeZeroIndexerUrl, type ZeroIndexerNodeStatus } from '@/core/zcash/zero-indexer'

export function selectedZeroIndexerNodeLabel(status: ZeroIndexerNodeStatus | null): string {
  if (!status || status.mode === 'auto') return 'Auto'
  return (
    [...status.managedEndpoints, ...status.customEndpoints].find(
      endpoint => endpoint.id === status.selectedEndpointId
    )?.label ?? 'Auto'
  )
}

export function validateZeroIndexerNodeUrl(value: string) {
  const input = value.trim()
  if (!input) return 'networks.enterUrl'
  try {
    normalizeZeroIndexerUrl(input)
  } catch {
    return 'networks.invalidNodeUrl'
  }
  return null
}
