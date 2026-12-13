import { fetchWithTimeout } from '@/lib/fetch-utils'

const PROBE_TIMEOUT_MS = 3_000
const GRPC_NOT_FOUND = '5'

async function readProbeStatus(response: Response): Promise<string | null> {
  const body = new Uint8Array(await response.arrayBuffer())
  if (body.length === 0) return response.headers.get('grpc-status')
  if (body.length < 5 || body[0] !== 0x80) return null
  const trailerLength = new DataView(body.buffer).getUint32(1)
  if (trailerLength !== body.length - 5) return null
  const trailers = new TextDecoder().decode(body.subarray(5))
  return /^grpc-status:[ \t]*(\d+)[ \t]*\r?$/im.exec(trailers)?.[1] ?? null
}

export async function probeZeroIndexerEndpoint(baseUrl: string): Promise<number> {
  const started = performance.now()
  const emptyHashRequest = new Uint8Array(39)
  emptyHashRequest.set([0, 0, 0, 0, 34, 0x1a, 32])
  const response = await fetchWithTimeout(
    `${baseUrl}/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetTransaction`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
      body: emptyHashRequest,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      timeoutMs: PROBE_TIMEOUT_MS,
      maxBytes: 4_096,
      acceptHttpErrors: 'status-only'
    }
  )
  if (
    !response.ok ||
    !response.headers.get('content-type')?.startsWith('application/grpc-web') ||
    (await readProbeStatus(response)) !== GRPC_NOT_FOUND
  ) {
    throw new Error('ZeroIndexer transaction lookup is unavailable')
  }
  return Math.max(0, Math.round(performance.now() - started))
}
