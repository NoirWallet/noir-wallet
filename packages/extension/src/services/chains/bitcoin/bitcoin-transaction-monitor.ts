import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { parseChainId } from '@/core/chains/registry'
import {
  parseTransactionEventId,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionSegment
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import {
  createScopedMonitorPoll,
  monitoredSegments,
  parseMonitorConcurrency,
  settleMonitorWork
} from '@/services/chains/transaction-monitor'
import type { BitcoinDiscoveryRefresher } from '@/infrastructure/chains/bitcoin/bitcoin-discovery-refresh'
import type { BitcoinDiscoveryRepository } from '@/infrastructure/chains/bitcoin/bitcoin-discovery-repository'
import { BitcoinRpcError } from '@/infrastructure/chains/bitcoin/bitcoin-esplora-client'
import type {
  BitcoinInputReservation,
  BitcoinInputReservationRepository
} from '@/infrastructure/chains/bitcoin/bitcoin-input-reservation-model'
import { createBitcoinTransactionSegmentEvent } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-lifecycle'
import {
  BITCOIN_MAINNET_CHAIN_ID,
  BITCOIN_TESTNET_CHAIN_ID
} from '@/infrastructure/chains/bitcoin/bitcoin-transaction-model'
import { BitcoinTransactionRecovery } from './bitcoin-transaction-recovery'
import {
  parseBitcoinFinalityConfirmations,
  type BitcoinMonitorRpc,
  type BitcoinTransactionObservation
} from '@/infrastructure/chains/bitcoin/bitcoin-transaction-observer'
import { bitcoinTransactionNetworkAdapter } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-network-adapter'

export interface BitcoinTransactionMonitorOptions {
  readonly repository: TransactionRepository
  readonly chainId: string
  readonly rpc: Pick<
    BitcoinMonitorRpc,
    'getTipHeight' | 'getTransactionStatus' | 'getOutputSpendStatus'
  >
  readonly inputReservations?: Pick<
    BitcoinInputReservationRepository,
    'listByAccountScope' | 'retireCommitted'
  >
  readonly discoveryRepository?: Pick<BitcoinDiscoveryRepository, 'get' | 'putRefresh'>
  readonly discoveryRefresher?: Pick<BitcoinDiscoveryRefresher, 'refresh'>
  readonly requiredConfirmations: number
  readonly now?: () => number
  readonly createEventId?: () => string
  readonly concurrency?: number
  readonly onBalanceRefreshRequired?: (input: {
    readonly graph: TransactionGraph
    readonly observation: BitcoinTransactionObservation
  }) => Promise<void> | void
}

export interface BitcoinTransactionMonitorResult {
  readonly checked: number
  readonly applied: number
  readonly unchanged: number
  readonly pendingReconciliation: number
  readonly errors: number
}

function parseObservedAt(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid Bitcoin transaction observation time')
  }
  return value
}

export class BitcoinTransactionMonitor {
  private readonly repository: TransactionRepository
  private readonly chainId: ReturnType<typeof parseChainId>['id']
  private readonly rpc: Pick<
    BitcoinMonitorRpc,
    'getTipHeight' | 'getTransactionStatus' | 'getOutputSpendStatus'
  >
  private readonly recovery?: BitcoinTransactionRecovery
  private readonly requiredConfirmations: number
  private readonly now: () => number
  private readonly createEventId: () => string
  private readonly concurrency: number
  private readonly onBalanceRefreshRequired?: BitcoinTransactionMonitorOptions['onBalanceRefreshRequired']
  private readonly pollScopes = createScopedMonitorPoll(
    (scopes): Promise<BitcoinTransactionMonitorResult> => this.runPoll(scopes),
    'Bitcoin transaction monitor Account scope limit exceeded',
    'Invalid Bitcoin transaction monitor Account scope'
  )

  constructor(options: BitcoinTransactionMonitorOptions) {
    const chainId = parseChainId(options.chainId).id
    if (chainId !== BITCOIN_MAINNET_CHAIN_ID && chainId !== BITCOIN_TESTNET_CHAIN_ID) {
      throw new Error('Bitcoin transaction monitor requires a supported Bitcoin chain')
    }
    this.repository = options.repository
    this.chainId = chainId
    this.rpc = options.rpc
    const recoveryDependencies = [
      options.inputReservations,
      options.discoveryRepository,
      options.discoveryRefresher
    ].filter(value => value !== undefined).length
    if (recoveryDependencies !== 0 && recoveryDependencies !== 3) {
      throw new Error('Bitcoin transaction recovery dependencies must be configured together')
    }
    this.requiredConfirmations = parseBitcoinFinalityConfirmations(options.requiredConfirmations)
    this.now = options.now ?? (() => Date.now())
    this.createEventId = options.createEventId ?? (() => crypto.randomUUID())
    this.concurrency = parseMonitorConcurrency(options.concurrency, 'Bitcoin')
    this.onBalanceRefreshRequired = options.onBalanceRefreshRequired
    if (
      options.inputReservations !== undefined &&
      options.discoveryRepository !== undefined &&
      options.discoveryRefresher !== undefined
    ) {
      this.recovery = new BitcoinTransactionRecovery({
        repository: this.repository,
        chainId: this.chainId,
        rpc: this.rpc,
        inputReservations: options.inputReservations,
        discoveryRepository: options.discoveryRepository,
        discoveryRefresher: options.discoveryRefresher,
        requiredConfirmations: this.requiredConfirmations,
        now: this.now,
        createEventId: this.createEventId
      })
    }
  }

