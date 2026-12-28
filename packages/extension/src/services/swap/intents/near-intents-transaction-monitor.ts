import { mapWithConcurrency } from '@/lib/async-utils'
import { isPlainRecord as isRecord } from '@/lib/record'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import {
  parseTransactionEventId,
  type NearIntentsTransactionBinding,
  type TransactionAccountScope,
  type TransactionGraph
} from '@/core/transactions/domain'
import {
  getNearIntentsSettlementBinding,
  resolveNearIntentsDestinationSettlement,
  resolveNearIntentsSettlement,
  type NearIntentsDestinationObservation,
  type NearIntentsSettlementUpdate,
  type NearIntentsStatusObservation
} from '@/core/transactions/near-intents-settlement'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import { parseConfidentialOneClickStatus } from '@/services/clients/near-intents/confidential/funding-api'
import { parseSwapStatusResponse } from '@/services/clients/near-intents/one-click/response'

const TERMINAL_PROTOCOL_STATUSES = Object.freeze(['SUCCESS', 'REFUNDED', 'FAILED'] as const)
type TerminalProtocolStatus = (typeof TERMINAL_PROTOCOL_STATUSES)[number]

export interface NearIntentsTransactionMonitorOptions {
  readonly repository: TransactionRepository
  readonly fetchStatus: (
    depositAddress: string,
    binding: NearIntentsTransactionBinding,
    scope: TransactionAccountScope
  ) => Promise<NearIntentsStatusObservation | null>
  readonly observeDestination?: (
    chainId: string,
    transactionHash: string
  ) => Promise<NearIntentsDestinationObservation | null>
  readonly now?: () => number
  readonly createId?: () => string
  readonly concurrency?: number
}

export interface NearIntentsTransactionMonitorResult {
  readonly checked: number
  readonly applied: number
  readonly unchanged: number
  readonly pending: number
  readonly errors: number
}

function parseHashList(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error(`Invalid ${label}`)
  const hashes = value.map(hash => {
    if (
      typeof hash !== 'string' ||
      hash.length === 0 ||
      hash.length > 512 ||
      hash.trim() !== hash ||
      /[\u0000-\u001f\u007f-\u009f]/.test(hash)
    ) {
      throw new Error(`Invalid ${label}`)
    }
    return hash
  })
  if (new Set(hashes).size !== hashes.length) throw new Error(`Duplicate ${label}`)
  return Object.freeze(hashes)
}

function parseNearIntentsStatusObservation(value: unknown): NearIntentsStatusObservation {
  if (!isRecord(value)) throw new Error('Invalid Near Intents status observation')
  const allowed = new Set([
    'status',
    'originAsset',
    'destinationAsset',
    'amountOutFormatted',
    'amountOutRaw',
    'originTransactionHashes',
    'destinationTransactionHashes'
  ])
  if (Object.keys(value).some(key => !allowed.has(key))) {
    throw new Error('Near Intents status observation has invalid fields')
  }
  const status = TERMINAL_PROTOCOL_STATUSES.includes(value.status as TerminalProtocolStatus)
    ? (value.status as TerminalProtocolStatus)
    : value.status === 'PENDING'
      ? 'PENDING'
      : null
  if (!status) throw new Error('Invalid Near Intents status')
  if (
    value.amountOutRaw !== undefined &&
    (typeof value.amountOutRaw !== 'string' || !/^[0-9]{1,78}$/.test(value.amountOutRaw))
  ) {
    throw new Error('Invalid Near Intents raw output amount')
  }
  const parseOptionalString = (candidate: unknown, label: string): string | undefined => {
    if (candidate === undefined) return undefined
    if (
      typeof candidate !== 'string' ||
      candidate.length === 0 ||
      candidate.length > 512 ||
      candidate.trim() !== candidate
    ) {
      throw new Error(`Invalid ${label}`)
    }
    return candidate
  }
  return Object.freeze({
    status,
    ...(value.amountOutRaw === undefined ? {} : { amountOutRaw: value.amountOutRaw as string }),
    ...(value.originAsset === undefined
      ? {}
      : { originAsset: parseOptionalString(value.originAsset, 'origin asset') }),
    ...(value.destinationAsset === undefined
      ? {}
      : { destinationAsset: parseOptionalString(value.destinationAsset, 'destination asset') }),
    ...(value.amountOutFormatted === undefined
      ? {}
      : { amountOutFormatted: parseOptionalString(value.amountOutFormatted, 'output amount') }),
    originTransactionHashes: parseHashList(
      value.originTransactionHashes ?? [],
      'origin transaction hashes'
    ),
    destinationTransactionHashes: parseHashList(
      value.destinationTransactionHashes ?? [],
      'destination transaction hashes'
    )
  })
}

