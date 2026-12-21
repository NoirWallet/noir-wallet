import { serveTransportProvider } from '../../transport-provider'
import type {
  TransportFetchRequest,
  TransportFetchResponse,
  TransportSession
} from '@/core/transport/protocol'
import { readBoundedResponseBytes } from '@/lib/fetch/response'

type MixFetchModule = typeof import('@nymproject/mix-fetch')
const MAX_NYM_RESPONSE_BYTES = 32 * 1024 * 1024

let mixFetchModule: Promise<MixFetchModule> | null = null

// The WASM tunnel is several megabytes; load it only once the host asks for a tunnel.
function loadMixFetch(): Promise<MixFetchModule> {
  mixFetchModule ??= import('@nymproject/mix-fetch').catch(error => {
    mixFetchModule = null
    throw error
  })
  return mixFetchModule
}

async function forward(request: TransportFetchRequest): Promise<TransportFetchResponse> {
  const { mixFetch } = await loadMixFetch()
  // mixFetch structured-clones init into its Worker: plain headers, no AbortSignal.
  const response = await mixFetch(request.url, {
    method: request.method,
    headers: Object.fromEntries(request.headers),
    ...(request.body ? { body: request.body } : {})
  })
  return {
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: await readBoundedResponseBytes(response, MAX_NYM_RESPONSE_BYTES)
  }
}

const storagePrefix = 'wasm-client-storage-'

async function setup({ clientId, storagePassphrase }: TransportSession): Promise<void> {
  const { setupMixTunnel } = await loadMixFetch()
  const databases = await indexedDB.databases().catch(() => [])
  for (const { name } of databases) {
    if (name?.startsWith(storagePrefix) && name !== storagePrefix + clientId) {
      indexedDB.deleteDatabase(name)
    }
  }
  await setupMixTunnel({ clientId, storagePassphrase, dnsTimeoutMs: 20_000 })
}

serveTransportProvider({ setup, fetch: forward })
