import { DEFAULT_NETWORK, getNetworkConfig } from '@/infrastructure/chains/runtime-network'
import { backgroundState } from '../bootstrap/runtime-state'
import { zeroIndexerUpdateQueue } from '../bootstrap/context'
import { applyZeroIndexerOptionsToActiveWorker } from '@/infrastructure/worker/client'
import {
  getZeroIndexerBroadcastOptions,
  refreshZeroIndexerRegistry
} from './zero-indexer-node-settings'
import { readZeroIndexerEnabled } from '@/infrastructure/chains/zero-indexer-preferences'
import { transportSendTimeout, readTransportRouting } from '@/infrastructure/transport/preferences'
import { routesThroughTunnel, transportPrewarmOrigins } from '@/core/transport/protocol'

export async function refreshManagedBroadcastNodes(): Promise<void> {
  if (backgroundState.networkRestartRequired) return
  const changed = await refreshZeroIndexerRegistry().catch(() => false)
  if (
    (changed || backgroundState.zeroIndexerRuntimePending) &&
    !backgroundState.networkRestartRequired
  ) {
    await enqueueZeroIndexerUpdate(applyLatestZeroIndexerRuntime)
  }
}

export function enqueueZeroIndexerUpdate<T>(operation: () => Promise<T>): Promise<T> {
  return zeroIndexerUpdateQueue.run(operation)
}

export async function getWorkerBroadcastOptions() {
  const options = await getZeroIndexerBroadcastOptions(
    DEFAULT_NETWORK,
    await readZeroIndexerEnabled()
  )
  return options && { ...options, ...(await transportSendTimeout()) }
}

export async function applyLatestZeroIndexerRuntime(): Promise<string | undefined> {
  try {
    await applyZeroIndexerOptionsToActiveWorker(DEFAULT_NETWORK, await getWorkerBroadcastOptions())
    backgroundState.zeroIndexerRuntimePending = false
    return undefined
  } catch {
    backgroundState.zeroIndexerRuntimePending = true
    return 'Saved. The active wallet will use this setting after it reconnects.'
  }
}

export function assertViewingKeyExportAvailable(signal?: AbortSignal): void {
  signal?.throwIfAborted()
  if (backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending) {
    throw new Error('Viewing key export was interrupted. Try again.')
  }
}

/** The Zcash destinations to prove ahead of routed requests; empty while nothing is routed. */
export async function getTransportPrewarmOrigins(): Promise<string[]> {
  const routing = await readTransportRouting()
  if (!routesThroughTunnel(routing)) return []
  const zeroIndexer = routing.groups.broadcast
    ? await readZeroIndexerEnabled()
        .then(enabled => getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled))
        .catch(() => null)
    : null
  // The ordinary RPC answers the fee quote and takes the broadcast a ZeroIndexer node does not,
  // so it is proven first and never waits behind a node the tunnel cannot reach.
  return transportPrewarmOrigins([
    getNetworkConfig(DEFAULT_NETWORK).rpcUrl,
    ...(zeroIndexer?.urls ?? [])
  ])
}
