import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import type { TransportRelayRequest } from '@/infrastructure/transport/private-fetch-relay'
import {
  describeTransportDestination,
  type TransportDestinationChain
} from '@/core/transport/protocol'
import { isUserAwaitedTransportKind } from '@/core/transport/route-policy'
import { ensureRpcEndpointPreferencesLoaded } from '@/infrastructure/chains/rpc-endpoints'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/infrastructure/chains/runtime-network'
import { forwardTransportPrivateFetchToOffscreen } from '@/infrastructure/worker/client'
import { buildRpcChainOptions } from '@/services/account/chain-settings-options'

/**
 * Every chain's RPC nodes as the network settings list them. The managed pool comes first: its
 * nodes are the ones a silent destination is compared with.
 */
function rpcNodesByChain(): TransportDestinationChain[] {
  const settings = getActiveChainEndpointSettings()
  return buildRpcChainOptions(settings).map(option => ({
    chainId: option.chainId,
    urls: [
      ...(option.presets ?? []).map(preset => preset.url),
      option.defaultUrl,
      ...(settings.savedRpcEndpoints ?? [])
        .filter(saved => saved.chainId === option.chainId)
        .map(saved => saved.rpc.url),
      ...settings.overrides
        .filter(override => override.chainId === option.chainId)
        .flatMap(override => (override.rpc ? [override.rpc.url] : []))
    ]
  }))
}

/**
 * Describes the destination of a routed request a user is waiting on, for the tunnel's host to
 * judge it by. The host has no access to settings, and whatever a page sent in its place is
 * dropped. The Zcash node the tunnel is prewarmed for stands in where a chain has no other node.
 */
async function withTransportDestination(
  request: TransportRelayRequest
): Promise<TransportRelayRequest> {
  const relayed: TransportRelayRequest = { ...request }
  delete relayed.destination
  if (!isUserAwaitedTransportKind(request.kind)) return relayed
  try {
    // A worker that just started may not have read the node pools and the user's settings yet.
    await ensureRpcEndpointPreferencesLoaded().catch(() => undefined)
    relayed.destination = describeTransportDestination(request.url, rpcNodesByChain(), [
      getNetworkConfig(DEFAULT_NETWORK).rpcUrl
    ])
  } catch {
    // The description only refines the notice; without it the request is sent as before.
  }
  return relayed
}

export async function forwardTransportPrivateFetch(
  request: TransportRelayRequest,
  signal: AbortSignal
) {
  return forwardTransportPrivateFetchToOffscreen(await withTransportDestination(request), signal)
}
