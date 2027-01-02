import type { RheaSwapSignedOrderResult } from '@/services/swap/rhea'
import {
  createRheaSwapSignedBatchGraph,
  createRheaSwapSignedSourceGraph,
  parseRheaSwapTransactionBinding,
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId,
  type RheaSwapTransactionBinding,
  type TransactionAccountScope,
  type TransactionFailureCode,
  type TransactionGraph,
  type TransactionSegmentId
} from '@/core/transactions/domain'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import type { RheaSwapPendingStore, StoredSwapReview } from './rhea-swap-pending-store'
import type { RheaSwapSessionCoordinator } from './rhea-swap-session-coordinator'

type NativeChain = string
type NativeSource =
  | Readonly<{ chain: NativeChain; hashes: readonly string[] }>
  | Readonly<{ chain: NativeChain; hash: string }>

type GraphRecord = Readonly<{
  scope: TransactionAccountScope
  quoteHandle: string
  binding: RheaSwapTransactionBinding
  graphSuffix: string
  graphCreatedAt: number
  sourceLabels?: readonly string[]
}>

export function rheaNearOriginSegmentId(suffix: string, index: number): TransactionSegmentId {
  return parseTransactionSegmentId(`segment:rhea-near:origin:${index}:${suffix}`)
}

export async function persistRheaSwapNativeGraph(
  repository: Pick<TransactionRepository, 'get' | 'create'>,
  pending: GraphRecord,
  source: NativeSource
): Promise<TransactionGraph> {
  const { chain } = source
  const { scope, quoteHandle, binding, graphSuffix, graphCreatedAt } = pending
  const transactionId = parseTransactionId(`tx:rhea-${chain}:${graphSuffix}`)
  const conflict = `RHEA Swap ${chain} transaction ID conflicts with an existing record`
  const existing = await repository.get(scope, transactionId)
  if (existing) {
    const protocol = existing.root.intent?.protocol
    const origins = existing.segments.filter(item => item.role === 'origin')
    const hashes = 'hashes' in source ? source.hashes : [source.hash]
    if (
      protocol?.provider !== 'rhea-cross-chain-dex' ||
      protocol.quoteHandle !== quoteHandle ||
      JSON.stringify(protocol) !== JSON.stringify(binding) ||
      hashes.length !== origins.length ||
      hashes.some((hash, index) => origins[index]?.evidence?.transactionHash !== hash)
    ) {
      throw new Error(conflict)
    }
    return existing
  }

  const graphInput = { transactionId, scope, binding, now: graphCreatedAt }
  const segmentIds = {
    relay: parseTransactionSegmentId(`segment:rhea-${chain}:relay:${graphSuffix}`),
    destination: parseTransactionSegmentId(`segment:rhea-${chain}:destination:${graphSuffix}`),
    refund: parseTransactionSegmentId(`segment:rhea-${chain}:refund:${graphSuffix}`)
  }
  const graph =
    'hashes' in source
      ? createRheaSwapSignedBatchGraph({
          ...graphInput,
          sourceHashes: source.hashes,
          sourceLabels: pending.sourceLabels,
          segmentIds: {
            ...segmentIds,
            origins: source.hashes.map((_, index) =>
              parseTransactionSegmentId(`segment:rhea-${chain}:origin:${index}:${graphSuffix}`)
            )
          }
        })
      : createRheaSwapSignedSourceGraph({
          ...graphInput,
          sourceHash: source.hash,
          segmentIds: {
            ...segmentIds,
            origin: parseTransactionSegmentId(`segment:rhea-${chain}:origin:${graphSuffix}`)
          }
        })
  const created = await writeLocalActivity('create', repository, graph)
  if (created.status === 'id-conflict') throw new Error(conflict)
  return created.graph
}

