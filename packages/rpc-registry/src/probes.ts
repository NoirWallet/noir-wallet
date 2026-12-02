import {
  decodeBlockHeight,
  encodeBlockRangeRequest,
  encodeGrpcWebRequest,
  encodeSubtreeRootsRequest,
  parseGrpcWebResponse,
  validateSubtreeRoot
} from './grpc-web'
import {
  SUBTREE_POOLS,
  type CheckName,
  type ProbeAttempt,
  type ProbeResult,
  type RpcTarget,
  type SubtreePool
} from './types'
import { getMonitorTargets } from './registry'

const SERVICE_PATH = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const FAILURE_RETRY_COUNT = 2
const TARGET_CONCURRENCY = 5
const SUBTREE_SAMPLE_SIZE = 4
const MAINNET_HISTORY_FLOOR = { sapling: 1_000, orchard: 700 }
const RPC_REQUEST_BUDGET = 45

const CHECK_TIMEOUTS: Record<CheckName, number> = {
  GetLatestBlock: 8_000,
  GetBlockRange: 12_000,
  GetSubtreeRoots: 20_000
}

export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

interface RpcResponse {
  dataFrames: Uint8Array[]
}

export interface ProbeTimeouts {
  GetLatestBlock: number
  GetBlockRange: number
  GetSubtreeRoots: number
}

export function getRpcTargets(): RpcTarget[] {
  return getMonitorTargets().map(target => ({
    ...target,
    url: validateRpcUrl(target.url, `${target.chainId}:${target.id}`)
  }))
}

export async function probeAllTargets(
  targets: RpcTarget[],
  fetchFunction: FetchFunction = fetch,
  timeouts: ProbeTimeouts = CHECK_TIMEOUTS,
  fullHistory = false
): Promise<ProbeResult[]> {
  const results: ProbeResult[][] = []
  let nextIndex = 0
  let retrySlots = RPC_REQUEST_BUDGET - targets.length * (2 + SUBTREE_POOLS.length)
  const reserveRetry = () => {
    if (retrySlots <= 0) return false
    retrySlots -= 1
    return true
  }
  await Promise.all(
    Array.from({ length: Math.min(TARGET_CONCURRENCY, targets.length) }, async () => {
      while (nextIndex < targets.length) {
        const index = nextIndex++
        results[index] = await probeTarget(targets[index], fetchFunction, timeouts, {
          reserveRetry,
          fullHistory
        })
      }
    })
  )
  return results.flat()
}

export async function probeTarget(
  target: RpcTarget,
  fetchFunction: FetchFunction = fetch,
  timeouts: ProbeTimeouts = CHECK_TIMEOUTS,
  {
    reserveRetry = () => false,
    fullHistory = false
  }: {
    reserveRetry?: () => boolean
    fullHistory?: boolean
  } = {}
): Promise<ProbeResult[]> {
  const check = (method: CheckName, height?: number, pool?: SubtreePool) =>
    runWithRetries(
      () => probeCheck(target, method, height, fetchFunction, timeouts, pool, fullHistory),
      reserveRetry
    )
  const latest = await check('GetLatestBlock')

  let blockRange: ProbeResult
  if (latest.outcome === 'success' && latest.observedHeight !== undefined) {
    blockRange = await check('GetBlockRange', latest.observedHeight)
  } else {
    blockRange = {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check: 'GetBlockRange',
      outcome: 'skipped',
      attempts: 0,
      elapsedMs: 0,
      error: 'Skipped because GetLatestBlock failed'
    }
  }

  const results = [latest, blockRange]
  for (const pool of SUBTREE_POOLS) {
    results.push(await check('GetSubtreeRoots', latest.observedHeight, pool))
  }
  return results
}

async function runWithRetries(
  operation: () => Promise<ProbeResult>,
  reserveRetry: () => boolean
): Promise<ProbeResult> {
  const attemptDetails: ProbeAttempt[] = []
  let result = await operation()
  while (result.outcome !== 'skipped') {
    const { outcome, elapsedMs, error } = result
    attemptDetails.push({ outcome, elapsedMs, ...(error === undefined ? {} : { error }) })
    if (outcome === 'success' || attemptDetails.length > FAILURE_RETRY_COUNT || !reserveRetry())
      break
    result = await operation()
  }
  return { ...result, attempts: attemptDetails.length, attemptDetails }
}