export function parseNearIntentsSettlementStatus(
  value: unknown,
  binding: NearIntentsTransactionBinding
): NearIntentsStatusObservation {
  if (binding.userAction === 'transfer') {
    const status = parseConfidentialOneClickStatus(
      value,
      binding.depositAddress,
      binding.depositMemo
    )
    const normalized = status.status.toUpperCase()
    return parseNearIntentsStatusObservation({
      status:
        normalized === 'SUCCESS' || normalized === 'COMPLETED'
          ? 'SUCCESS'
          : normalized === 'REFUNDED' || normalized === 'FAILED'
            ? normalized
            : 'PENDING',
      ...(status.settledAmountOutRaw === undefined
        ? {}
        : { amountOutRaw: status.settledAmountOutRaw }),
      originTransactionHashes: [],
      destinationTransactionHashes: status.transactionHash ? [status.transactionHash] : []
    })
  }
  const status = parseSwapStatusResponse(value)
  return parseNearIntentsStatusObservation({
    status: TERMINAL_PROTOCOL_STATUSES.includes(status.status as TerminalProtocolStatus)
      ? status.status
      : 'PENDING',
    ...(status.originAsset === undefined ? {} : { originAsset: status.originAsset }),
    ...(status.destinationAsset === undefined ? {} : { destinationAsset: status.destinationAsset }),
    ...(status.swapDetails?.amountOutFormatted === undefined
      ? {}
      : { amountOutFormatted: status.swapDetails.amountOutFormatted }),
    originTransactionHashes:
      status.swapDetails?.originChainTxHashes?.map(transaction => transaction.hash) ?? [],
    destinationTransactionHashes:
      status.swapDetails?.destinationChainTxHashes?.map(transaction => transaction.hash) ?? []
  })
}

export class NearIntentsTransactionMonitor {
  private readonly repository: TransactionRepository
  private readonly fetchStatus: NearIntentsTransactionMonitorOptions['fetchStatus']
  private readonly observeDestination?: NearIntentsTransactionMonitorOptions['observeDestination']
  private readonly now: () => number
  private readonly createId: () => string
  private readonly concurrency: number

  constructor(options: NearIntentsTransactionMonitorOptions) {
    this.repository = options.repository
    this.fetchStatus = options.fetchStatus
    this.observeDestination = options.observeDestination
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.concurrency = options.concurrency ?? 4
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 16) {
      throw new Error('Near Intents monitor concurrency is out of range')
    }
  }

  async poll(
    scopes: readonly TransactionAccountScope[]
  ): Promise<NearIntentsTransactionMonitorResult> {
    const graphs = (
      await Promise.all(
        scopes.map(scope =>
          this.repository.list({
            scope,
            statuses: ['broadcast', 'confirming'],
            limit: 200
          })
        )
      )
    ).flat()
    const work = graphs.flatMap(graph => {
      const binding = getNearIntentsSettlementBinding(graph)
      return binding ? [{ graph, binding }] : []
    })
    const settled = await mapWithConcurrency(work, this.concurrency, async ({ graph, binding }) => {
      try {
        return await this.observe(graph, binding)
      } catch {
        return 'error'
      }
    })
    const applied = settled.filter(result => result === 'applied').length
    const unchanged = settled.filter(result => result === 'unchanged').length
    return Object.freeze({
      checked: settled.length,
      applied,
      unchanged,
      pending: work.length - applied,
      errors: settled.filter(result => result === 'error').length
    })
  }

  private async observe(
    graph: TransactionGraph,
    binding: NearIntentsTransactionBinding
  ): Promise<'applied' | 'unchanged'> {
    const { scope, id } = graph.root
    const status = await this.fetchStatus(binding.depositAddress, binding, scope)
    const settlement = resolveNearIntentsSettlement(binding, status)
    let applied = false
    for (const update of settlement.updates) {
      applied = (await this.applySegment(scope, id, update)) || applied
    }
    if (settlement.destination) {
      const { chainId, transactionHash } = settlement.destination
      const observation = await this.observeDestination?.(chainId, transactionHash)
      const update = resolveNearIntentsDestinationSettlement(transactionHash, observation)
      applied = (await this.applySegment(scope, id, update)) || applied
    }
    return applied ? 'applied' : 'unchanged'
  }

  private async applySegment(
    scope: TransactionAccountScope,
    transactionId: TransactionGraph['root']['id'],
    { role, status, evidence, failureCode }: NearIntentsSettlementUpdate
  ): Promise<boolean> {
    const failure =
      failureCode === undefined ? undefined : { code: failureCode, occurredAt: this.now() }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const graph = await this.repository.get(scope, transactionId)
      const segment = graph?.segments.find(candidate => candidate.role === role)
      if (!graph || !segment) return false
      if (segment.status === 'final' || segment.status === 'failed') return false
      const observedAt = this.now()
      const result = await writeLocalActivity('applySegmentEvent', this.repository, {
        scope,
        transactionId,
        segmentId: segment.id,
        event: Object.freeze({
          id: parseTransactionEventId(`event:near-intents:${this.createId()}`),
          status,
          cause: status === 'failed' ? 'failure' : 'progress',
          observedAt,
          ...(evidence === undefined ? {} : { evidence }),
          ...(failure === undefined ? {} : { failure })
        }),
        expectedRootRevision: graph.root.revision,
        expectedSegmentRevision: segment.revision
      })
      if (result.status === 'applied') return true
      if (
        result.status === 'duplicate-event' ||
        result.status === 'ignored-stale' ||
        result.status === 'not-found'
      ) {
        return false
      }
      if (result.status !== 'revision-conflict') {
        throw new Error('Near Intents monitor could not persist its observation')
      }
    }
    return false
  }
}