export async function applyRheaSwapNativeBroadcast(input: {
  repository: Pick<TransactionRepository, 'get' | 'applySegmentEvent'>
  chain: NativeChain
  graph: TransactionGraph
  originId?: TransactionSegmentId
  sourceHash: string
  status?: 'broadcast' | 'confirming' | 'final'
  createId: () => string
  now: () => number
}): Promise<TransactionGraph> {
  const { repository, chain, graph, originId, sourceHash, createId, now } = input
  const status = input.status ?? 'broadcast'
  const label = `RHEA Swap ${chain}`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = attempt === 0 ? graph : await repository.get(graph.root.scope, graph.root.id)
    const origin = current?.segments.find(segment =>
      originId ? segment.id === originId : segment.role === 'origin'
    )
    if (!current || !origin) throw new Error(`${label} graph was not found`)
    if (
      origin.status === 'broadcast' ||
      origin.status === 'confirming' ||
      origin.status === 'final'
    ) {
      if (origin.evidence?.transactionHash !== sourceHash) {
        throw new Error(`${label} graph has conflicting broadcast evidence`)
      }
      return current
    }
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope: current.root.scope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: Object.freeze({
        id: parseTransactionEventId(`event:rhea-${chain}:broadcast:${createId()}`),
        status,
        cause: 'progress',
        observedAt: now(),
        evidence: Object.freeze({
          transactionHash: sourceHash,
          requiredConfirmations: 1,
          ...(status === 'confirming' ? { confirmations: 0 } : {}),
          ...(status === 'final' ? { confirmations: 1 } : {})
        })
      }),
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    if (result.status === 'applied' && result.graph) return result.graph
    if (result.status !== 'revision-conflict') {
      throw new Error(`${label} broadcast evidence could not be persisted`)
    }
  }
  throw new Error(`${label} broadcast evidence conflicted during persistence`)
}

export async function applyRheaSwapNativeFailure(input: {
  repository: Pick<TransactionRepository, 'get' | 'applySegmentEvent'>
  chain: NativeChain
  graph: TransactionGraph
  originId?: TransactionSegmentId
  sourceHash: string
  failureCode: Extract<TransactionFailureCode, 'invalid' | 'reverted'>
  createId: () => string
  now: () => number
}): Promise<TransactionGraph> {
  const { repository, chain, graph, originId, sourceHash, failureCode, createId, now } = input
  const label = `RHEA Swap ${chain}`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = attempt === 0 ? graph : await repository.get(graph.root.scope, graph.root.id)
    const origin = current?.segments.find(segment =>
      originId ? segment.id === originId : segment.role === 'origin'
    )
    if (!current || !origin) throw new Error(`${label} graph was not found`)
    if (origin.status === 'failed') return current
    const observedAt = now()
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope: current.root.scope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: Object.freeze({
        id: parseTransactionEventId(`event:rhea-${chain}:failed:${createId()}`),
        status: 'failed',
        cause: 'failure',
        observedAt,
        evidence: Object.freeze({ transactionHash: sourceHash, requiredConfirmations: 1 }),
        failure: Object.freeze({ code: failureCode, occurredAt: observedAt })
      }),
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    if (result.status === 'applied' && result.graph) return result.graph
    if (result.status !== 'revision-conflict') {
      throw new Error(`${label} failure evidence could not be persisted`)
    }
  }
  throw new Error(`${label} failure evidence conflicted during persistence`)
}

type CompletionOptions = Readonly<{
  service: Pick<RheaSwapSessionCoordinator, 'reportSubmission'>
  pending: Pick<RheaSwapPendingStore<never>, 'delete'>
  scheduleMonitoring: () => Promise<void>
}>

export async function completeRheaSwapExecution(
  options: CompletionOptions,
  quoteHandle: string,
  result: RheaSwapSignedOrderResult
): Promise<RheaSwapSignedOrderResult> {
  await options.scheduleMonitoring()
  await options.service.reportSubmission(quoteHandle).catch(() => {})
  await options.pending.delete(quoteHandle)
  return Object.freeze(result)
}

type SwapApproval = {
  validate: () => Promise<void>
  signal?: AbortSignal
  stationPaysGas?: boolean
}
type StoredReview = Pick<
  StoredSwapReview,
  'quoteHandle' | 'scope' | 'payloadFingerprint' | 'expiresAt'