async function probeCheck(
  target: RpcTarget,
  check: CheckName,
  observedHeight: number | undefined,
  fetchFunction: FetchFunction,
  timeouts: ProbeTimeouts,
  pool?: SubtreePool,
  fullHistory = false
): Promise<ProbeResult> {
  if (check === 'GetLatestBlock') {
    return runCheck(target, check, async () => {
      const response = await requestRpc(
        target,
        check,
        new Uint8Array(),
        timeouts[check],
        fetchFunction
      )
      if (response.dataFrames.length !== 1) {
        throw new Error(`Expected one BlockID data frame, received ${response.dataFrames.length}`)
      }
      return decodeBlockHeight(response.dataFrames[0])
    })
  }

  if (check === 'GetBlockRange') {
    if (observedHeight === undefined) {
      throw new Error('GetBlockRange retry requires an observed height')
    }
    const rangeHeight = Math.max(1, observedHeight - 10)
    const result = await runCheck(target, check, async () => {
      const response = await requestRpc(
        target,
        check,
        encodeBlockRangeRequest(rangeHeight),
        timeouts[check],
        fetchFunction
      )
      if (response.dataFrames.length === 0) {
        throw new Error(`No compact block returned for height ${rangeHeight}`)
      }
      return observedHeight
    })
    if (result.observedHeight === undefined) result.observedHeight = observedHeight
    return result
  }

  if (!pool) throw new Error('GetSubtreeRoots requires a shielded pool')
  const checkFullHistory = fullHistory && pool !== 'ironwood'
  const sampleSize = target.network === 'testnet' && pool === 'orchard' ? 3 : SUBTREE_SAMPLE_SIZE
  const minRoots =
    pool === 'ironwood'
      ? 0
      : checkFullHistory && target.network === 'mainnet'
        ? MAINNET_HISTORY_FLOOR[pool]
        : sampleSize
  const maxEntries = checkFullHistory ? 0 : sampleSize
  let rootCount: number | undefined
  const result = await runCheck(target, check, async () => {
    const { dataFrames } = await requestRpc(
      target,
      check,
      encodeSubtreeRootsRequest(pool, maxEntries),
      timeouts[check],
      fetchFunction
    )
    rootCount = dataFrames.length
    if (rootCount < minRoots || (maxEntries > 0 && rootCount > maxEntries)) {
      const expected = checkFullHistory
        ? `at least ${minRoots}`
        : minRoots === 0
          ? `at most ${maxEntries}`
          : `${minRoots}`
      throw new Error(`Expected ${expected} ${pool} subtree roots, received ${rootCount}`)
    }
    dataFrames.forEach(validateSubtreeRoot)
  })
  if (observedHeight !== undefined) result.observedHeight = observedHeight
  return { ...result, pool, rootCount, ...(checkFullHistory ? { fullHistory: true } : {}) }
}

async function requestRpc(
  target: RpcTarget,
  method: CheckName,
  payload: Uint8Array,
  timeoutMs: number,
  fetchFunction: FetchFunction
): Promise<RpcResponse> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFunction(`${target.url}${SERVICE_PATH}${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/grpc-web+proto',
        'x-grpc-web': '1'
      },
      body: encodeGrpcWebRequest(payload),
      redirect: 'manual',
      signal: controller.signal
    })

    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`HTTP ${response.status}`)
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (!/^application\/grpc-web(?:\+proto)?(?:;|$)/.test(contentType)) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`Unexpected content type: ${contentType || 'missing'}`)
    }

    const body = await readResponseBody(response, MAX_RESPONSE_BYTES)
    const parsed = parseGrpcWebResponse(body)
    return { dataFrames: parsed.dataFrames }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Timed out after ${timeoutMs}ms`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function runCheck(
  target: RpcTarget,
  check: CheckName,
  operation: () => Promise<number | void>
): Promise<ProbeResult> {
  const startedAt = Date.now()
  try {
    const observedHeight = await operation()
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'success',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      ...(observedHeight === undefined ? {} : { observedHeight })
    }
  } catch (error) {
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'failure',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      error: safeErrorMessage(error)
    }
  }
}

async function readResponseBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    throw new Error('Missing response body')
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.length
      if (totalBytes > maxBytes) {
        throw new Error(`Response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

function validateRpcUrl(value: string, variableName: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${variableName} must be a valid URL`)
  }

  if (url.protocol !== 'https:') {
    throw new Error(`${variableName} must use HTTPS`)
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${variableName} must not contain credentials, a query, or a fragment`)
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`${variableName} must not contain a path`)
  }
  return url.origin
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}
