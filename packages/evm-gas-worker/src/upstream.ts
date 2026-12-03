import { MAX_UPSTREAM_BYTES, PIMLICO_RPC_ORIGIN } from './constants'
import { GasWorkerError } from './errors'
import { isRecord } from './hex'
import { GAS_METHOD_TIMEOUT_MS, type GasRpcMethod, type ValidatedGasRpc } from './policy'
import { readBoundedBody } from './read-bounded-body'
import { publicUpstreamMessage, sanitizeUpstreamResult } from './result'

export interface UpstreamDependencies {
  readonly fetch?: typeof fetch
  readonly timeouts?: Partial<Record<GasRpcMethod, number>>
}

export function isPimlicoApiKey(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{8,512}$/.test(value) && !/[/?#&%]/.test(value)
}

/** Builds the upstream URL. Callers must not write this value into a response, header, or log. */
export function pimlicoRpcUrl(numericChainId: string, apiKey: string): string {
  if (!/^[1-9][0-9]{0,9}$/.test(numericChainId) || !isPimlicoApiKey(apiKey)) {
    throw new GasWorkerError(503, 'unavailable', 'Service unavailable')
  }
  const url = new URL(`${PIMLICO_RPC_ORIGIN}/v2/${numericChainId}/rpc`)
  url.searchParams.set('apikey', apiKey)
  return url.toString()
}

export async function forwardGasRpc(
  validated: ValidatedGasRpc,
  apiKey: string,
  signal: AbortSignal | undefined,
  dependencies: UpstreamDependencies = {}
): Promise<unknown> {
  const timeoutMs =
    dependencies.timeouts?.[validated.method] ?? GAS_METHOD_TIMEOUT_MS[validated.method]
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const fetchImpl = dependencies.fetch ?? fetch
    const response = await fetchImpl(pimlicoRpcUrl(validated.numericChainId, apiKey), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: validated.id,
        method: validated.method,
        params: validated.params
      }),
      redirect: 'manual',
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    })
    return await readUpstream(response, validated, apiKey)
  } catch (error) {
    if (error instanceof GasWorkerError) throw error
    if (controller.signal.aborted) {
      throw new GasWorkerError(504, 'upstream-timeout', 'Upstream request timed out')
    }
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream request failed')
  } finally {
    clearTimeout(timer)
  }
}

async function readUpstream(
  response: Response,
  validated: ValidatedGasRpc,
  apiKey: string
): Promise<unknown> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {})
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream request failed')
  }
  if (response.status === 429) {
    const retryAfter = safeRetryAfter(response.headers.get('retry-after'))
    await response.body?.cancel().catch(() => {})
    throw new GasWorkerError(
      429,
      'upstream-rate-limited',
      'Upstream rate limit exceeded',
      retryAfter ?? undefined
    )
  }
  let text: string
  try {
    const bytes = await readBoundedBody(response, MAX_UPSTREAM_BYTES, () => {
      return new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
    })
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch (error) {
    if (error instanceof GasWorkerError) throw error
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
  }
  if (!isRecord(parsed) || parsed.jsonrpc !== '2.0' || !sameId(parsed.id, validated.id)) {
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
  }
  if ('error' in parsed) {
    if ('result' in parsed || !isRecord(parsed.error) || typeof parsed.error.code !== 'number') {
      throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
    }
    // Bundler rejections such as AA23 are deterministic. Keep them off 5xx so clients do not retry.
    throw new GasWorkerError(
      400,
      'upstream-rejected',
      publicUpstreamMessage(parsed.error.message, apiKey)
    )
  }
  if (response.status !== 200 || !('result' in parsed)) {
    throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream request failed')
  }
  return sanitizeUpstreamResult(validated, parsed.result, apiKey)
}

function sameId(actual: unknown, expected: ValidatedGasRpc['id']): boolean {
  return actual === expected
}

function safeRetryAfter(value: string | null): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^\d{1,4}$/.test(trimmed)) return null
  return trimmed
}
