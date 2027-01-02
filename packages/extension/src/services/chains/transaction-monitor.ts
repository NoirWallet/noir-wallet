import { parseAccountId } from '@/core/accounts/domain'
import type { ChainId } from '@/core/chains/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  parseTransactionEventId,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionSegment,
  type TransactionSegmentEvent
} from '@/core/transactions/domain'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { hasExactKeys, isPlainRecord } from '@/lib/record'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'

export interface TransactionMonitorResult {
  readonly checked: number
  readonly applied: number
  readonly unchanged: number
  readonly errors: number
}

interface TransactionMonitorOptions<Observation> {
  readonly repository: TransactionRepository
  readonly chainId: ChainId
  readonly namespace: 'near' | 'solana'
  readonly label: string
  readonly scopeLimitError: string
  readonly missingHashError: string
  readonly now?: () => number
  readonly createEventId?: () => string
  readonly observe: (transactionHash: string, graph: TransactionGraph) => Promise<Observation>
  readonly eventForStatus: (
    observation: Observation,
    transactionHash: string,
    eventId: ReturnType<typeof parseTransactionEventId>,
    observedAt: number
  ) => TransactionSegmentEvent | null
}

function normalizeScopes(
  scopes: readonly TransactionAccountScope[],
  limitError: string,
  invalidScopeError?: string
) {
  if (!Array.isArray(scopes) || scopes.length > 100) throw new Error(limitError)
  const unique = new Map<string, TransactionAccountScope>()
  for (const value of scopes) {
    if (
      invalidScopeError !== undefined &&
      (!isPlainRecord(value) || !hasExactKeys(value, ['keyDomainId', 'accountId']))
    ) {
      throw new Error(invalidScopeError)
    }
    const scope = Object.freeze({
      keyDomainId: parseKeyDomainId(value.keyDomainId),
      accountId: parseAccountId(value.accountId)
    })
    unique.set(JSON.stringify([scope.keyDomainId, scope.accountId]), scope)
  }
  const entries = [...unique.entries()].sort(([left], [right]) => left.localeCompare(right))
  return Object.freeze({
    key: JSON.stringify(entries.map(([key]) => key)),
    scopes: Object.freeze(entries.map(([, scope]) => scope))
  })
}

export function createScopedMonitorPoll<Result>(
  run: (scopes: readonly TransactionAccountScope[]) => Promise<Result>,
  limitError: string,
  invalidScopeError?: string
) {
  const polls = new Map<string, DedupPromise<Result>>()
  return (scopes: readonly TransactionAccountScope[]): Promise<Result> => {
    let normalized: ReturnType<typeof normalizeScopes>
    try {
      normalized = normalizeScopes(scopes, limitError, invalidScopeError)
    } catch (error) {
      return Promise.reject(error)
    }
    const gate = polls.get(normalized.key) ?? new DedupPromise<Result>()
    polls.set(normalized.key, gate)
    return gate
      .run(() => run(normalized.scopes))
      .finally(() => {
        if (!gate.isPending) polls.delete(normalized.key)
      })
  }
}

export function parseMonitorConcurrency(value: number | undefined, label: string): number {
  const concurrency = value ?? 4
  if (!Number.isSafeInteger(concurrency) || concurrency <= 0 || concurrency > 8) {
    throw new Error(`Invalid ${label} transaction monitor concurrency`)
  }
  return concurrency
}

