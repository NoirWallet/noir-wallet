import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { RheaSwapSessionCoordinator } from './rhea-swap-session-coordinator'
import type { RheaSwapEvmSignatureReview } from '@/services/swap/rhea'
import { parseChainId } from '@/core/chains/registry'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import type { EvmIdentityContext } from '@/infrastructure/chains/evm/evm-account-identity'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  createRheaSwapSignedOrderGraph,
  parseTransactionId,
  parseTransactionSegmentId,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import { parseSigningCommandId, type SigningCommandId } from '@/core/keyring/ports'
import { type EvmMessageExecution } from '@/infrastructure/keyring/evm-message-signing'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import {
  parseRheaReview,
  type StoredSwapReview,
  readRheaSwapStoredString as readString,
  type RheaSwapPendingStore
} from './rhea-swap-pending-store'
import { completeRheaSwapExecution, createRheaSwapExecution } from './rhea-swap-execution'

type PendingSignature = StoredSwapReview &
  Readonly<{
    sender: string
    executionMode: 'main' | 'private'
    commandId: SigningCommandId
    signingScheme: string | null
    generationId?: string
    signature?: string
  }>

export function parsePendingOrder(value: unknown): PendingSignature {
  const { record, review } = parseRheaReview(
    value,
    ['commandId', 'signingScheme'],
    ['executionMode', 'signature', 'generationId']
  )
  const signature =
    record.signature === undefined
      ? undefined
      : readString(record.signature, 'Stored RHEA Swap signature', 1024)
  if (signature !== undefined && !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new Error('Stored RHEA Swap signature is invalid')
  }
  const signingScheme =
    record.signingScheme === null
      ? null
      : readString(record.signingScheme, 'Stored RHEA Swap signing scheme', 64)
  const chainId = parseChainId(review.chainId).id
  const sender = readString(record.sender, 'Stored RHEA Swap sender', 42)
  const { executionMode = 'main' } = record
  if (
    !chainId.startsWith('eip155:') ||
    !/^0x[0-9a-fA-F]{40}$/.test(sender) ||
    sender.toLowerCase() !== review.binding.sender.toLowerCase() ||
    sender.toLowerCase() !== review.binding.sourceTarget.toLowerCase() ||
    review.expiresAt > review.binding.expiresAt
  ) {
    throw new Error('Stored RHEA Swap signature account is invalid')
  }
  if (executionMode !== 'main' && executionMode !== 'private') {
    throw new Error('Stored RHEA Swap execution mode is invalid')
  }
  const { generationId } = record
  return Object.freeze({
    ...review,
    sender,
    executionMode,
    commandId: parseSigningCommandId(
      readString(record.commandId, 'Stored RHEA Swap signing command', 128)
    ),
    signingScheme,
    ...(generationId === undefined
      ? {}
      : { generationId: readString(generationId, 'Swap generation', 160) }),
    ...(signature === undefined ? {} : { signature })
  })
}

interface OrderOptions {
  readonly service: Pick<
    RheaSwapSessionCoordinator,
    'readEvmSignaturePlan' | 'submitSignedOrder' | 'reportSubmission' | 'discard'
  >
  readonly execution: Pick<
    EvmMessageExecution,
    'resolveAddress' | 'prepare' | 'confirm' | 'validate' | 'cancel'
  >
  readonly loadContext?: (chainId: string) => Promise<EvmIdentityContext | null>
  readonly pending: RheaSwapPendingStore<PendingSignature>
  readonly repository: Pick<TransactionRepository, 'create'>
  readonly scheduleMonitoring: () => Promise<void>
  readonly now?: () => number
  readonly createId?: () => string
}

export type RheaOrderExecution = ReturnType<typeof createRheaOrderExecution>

