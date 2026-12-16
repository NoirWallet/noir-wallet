import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import type { ActivityItem, ActivityScope } from '@/core/activity'
import { parseAssetId } from '@/core/chains/registry'
import { DedupPromise } from '@/lib/async-utils'
import { FetchError, FetchResponseTooLargeError, FetchTimeoutError, request } from '@/lib/fetch'
import {
  mapEvmIndexedActivity,
  indexedTokenMetadata,
  indexedTransferLogIndex,
  EVM_ACTIVITY_ITEM_LIMIT,
  EVM_HISTORY_LIMIT,
  type EvmConfirmedReplacement,
  type FindEvmConfirmedReplacementInput,
  type IndexedTokenTransfer,
  type IndexedTransaction
} from './evm-indexed-activity'
import { EvmRpcError } from './evm-rpc-client'

const MAXIMUM_RESPONSE_BYTES = 8 * 1024 * 1024
const UINT256_LIMIT = 1n << 256n
const PAGE_LIMITS = { transactions: 200, transfers: 2_000 }
const CAPABILITIES_TTL_MS = 5 * 60_000
const CAPABILITIES_RETRY_MS = 60_000
const CAPABILITIES_MAX_AGE_MS = 60 * 60_000

type HistoryKind = keyof typeof PAGE_LIMITS

interface HistoryQuery {
  readonly kind: HistoryKind
  readonly chainIds: readonly string[]
  readonly address: string
  readonly fromBlock?: number
  readonly cursor?: string
}

export interface EvmHistoryChain {
  readonly chainId: string
  readonly nativeAssetId: string
}

export interface EvmHistoryTarget {
  readonly chainId: string
  readonly scope: ActivityScope
  readonly address: string
  readonly fromBlock?: number
  readonly historyPageCount?: number
}

export type EvmHistoryResult =
  | {
      readonly items: readonly ActivityItem[]
      readonly partial: boolean
      readonly hasMore?: boolean
      readonly retrySingleChain?: boolean
    }
  | { readonly incomplete: true; readonly retrySingleChain: boolean }
  | { readonly error: unknown }

export interface EvmHistoryClient {
  readonly readAddressActivities: (
    targets: readonly EvmHistoryTarget[],
    signal?: AbortSignal
  ) => Promise<ReadonlyMap<string, EvmHistoryResult>>
  readonly findConfirmedReplacement: (
    chainId: string,
    input: FindEvmConfirmedReplacementInput
  ) => Promise<EvmConfirmedReplacement | null>
}

function invalid(label: string): never {
  throw new EvmRpcError('invalid-response', `Invalid EVM ${label}`)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(label)
  return value as Record<string, unknown>
}

function address(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) invalid(label)
  return value.toLowerCase()
}

function hash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) invalid(label)
  return value.toLowerCase()
}

function safeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(label)
  return value
}

function quantity(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value)) invalid(label)
  if (BigInt(value) >= UINT256_LIMIT) invalid(label)
  return value
}

function parseTransaction(tx: Record<string, unknown>): IndexedTransaction {
  if (typeof tx.failed !== 'boolean') invalid('transaction status')
  if (typeof tx.input !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(tx.input)) {
    invalid('transaction input')
  }
  const recipient = tx.to === undefined ? undefined : address(tx.to, 'recipient')
  return Object.freeze({
    transactionHash: hash(tx.transactionHash, 'transaction hash'),
    blockHash: hash(tx.blockHash, 'block hash'),
    blockHeight: safeNumber(tx.blockHeight, 'block height'),
    confirmations: 0,
    from: address(tx.from, 'sender'),
    ...(recipient ? { to: recipient } : {}),
    valueRaw: quantity(tx.valueRaw, 'transaction value'),
    gasPriceRaw: quantity(tx.gasPriceRaw, 'gas price'),
    gasUsed: quantity(tx.gasUsed, 'gas used'),
    nonce: quantity(tx.nonce, 'nonce'),
    timestamp: safeNumber(tx.timestamp, 'timestamp'),
    failed: tx.failed,
    input: tx.input.toLowerCase()
  })
}

