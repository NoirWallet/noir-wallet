import { serveTransportProvider } from '../../transport-provider'
import {
  TRANSPORT_DESTINATION_REJECTED_ERROR,
  type TransportFetchRequest,
  type TransportFetchResponse,
  type TransportSession
} from '@/core/transport/protocol'
import { readBoundedResponseBytes } from '@/lib/fetch/response'

type MixFetchModule = typeof import('@nymproject/mix-fetch')
const MAX_NYM_RESPONSE_BYTES = 32 * 1024 * 1024

/**
 * The TLS alerts a server sends only while the connection is being negotiated, when it shares
 * no application protocol, version or cipher suite with the tunnel. mixFetch speaks HTTP/1.1
 * only, so a server that offers nothing but HTTP/2 answers every exit this way.
 */
const TLS_NEGOTIATION_REFUSED =
  /received fatal alert: (?:NoApplicationProtocol|ProtocolVersion|HandshakeFailure)\b/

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
  }).catch((error: unknown) => {
    if (error instanceof Error && TLS_NEGOTIATION_REFUSED.test(error.message)) {
      throw new Error(`${TRANSPORT_DESTINATION_REJECTED_ERROR}: ${error.message}`)
    }
    throw error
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