export function createRheaOrderExecution(options: OrderOptions) {
  const { execution, service, now = Date.now, createId = () => crypto.randomUUID() } = options
  const loadContext =
    options.loadContext ??
    ((chainId: string) =>
      loadActiveEvmPortfolioContext(new IndexedDbStorageV2Repository(), chainId))

  async function readPlan(quoteHandle: string, requestedMode?: 'main' | 'private') {
    const plan = await service.readEvmSignaturePlan(quoteHandle)
    const chainId = parseChainId(`eip155:${plan.chainId}`).id
    const context = await loadContext(chainId)
    if (plan.quoteHandle !== quoteHandle || context?.chainAccount.scope.chainId !== chainId) {
      throw new Error('RHEA Swap signature does not match the active Account')
    }
    const sender = plan.sender.toLowerCase()
    const mode =
      requestedMode ??
      (context.chainAccount.identity.value.toLowerCase() === sender ? 'main' : 'private')
    const address = await execution.resolveAddress(context, mode)
    if (address.toLowerCase() !== sender) {
      throw new Error('RHEA Swap signature does not match the active Account')
    }
    const capabilities = getEvmExecutionCapabilities(context.keyDomainSource, {
      network: DEFAULT_NETWORK,
      mode,
      bound: mode === 'private'
    })
    if (!capabilities.typedData) throw new Error('RHEA Swap order signing is unsupported')
    return plan
  }

  async function order(
    quoteHandle: string,
    binding: RheaSwapTransactionBinding,
    mode: 'private' | 'main',
    signed = false
  ) {
    const plan = await service.readEvmSignaturePlan(quoteHandle, signed)
    if (
      binding.quoteHandle !== plan.quoteHandle ||
      binding.executionId !== plan.executionId ||
      binding.origin.protocolChainId !== String(plan.chainId) ||
      binding.origin.chainId !== 'eip155:' + plan.chainId ||
      binding.sender.toLowerCase() !== plan.sender.toLowerCase() ||
      binding.sourceTarget.toLowerCase() !== plan.sender.toLowerCase()
    ) {
      throw new Error('RHEA Swap signature binding does not match its build')
    }

    if (plan.signingScheme !== null && plan.signingScheme !== 'eip712')
      throw new Error('RHEA Swap signing scheme is unsupported')
    const request = {
      chainId: parseChainId('eip155:' + plan.chainId).id,
      mode,
      address: plan.sender,
      typedDataJson: plan.typedDataJson
    }
    return { plan, request }
  }
  async function current(pending: PendingSignature) {
    const { plan, request } = await order(
      pending.quoteHandle,
      pending.binding,
      pending.executionMode,
      Boolean(pending.signature)
    )
    if (
      pending.executionId !== plan.executionId ||
      pending.sender.toLowerCase() !== plan.sender.toLowerCase() ||
      pending.chainId !== request.chainId ||
      pending.signingScheme !== plan.signingScheme
    )
      throw new Error('RHEA Swap order changed')
    return request
  }
  const action = createRheaSwapExecution<PendingSignature, RheaSwapEvmSignatureReview>({
    pending: options.pending,
    service,
    now,
    async build(quoteHandle, binding, mode) {
      const { plan, request } = await order(quoteHandle, binding, mode)
      const { summary, ...command } = await execution.prepare(request)
      let pending: PendingSignature
      try {
        pending = parsePendingOrder({
          ...command,
          schemaVersion: 1,
          quoteHandle,
          executionId: plan.executionId,
          chainId: request.chainId,
          sender: plan.sender,
          executionMode: mode,
          expiresAt: Math.min(command.expiresAt, binding.expiresAt),
          signingScheme: plan.signingScheme,
          graphSuffix: createId(),
          graphCreatedAt: now(),
          binding
        })
      } catch (error) {
        await execution.cancel(command).catch(() => {})
        throw error
      }
      return {
        pending,
        review: Object.freeze({
          quoteHandle,
          executionId: plan.executionId,
          chainId: request.chainId,
          sender: plan.sender,
          summary,
          payloadFingerprint: command.payloadFingerprint,
          expiresAt: pending.expiresAt
        })
      }
    },
    remaining: pending => (pending.signature ? 0 : 1),
    async validate(pending) {
      await execution.validate(await current(pending), pending, pending.signature)
    },
    async sign(pending, validate, signal) {
      const signature = await execution.confirm(
        { ...(await current(pending)), signal },
        pending,
        validate
      )
      return parsePendingOrder({ ...pending, signature })
    },
    cancelCommands: pending => execution.cancel(pending),
    async submit(pending) {
      const { quoteHandle, signature } = pending
      if (!signature) throw new Error('RHEA Swap signature is missing')
      let submission: Awaited<ReturnType<RheaSwapSessionCoordinator['submitSignedOrder']>>
      try {
        submission = await options.service.submitSignedOrder(
          quoteHandle,
          signature,
          pending.signingScheme ?? undefined
        )
      } catch (error) {
        await options.scheduleMonitoring().catch(() => {})
        throw error
      }
      if (!submission.orderId) throw new Error('RHEA Swap order submission has no order ID')
      const createdAt = pending.graphCreatedAt
      const suffix = pending.graphSuffix
      const graph = createRheaSwapSignedOrderGraph({
        transactionId: parseTransactionId(`tx:rhea-order:${suffix}`),
        scope: pending.scope,
        binding: pending.binding,
        orderId: submission.orderId,
        segmentIds: {
          origin: parseTransactionSegmentId(`segment:rhea-order:origin:${suffix}`),
          relay: parseTransactionSegmentId(`segment:rhea-order:relay:${suffix}`),
          destination: parseTransactionSegmentId(`segment:rhea-order:destination:${suffix}`),
          refund: parseTransactionSegmentId(`segment:rhea-order:refund:${suffix}`)
        },
        now: createdAt
      })
      const persisted = await writeLocalActivity('create', options.repository, graph)
      if (persisted.status === 'id-conflict') {
        throw new Error('RHEA Swap order transaction ID conflicts with an existing record')
      }
      return completeRheaSwapExecution(options, quoteHandle, {
        submission,
        graph: persisted.graph
      })
    }
  })
  return { ...action, readPlan }
}
