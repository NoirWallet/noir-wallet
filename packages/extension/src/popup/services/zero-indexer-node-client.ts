import { request } from '@/lib/runtime-request'
import { runtimeReplyRecord } from '@/background/runtime/response'
import { parseZeroIndexerNodeStatus, type ZeroIndexerNodeStatus } from '@/core/zcash/zero-indexer'
import { getResponseErrorMessage } from '@/lib/errors'

type ZeroIndexerNodeMessage =
  | { type: 'network/privacy'; action: 'node-status'; refresh?: boolean }
  | { type: 'network/privacy'; action: 'select-node'; endpointId: string | null }
  | { type: 'network/privacy'; action: 'add-node'; label: string; url: string }
  | { type: 'network/privacy'; action: 'remove-node'; endpointId: string }

export interface ZeroIndexerNodeResult {
  status: ZeroIndexerNodeStatus
  warning?: string
}

export async function sendZeroIndexerNodeMessage(
  message: ZeroIndexerNodeMessage
): Promise<ZeroIndexerNodeResult> {
  const response: unknown = runtimeReplyRecord(await request(message))
  if (!response || typeof response !== 'object') throw new Error('Could not load broadcast nodes')
  const result = response as {
    success?: unknown
    status?: unknown
    warning?: unknown
  }
  if (result.success !== true) {
    throw new Error(getResponseErrorMessage(response) ?? 'Could not load broadcast nodes')
  }
  return {
    status: parseZeroIndexerNodeStatus(result.status),
    warning: typeof result.warning === 'string' ? result.warning : undefined
  }
}