>
type ExecutionOptions<Pending extends StoredReview, Review, Result, Input> = {
  pending: RheaSwapPendingStore<Pending>
  now?: () => number
  joinConfirmation?: boolean
  hasProgress?: (pending: Pending) => boolean
  beforeSign?: (pending: Pending, stationPaysGas: boolean) => Promise<void>
  service?: Pick<RheaSwapSessionCoordinator, 'discard'>
  build: (handle: string, input: Input) => Promise<{ pending: Pending; review: Review }>
  remaining: (pending: Pending) => number
  validate: (pending: Pending) => Promise<void>
  sign: (pending: Pending, validate: () => Promise<void>, signal: AbortSignal) => Promise<Pending>
  submit: (pending: Pending, recovering: boolean, validate: () => Promise<void>) => Promise<Result>
  cancelCommands: (pending: Pending) => Promise<void>
}
type QuoteInput = {
  binding: RheaSwapTransactionBinding
  mode: 'main' | 'private'
  stationPaysGas?: boolean
  allowInactiveSender?: boolean
}
export function createRheaSwapExecution<Pending extends StoredSwapReview, Review>(
  options: Omit<
    ExecutionOptions<Pending, Review, RheaSwapSignedOrderResult, QuoteInput>,
    'build'
  > & {
    build: (
      handle: string,
      binding: RheaSwapTransactionBinding,
      mode: QuoteInput['mode'],
      options?: Pick<QuoteInput, 'stationPaysGas' | 'allowInactiveSender'>
    ) => Promise<{ pending: Pending; review: Review }>
  }
) {
  const action = createSwapExecution<Pending, Review, RheaSwapSignedOrderResult, QuoteInput>({
    ...options,
    build: (handle, { binding, mode, ...prepareOptions }) =>
      options.build(handle, binding, mode, prepareOptions)
  })
  return {
    ...action,
    async prepare(
      quoteHandle: string,
      bindingValue: unknown,
      mode: unknown = 'main',
      prepareOptions?: Pick<QuoteInput, 'stationPaysGas' | 'allowInactiveSender'>
    ) {
      if (mode !== 'main' && mode !== 'private')
        throw new Error('RHEA Swap execution mode is invalid')
      const binding = parseRheaSwapTransactionBinding(bindingValue)
      if (binding.quoteHandle !== quoteHandle) throw new Error('RHEA Swap quote handle changed')
      return action.prepare(quoteHandle, {
        binding,
        mode,
        ...(prepareOptions?.stationPaysGas === true ? { stationPaysGas: true } : {}),
        ...(prepareOptions?.allowInactiveSender === true ? { allowInactiveSender: true } : {})
      })
    }
  }
}
export function createSwapExecution<Pending extends StoredReview, Review, Result, Input>(
  options: ExecutionOptions<Pending, Review, Result, Input>
) {
  const { pending: store, remaining, now = Date.now } = options
  const signed = (pending: Pending) => remaining(pending) === 0
  const active = new Map<string, AbortController>()

  async function prepare(quoteHandle: string, input: Input) {
    if (active.has(quoteHandle)) throw new Error('RHEA Swap preparation is already in progress')
    const controller = new AbortController()
    active.set(quoteHandle, controller)
    try {
      if (await store.get(quoteHandle)) throw new Error('RHEA Swap review is already pending')
      const { pending, review } = await options.build(quoteHandle, input)
      try {
        controller.signal.throwIfAborted()
        if (pending.quoteHandle !== quoteHandle) throw new Error('Swap review identifier changed')
        if (pending.expiresAt <= now()) throw new Error('RHEA Swap review is expired')
        await store.put(pending)
        if (controller.signal.aborted) {
          await store.delete(quoteHandle)
          throw new Error('RHEA Swap review was cancelled')
        }
        return review
      } catch (error) {
        await options.cancelCommands(pending).catch(() => {})
        throw error
      }
    } finally {
      active.delete(quoteHandle)
    }
  }

  const inFlight = new Map<string, { fingerprint: string; result: Promise<Result> }>()
  function confirm(handle: string, fingerprint: string, approval?: SwapApproval) {
    if (!options.joinConfirmation) return confirmOnce(handle, fingerprint, approval)
    const current = inFlight.get(handle)
    if (current)
      return current.fingerprint === fingerprint
        ? current.result
        : Promise.reject(new Error('Swap review is unavailable or expired'))
    const result = confirmOnce(handle, fingerprint, approval).finally(() => inFlight.delete(handle))
    inFlight.set(handle, { fingerprint, result })
    return result
  }
  async function confirmOnce(
    quoteHandle: string,
    fingerprint: string,
    approval?: SwapApproval,
    recoveryOnly = false
  ) {
    if (active.has(quoteHandle)) throw new Error('RHEA Swap confirmation is already in progress')
    const controller = new AbortController()
    const signal = approval?.signal
      ? AbortSignal.any([approval.signal, controller.signal])
      : controller.signal
    active.set(quoteHandle, controller)
    try {
      let pending = await store.get(quoteHandle)
      if (
        !pending ||
        pending.quoteHandle !== quoteHandle ||
        !/^[0-9a-f]{64}$/.test(fingerprint) ||
        pending.payloadFingerprint !== fingerprint ||
        (recoveryOnly && !signed(pending)) ||
        (!signed(pending) && pending.expiresAt <= now())
      ) {
        throw new Error('RHEA Swap review is unavailable or expired')
      }
      const recovering = signed(pending)
      const validate = async () => {
        const current = await store.get(quoteHandle)
        if (!current || JSON.stringify(current) !== JSON.stringify(pending))
          throw new Error('RHEA Swap review changed')
        await options.validate(current)
        await approval?.validate()
        if (signal.aborted || (!signed(current) && current.expiresAt <= now()))
          throw new Error('RHEA Swap review is unavailable or expired')
      }
      await validate()
      if (!signed(pending) && options.beforeSign) {
        await options.beforeSign(pending, approval?.stationPaysGas === true)
        await validate()
      }
      while (!signed(pending)) {
        const next = await options.sign(pending, validate, signal)
        await validate()
        if (
          next.quoteHandle !== quoteHandle ||
          next.payloadFingerprint !== fingerprint ||
          remaining(next) !== remaining(pending) - 1
        ) {
          throw new Error('RHEA Swap signature progress is invalid')
        }
        await store.put(next)
        pending = next
        try {
          if (signal.aborted) throw new Error('RHEA Swap review was cancelled')
          await validate()
        } catch (error) {
          if (approval || signal.aborted) await store.delete(quoteHandle)
          throw error
        }
      }
      return await options.submit(pending, recovering, validate)
    } finally {
      active.delete(quoteHandle)
    }
  }

  async function cancel(quoteHandle: string) {
    active.get(quoteHandle)?.abort()
    const pending = await store.get(quoteHandle)
    if (!pending || signed(pending) || options.hasProgress?.(pending)) return
    await store.delete(quoteHandle)
    await options.cancelCommands(pending).catch(() => {})
  }

  return {
    prepare,
    confirm,
    cancel,
    async invalidate(matches: (scope: StoredSwapReview['scope']) => boolean) {
      for (const controller of active.values()) controller.abort()
      const pending = await store.list()
      await Promise.all(
        pending
          .filter(item => matches(item.scope) && !signed(item))
          .map(async item => {
            await cancel(item.quoteHandle)
            if (!(await store.get(item.quoteHandle)))
              await options.service?.discard(item.quoteHandle).catch(() => {})
          })
      )
    },
    async hasSignedPending(handle: string) {
      const pending = await store.get(handle)
      return !!pending && (signed(pending) || !!options.hasProgress?.(pending))
    },
    async recoverSigned() {
      const pending = (await store.list()).filter(signed)
      const results = await Promise.allSettled(
        pending.map(item => confirmOnce(item.quoteHandle, item.payloadFingerprint, undefined, true))
      )
      return results.filter(result => result.status === 'fulfilled').length
    }
  }
}