export async function settleMonitorWork<Value, Result>(
  values: readonly Value[],
  concurrency: number,
  operation: (value: Value) => Promise<Result>
): Promise<readonly PromiseSettledResult<Result>[]> {
  const results: Array<PromiseSettledResult<Result> | undefined> = new Array(values.length)
  let nextIndex = 0
  async function worker(): Promise<void> {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      try {
        results[index] = { status: 'fulfilled', value: await operation(values[index]) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()))
  return Object.freeze(results.filter(result => result !== undefined))
}

export function monitoredSegments(
  graph: TransactionGraph,
  chainId: ChainId,
  includeSigned = false
): readonly TransactionSegment[] {
  return graph.segments.filter(
    segment =>
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId &&
      (segment.status === 'broadcast' ||
        segment.status === 'confirming' ||
        (includeSigned && segment.status === 'signed'))
  )
}

export class OnchainTransactionMonitor<Observation> {
  private readonly now: () => number
  private readonly createEventId: () => string
  private readonly pollScopes: (
    scopes: readonly TransactionAccountScope[]
  ) => Promise<TransactionMonitorResult>

  constructor(private readonly options: TransactionMonitorOptions<Observation>) {
    this.now = options.now ?? Date.now
    this.createEventId = options.createEventId ?? (() => crypto.randomUUID())
    this.pollScopes = createScopedMonitorPoll(scopes => this.run(scopes), options.scopeLimitError)
  }

  poll(scopes: readonly TransactionAccountScope[]): Promise<TransactionMonitorResult> {
    return this.pollScopes(scopes)
  }

  private async run(scopes: readonly TransactionAccountScope[]): Promise<TransactionMonitorResult> {
    const { repository, chainId } = this.options
    const work: Array<() => Promise<'applied' | 'unchanged'>> = []
    for (const scope of scopes) {
      const graphs = await repository.list({
        scope,
        chainId,
        statuses: ['broadcast', 'confirming'],
        limit: 200
      })
      for (const graph of graphs) {
        const writes = new SerialTaskQueue()
        for (const segment of monitoredSegments(graph, chainId)) {
          work.push(() => this.observeAndPersist(graph, segment, writes))
        }
      }
    }
    const settled = await Promise.allSettled(work.map(observe => observe()))
    return Object.freeze({
      checked: settled.length,
      applied: settled.filter(result => result.status === 'fulfilled' && result.value === 'applied')
        .length,
      unchanged: settled.filter(
        result => result.status === 'fulfilled' && result.value === 'unchanged'
      ).length,
      errors: settled.filter(result => result.status === 'rejected').length
    })
  }

  private async observeAndPersist(
    graph: TransactionGraph,
    segment: TransactionSegment,
    writes: SerialTaskQueue
  ): Promise<'applied' | 'unchanged'> {
    const { options } = this
    const transactionHash = segment.evidence?.transactionHash
    if (!transactionHash) throw new Error(options.missingHashError)
    const observation = await options.observe(transactionHash, graph)
    const observedAt = this.now()
    if (!Number.isSafeInteger(observedAt) || observedAt < 0) {
      throw new Error(`Invalid ${options.label} monitor time`)
    }
    const event = options.eventForStatus(
      observation,
      transactionHash,
      parseTransactionEventId(`event:${options.namespace}:${this.createEventId()}`),
      observedAt
    )
    if (!event) return 'unchanged'
    return writes.run(async () => {
      const { scope, id: transactionId } = graph.root
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const latest = await options.repository.get(scope, transactionId)
        if (!latest) return 'unchanged'
        const current = monitoredSegments(latest, options.chainId).find(
          item => item.id === segment.id
        )
        if (current?.evidence?.transactionHash !== transactionHash) return 'unchanged'
        const result = await writeLocalActivity('applySegmentEvent', options.repository, {
          scope,
          transactionId,
          segmentId: segment.id,
          event,
          expectedRootRevision: latest.root.revision,
          expectedSegmentRevision: current.revision
        })
        if (result.status === 'applied') return 'applied'
        if (
          result.status === 'ignored-stale' ||
          result.status === 'duplicate-event' ||
          result.status === 'not-found'
        ) {
          return 'unchanged'
        }
        if (result.status !== 'revision-conflict') {
          throw new Error(`${options.label} monitor lifecycle update failed: ${result.status}`)
        }
      }
      throw new Error(`${options.label} monitor lifecycle update failed: revision-conflict`)
    })
  }
}
