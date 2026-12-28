import { ZERO_INDEXER_REGISTRY_URL } from '@/config/zero-indexer'
import {
  parseZeroIndexerRegistryDocument,
  type ZeroIndexerEndpoint,
  type ZeroIndexerNetwork,
  type ZeroIndexerNodeStatus,
  type ZeroIndexerRegistryDocument
} from '@/core/zcash/zero-indexer'
import {
  attestZcashLightwalletdEndpoint,
  probeZeroIndexerEndpoint
} from '@/infrastructure/chains/zcash/lightwalletd-client'
import { request } from '@/lib/fetch'

const REGISTRY_TIMEOUT_MS = 3_000

export async function fetchZeroIndexerRegistry(): Promise<ZeroIndexerRegistryDocument> {
  const document = await request(ZERO_INDEXER_REGISTRY_URL, {
    timeoutMs: REGISTRY_TIMEOUT_MS
  })
  const parsed = parseZeroIndexerRegistryDocument(document)
  if (!parsed) throw new Error('ZeroIndexer registry returned an invalid document')
  return parsed
}

export async function verifyZcashRpcEndpoint(
  endpoint: { url: string },
  network: ZeroIndexerNetwork
): Promise<number> {
  const started = performance.now()
  await attestZcashLightwalletdEndpoint({ baseUrl: endpoint.url, network })
  return Math.max(0, Math.round(performance.now() - started))
}

export async function probeZeroIndexerNode(
  endpoint: ZeroIndexerEndpoint,
  network: ZeroIndexerNetwork
): Promise<ZeroIndexerNodeStatus['probes'][string]> {
  try {
    const latencyMs = endpoint.id.startsWith('custom:')
      ? await verifyZcashRpcEndpoint(endpoint, network)
      : await probeZeroIndexerEndpoint(endpoint.url)
    return { status: 'ok', latencyMs }
  } catch {
    return { status: 'unreachable' }
  }
}