function parseTransfer(transfer: Record<string, unknown>, chainId: string): IndexedTokenTransfer {
  const contract = address(transfer.contractAddress, 'token contract')
  const metadata = indexedTokenMetadata(transfer.symbol, transfer.decimals)
  const logIndex = indexedTransferLogIndex(transfer.logIndex)
  return Object.freeze({
    transactionHash: hash(transfer.transactionHash, 'token transaction hash'),
    blockHeight: safeNumber(transfer.blockHeight, 'token block height'),
    confirmations: 0,
    from: address(transfer.from, 'token sender'),
    to: address(transfer.to, 'token recipient'),
    amountRaw: quantity(transfer.amountRaw, 'token amount'),
    ...(logIndex === undefined ? {} : { logIndex }),
    timestamp: safeNumber(transfer.timestamp, 'token timestamp'),
    assetId: parseAssetId(`${chainId}/erc20:${contract}`).id,
    ...(metadata && { metadata })
  })
}

function parsePage(value: unknown, query: HistoryQuery) {
  const result = record(value, 'history page')
  if (
    result.version !== 1 ||
    !Array.isArray(result.items) ||
    result.items.length > PAGE_LIMITS[query.kind]
  ) {
    invalid('history page')
  }
  const nextCursor = result.nextCursor
  if (
    nextCursor !== undefined &&
    (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 1024)
  ) {
    invalid('history cursor')
  }
  const failures = result.failedChainIds === undefined ? [] : result.failedChainIds
  if (
    !Array.isArray(failures) ||
    failures.length > query.chainIds.length ||
    failures.some(chainId => !query.chainIds.includes(chainId))
  ) {
    invalid('history failure list')
  }
  const items = result.items.map(value => {
    const item = record(value, 'history item')
    if (typeof item.chainId !== 'string' || !query.chainIds.includes(item.chainId))
      invalid('history chain')
    return item
  })
  return { items, nextCursor, failedChainIds: new Set<string>(failures) }
}

function parseOrigin(value: string): string {
  const url = new URL(value)
  const localDevelopment =
    url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  if (
    (url.protocol !== 'https:' && !localDevelopment) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('EVM history origin must be credential-free HTTPS')
  }
  return url.toString()
}

function isHistoryChainId(value: unknown): value is string {
  return typeof value === 'string' && /^eip155:[1-9]\d*$/.test(value)
}

export function createEvmHistoryCapabilities(
  origin: string,
  fetcher?: typeof fetch,
  now: () => number = Date.now
) {
  const endpoint = new URL('/v1/history/capabilities', parseOrigin(origin))
  const pending = new DedupPromise<ReadonlySet<string>>()
  let supported: ReadonlySet<string> = new Set()
  let refreshAt = 0
  let expiresAt = 0

  return async (): Promise<ReadonlySet<string>> => {
    if (now() < refreshAt) return supported
    return pending.run(async () => {
      try {
        const response = await request(endpoint, {
          timeoutMs: 3_000,
          maxBytes: 16 * 1024,
          fetcher
        })
        const { version, chainIds } = record(response, 'history capabilities')
        if (
          version !== 1 ||
          !Array.isArray(chainIds) ||
          !chainIds.every(isHistoryChainId) ||
          new Set(chainIds).size !== chainIds.length
        )
          invalid('history capabilities')
        supported = new Set(chainIds)
        refreshAt = now() + CAPABILITIES_TTL_MS
        expiresAt = now() + CAPABILITIES_MAX_AGE_MS
      } catch {
        const failedAt = now()
        if (failedAt >= expiresAt) supported = new Set()
        refreshAt = failedAt + CAPABILITIES_RETRY_MS
        if (supported.size) refreshAt = Math.min(refreshAt, expiresAt)
      }
      return supported
    })
  }
}