  poll(scopes: readonly TransactionAccountScope[]): Promise<BitcoinTransactionMonitorResult> {
    return this.pollScopes(scopes)
  }

  private async runPoll(
    scopes: readonly TransactionAccountScope[]
  ): Promise<BitcoinTransactionMonitorResult> {
    const recovery = this.recovery
    const reservations =
      (await recovery?.loadCommittedReservations(scopes)) ??
      new Map<string, BitcoinInputReservation>()
    const graphs: TransactionGraph[] = []
    for (const scope of scopes) {
      graphs.push(
        ...(await this.repository.list({
          scope,
          chainId: this.chainId,
          statuses: ['signed', 'broadcast', 'confirming'],
          limit: 200
        }))
      )
    }

    const work = graphs.flatMap(graph =>
      monitoredSegments(graph, this.chainId, true).map(segment => ({
        graph,
        segment,
        reservation: recovery?.reservationFor(reservations, graph)
      }))
    )
    const settled = await settleMonitorWork(work, this.concurrency, item =>
      this.observeAndPersist(item.graph, item.segment, item.reservation)
    )
    const reconciliation = recovery
      ? await settleMonitorWork([...reservations.values()], this.concurrency, reservation =>
          recovery.reconcileCommittedReservation(reservation)
        )
      : Object.freeze([])
    return Object.freeze({
      checked: settled.length,
      applied: settled.filter(result => result.status === 'fulfilled' && result.value === 'applied')
        .length,
      unchanged: settled.filter(
        result => result.status === 'fulfilled' && result.value === 'unchanged'
      ).length,
      pendingReconciliation: reconciliation.filter(
        result => result.status === 'rejected' || result.value === 'unchanged'
      ).length,
      errors:
        settled.filter(result => result.status === 'rejected').length +
        reconciliation.filter(result => result.status === 'rejected').length
    })
  }

  private async observeAndPersist(
    graph: TransactionGraph,
    segment: TransactionSegment,
    reservation: BitcoinInputReservation | undefined
  ): Promise<'applied' | 'unchanged'> {
    const transactionId = segment.evidence?.transactionHash
    if (!transactionId) throw new Error('Monitored Bitcoin transaction has no transaction ID')

    let observation: BitcoinTransactionObservation
    try {
      observation = await bitcoinTransactionNetworkAdapter.getTransactionStatus(
        transactionId,
        this.requiredConfirmations,
        this.rpc
      )
    } catch (error) {
      if (error instanceof BitcoinRpcError && error.code === 'not-found') {
        const recovered = await this.recovery?.recoverMissingTransaction(
          graph,
          segment,
          transactionId,
          reservation
        )
        if (recovered !== undefined && recovered !== null) return recovered
        if (segment.status === 'signed' || segment.status === 'broadcast') return 'unchanged'
      }
      throw error
    }
    return this.persistObservation(graph, segment, observation, false)
  }

  private async persistObservation(
    graph: TransactionGraph,
    segment: TransactionSegment,
    observation: BitcoinTransactionObservation,
    retried: boolean
  ): Promise<'applied' | 'unchanged'> {
    const event = createBitcoinTransactionSegmentEvent({
      segment,
      observation,
      eventId: parseTransactionEventId(`event:bitcoin:${this.createEventId()}`),
      observedAt: parseObservedAt(this.now())
    })
    if (!event) return 'unchanged'
    const result = await writeLocalActivity('applySegmentEvent', this.repository, {
      scope: graph.root.scope,
      transactionId: graph.root.id,
      segmentId: segment.id,
      event,
      expectedRootRevision: graph.root.revision,
      expectedSegmentRevision: segment.revision
    })
    if (result.status === 'applied') {
      await Promise.resolve(this.onBalanceRefreshRequired?.({ graph, observation })).catch(() => {})
      return 'applied'
    }
    if (
      result.status === 'ignored-stale' ||
      result.status === 'duplicate-event' ||
      result.status === 'not-found'
    ) {
      return 'unchanged'
    }
    if (result.status === 'event-conflict') {
      throw new Error('Bitcoin transaction monitor event ID conflict')
    }
    if (result.status !== 'revision-conflict' || retried) {
      throw new Error('Bitcoin transaction monitor could not persist an observation')
    }

    const latest = await this.repository.get(graph.root.scope, graph.root.id)
    const latestSegment = latest?.segments.find(candidate => candidate.id === segment.id)
    if (!latest || !latestSegment) return 'unchanged'
    return this.persistObservation(latest, latestSegment, observation, true)
  }
}