type SignedAction = Readonly<{
  sourceHash: string
  status: () => Promise<{ readonly status: string }>
  beforeBroadcast?: () => Promise<void>
  broadcast: () => Promise<string>
}>

export async function submitRheaTransactions(
  options: CompletionOptions & {
    repository: Pick<TransactionRepository, 'get' | 'create' | 'applySegmentEvent'>
    service: Pick<RheaSwapSessionCoordinator, 'recordTransactionSubmission'>
    now?: () => number
    createId?: () => string
  },
  pending: StoredSwapReview,
  recovering: boolean,
  validate: () => Promise<void>,
  action: SignedAction
) {
  const { repository, now = Date.now, createId = () => crypto.randomUUID() } = options
  const { sourceHash } = action
  const chain = pending.chainId.split(':')[0]
  let graph = await persistRheaSwapNativeGraph(repository, pending, { chain, hash: sourceHash })
  const origin = graph.segments.find(segment => segment.role === 'origin')
  if (!origin || origin.status === 'failed' || graph.root.status === 'failed')
    throw new Error('Swap transaction failed')
  const observed = async () => {
    const { status } = await action.status()
    if (status === 'failed') throw new Error('Swap transaction failed')
    return status !== 'unknown'
  }
  if (origin.status === 'signed' && !(recovering && (await observed()))) {
    await action.beforeBroadcast?.()
    await validate()
    let accepted = false
    try {
      accepted = (await action.broadcast()) === sourceHash
    } catch {
      accepted = await observed()
    }
    if (!accepted) {
      await options.scheduleMonitoring().catch(() => {})
      throw new Error('Swap transaction is signed and waiting to broadcast')
    }
  }
  graph = await applyRheaSwapNativeBroadcast({
    repository,
    chain,
    graph,
    sourceHash,
    now,
    createId
  })
  const submission = await options.service.recordTransactionSubmission(
    pending.quoteHandle,
    sourceHash
  )
  return completeRheaSwapExecution(options, pending.quoteHandle, { submission, graph })
}