export function createEvmHistoryClient(
  originValue: string,
  chains: readonly EvmHistoryChain[],
  fetchImplementation?: typeof fetch
): EvmHistoryClient {
  const endpoint = new URL('/v1/history', parseOrigin(originValue))
  const byChainId = new Map(chains.map(chain => [chain.chainId, chain] as const))
  if (byChainId.size !== chains.length || chains.some(chain => !isHistoryChainId(chain.chainId))) {
    throw new Error('Invalid EVM history chain inventory')
  }

  async function requestPage(query: HistoryQuery, signal?: AbortSignal) {
    try {
      const response = await request(endpoint, {
        json: query,
        signal,
        timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        maxBytes: MAXIMUM_RESPONSE_BYTES,
        fetcher: fetchImplementation,
        responseType: 'response',
        acceptHttpErrors: 'status-only'
      })
      if (!response.ok) {
        if (response.status === 429)
          throw new EvmRpcError('rate-limited', 'EVM history rate limit exceeded')
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          throw new EvmRpcError('invalid-response', 'EVM history request was rejected')
        }
        throw new EvmRpcError('network-unavailable', 'EVM history endpoint is unavailable')
      }
      let decoded: unknown
      try {
        decoded = await response.json()
      } catch {
        invalid('JSON response')
      }
      return parsePage(decoded, query)
    } catch (error) {
      if (error instanceof EvmRpcError || !FetchError.canRetry(error)) throw error
      if (signal?.aborted || error instanceof FetchTimeoutError) {
        throw new EvmRpcError(
          signal?.aborted ? 'cancelled' : 'timeout',
          signal?.aborted ? 'EVM history request was cancelled' : 'EVM history request timed out'
        )
      }
      if (error instanceof FetchResponseTooLargeError) {
        throw new EvmRpcError('invalid-response', 'EVM history response is too large')
      }
      throw new EvmRpcError('network-unavailable', 'EVM history request failed')
    }
  }

  async function readAddressActivities(
    targets: readonly EvmHistoryTarget[],
    signal?: AbortSignal
  ): Promise<ReadonlyMap<string, EvmHistoryResult>> {
    if (targets.length === 0) return new Map()
    const chainIds = targets.map(target => target.chainId)
    if (new Set(chainIds).size !== targets.length || targets.length > 16)
      throw new Error('Invalid EVM history batch')
    const firstAddress = address(targets[0].address, 'wallet address')
    const historyPageCount = targets[0].historyPageCount ?? 1
    if (
      !Number.isSafeInteger(historyPageCount) ||
      historyPageCount < 1 ||
      historyPageCount > 10 ||
      (historyPageCount > 1 && targets.length !== 1)
    ) {
      throw new Error('Invalid EVM history page count')
    }
    for (const target of targets) {
      if (
        !byChainId.has(target.chainId) ||
        address(target.address, 'wallet address') !== firstAddress
      ) {
        throw new Error('EVM history batch must share one address and configured chains')
      }
      if (
        target.fromBlock !== undefined &&
        (!Number.isSafeInteger(target.fromBlock) || target.fromBlock < 0)
      ) {
        throw new Error('Invalid EVM history start block')
      }
      if ((target.historyPageCount ?? 1) !== historyPageCount) {
        throw new Error('EVM history batch must share one page count')
      }
    }
    const fromBlock = targets.every(target => target.fromBlock !== undefined)
      ? Math.min(...targets.map(target => target.fromBlock as number))
      : undefined
    async function readPages(kind: HistoryKind) {
      const items: Record<string, unknown>[] = []
      const seenCursors = new Set<string>()
      let cursor: string | undefined
      for (let page = 1; ; page++) {
        const result = await requestPage(
          { kind, chainIds, address: firstAddress, fromBlock, cursor },
          signal
        )
        items.push(...result.items)
        cursor = result.nextCursor
        if (cursor && seenCursors.has(cursor)) invalid('repeated history cursor')
        if (!cursor || page >= historyPageCount || result.failedChainIds.size > 0) {
          return { items, partial: !!cursor, failedChainIds: result.failedChainIds }
        }
        seenCursors.add(cursor)
      }
    }
    const [native, tokens] = await Promise.allSettled([
      readPages('transactions'),
      readPages('transfers')
    ])
    const output = new Map<string, EvmHistoryResult>()
    if (signal?.aborted) {
      for (const target of targets) {
        output.set(target.chainId, {
          error: new EvmRpcError('cancelled', 'EVM history request was cancelled')
        })
      }
      return output
    }
    if (native.status === 'rejected' && tokens.status === 'rejected') {
      const error = FetchError.canRetry(tokens.reason) ? native.reason : tokens.reason
      for (const target of targets) output.set(target.chainId, { error })
      return output
    }
    for (const branch of [native, tokens]) {
      if (
        branch.status === 'rejected' &&
        (historyPageCount > 1 || branch.reason?.code === 'invalid-response')
      ) {
        for (const target of targets) output.set(target.chainId, { error: branch.reason })
        return output
      }
    }
    const branchFailed = native.status === 'rejected' || tokens.status === 'rejected'
    const pageTruncated =
      (native.status === 'fulfilled' && native.value.partial) ||
      (tokens.status === 'fulfilled' && tokens.value.partial)
    const retrySharedFailure =
      targets.length > 1 &&
      [native, tokens].some(
        branch =>
          branch.status === 'rejected' &&
          branch.reason instanceof EvmRpcError &&
          (branch.reason.code === 'network-unavailable' || branch.reason.code === 'timeout')
      )
    const partial = branchFailed || pageTruncated
    for (const target of targets) {
      const chain = byChainId.get(target.chainId)!
      try {
        if (
          [native, tokens].some(
            branch =>
              branch.status === 'fulfilled' && branch.value.failedChainIds.has(target.chainId)
          )
        )
          invalid('chain history')
        const normalTransactions =
          native.status === 'fulfilled'
            ? native.value.items
                .filter(item => item.chainId === target.chainId)
                .map(parseTransaction)
            : []
        const tokenTransfers =
          tokens.status === 'fulfilled'
            ? tokens.value.items
                .filter(item => item.chainId === target.chainId)
                .map(item => parseTransfer(item, chain.chainId))
            : []
        const items = mapEvmIndexedActivity({
          request: target,
          chainId: target.chainId,
          nativeAssetId: chain.nativeAssetId,
          normalTransactions,
          tokenTransfers,
          sourcePartial: partial,
          itemLimit: historyPageCount > 1 ? EVM_ACTIVITY_ITEM_LIMIT : undefined
        })
        if (items.length === 0 && partial) {
          output.set(target.chainId, {
            incomplete: true,
            retrySingleChain: (pageTruncated && !branchFailed) || retrySharedFailure
          })
        } else {
          output.set(target.chainId, {
            items,
            partial,
            retrySingleChain: retrySharedFailure,
            hasMore:
              historyPageCount > 1 && items.length >= EVM_ACTIVITY_ITEM_LIMIT
                ? false
                : partial || items.length >= EVM_HISTORY_LIMIT
          })
        }
      } catch (error) {
        output.set(target.chainId, { error })
      }
    }
    return output
  }

  async function findConfirmedReplacement(
    chainId: string,
    input: FindEvmConfirmedReplacementInput
  ): Promise<EvmConfirmedReplacement | null> {
    if (!byChainId.has(chainId)) throw new Error('Unsupported EVM history chain')
    const sender = address(input.sender, 'replacement sender')
    const excluded = hash(input.excludedTransactionHash, 'replacement transaction hash')
    const nonce = quantity(input.nonce, 'replacement nonce')
    const page = await requestPage(
      { kind: 'transactions', chainIds: [chainId], address: sender },
      input.signal
    )
    if (page.failedChainIds.has(chainId)) invalid('replacement history')
    for (const item of page.items) {
      const tx = parseTransaction(item)
      if (tx.from === sender && tx.nonce === nonce && tx.transactionHash !== excluded) {
        return Object.freeze({
          transactionHash: tx.transactionHash,
          blockHash: tx.blockHash,
          blockHeight: tx.blockHeight,
          confirmedAt: tx.timestamp
        })
      }
    }
    return null
  }

  return Object.freeze({ readAddressActivities, findConfirmedReplacement })
}
