import { GasStationError, gasStationFailure } from '@/services/gas-station/errors'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import { parseChainId } from '@/core/chains/registry'
import { parseNearAccountId } from '@/core/chains/near'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseTransactionId } from '@/core/transactions/domain'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import type { Network } from '@/types'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import { waitForGasSettlement, gasRequestFailure } from '@/services/gas-station/request-gas'
import { NoirApiError } from '@/services/api/noir-api-client'
import { GasStationBindingFailure } from '@/core/gas-station/binding-failure'
import type {
  CreateGasRequest,
  GasStationApi,
  Submission
} from '@/services/gas-station/api/endpoints'
import {
  createGasStationFundingActivity,
  failGasStationFundingActivity,
  retireGasStationFundingActivity
} from './gas-station-funding-activity'
import {
  GasStationFundingExpiredError,
  GasStationFundingLockedError,
  GasStationFundingPendingError,
  GasStationReviewExpiredError
} from './gas-station-funding-continuation'
import {
  GAS_STATION_FUNDING_ALARM,
  readGasStationFundingTasks,
  writeGasStationFundingTasks
} from './gas-station-funding-task'
import {
  isFundingPlaceholder,
  recoverFundedSubmission,
  type GasStationFundingResult,
  type GasStationFundingStartInput,
  type GasStationFundingTask
} from '@/core/gas-station/funding-task'

interface Scope {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
}

export interface GasStationFundingCoordinatorOptions {
  readonly network: Network
  readonly repository: TransactionRepository
  readonly readActiveScope: () => Promise<Scope | null>
  readonly readUnlockEpoch: (keyDomainId: string) => Promise<string>
  readonly isUnlocked: () => Promise<boolean>
  readonly isUnavailable: () => boolean
  readonly apiFor: (scope: Scope) => Pick<GasStationApi, 'createGasRequest' | 'gasRequest'>
  /** Resolves the primary Station wallet so a task can bind its signing identity before sending. */
  readonly readSignerKeyDomainId: () => Promise<string>
  readonly signGasRequest: (
    input: {
      readonly chain: string
      readonly recipient: string
      readonly amount: string
      readonly idempotency_key: string
    },
    expectedKeyDomainId: string | null
  ) => Promise<Pick<CreateGasRequest, 'time' | 'signature' | 'signer_family' | 'signer_address'>>
  readonly continueTask: (
    task: GasStationFundingTask,
    checkpointApproval: (approvalId: string) => Promise<void>
  ) => Promise<GasStationFundingResult>
  readonly now?: () => number
  readonly createId?: () => string
  readonly storage?: Pick<typeof chrome.storage.local, 'get' | 'set'>
  readonly scheduleAlarm?: () => Promise<void>
}

/** Distinguish submission errors without exposing request data. */
class GasStationFundingStageError extends Error {
  constructor(cause: unknown) {
    super(
      cause instanceof GasStationBindingFailure
        ? cause.message
        : gasRequestFailure(cause) === 'gasStation.gasRequestIncomplete'
          ? 'gasStation.gasRequestFailed'
          : gasRequestFailure(cause)
    )
    this.name = 'GasStationFundingStageError'
  }
}

/**
 * Errors the backend rejects without accepting the request: retries may use a new key.
 * Everything else (network, invalid response, 5xx) keeps the original key.
 */
function isGasRequestNotAccepted(cause: unknown): boolean {
  if (!(cause instanceof NoirApiError)) return false
  if (cause.status === 400 || cause.status === 401) return true
  if (cause.code === 2004) return true
  return (
    typeof cause.code === 'number' &&
    (cause.code >= 600001 ? cause.code <= 600006 || cause.code === 600008 : false)
  )
}

export class GasStationFundingCoordinator {
  private readonly now: () => number
  private readonly createId: () => string
  private readonly running = new DedupPromise<void>()
  private readonly taskWrites = new SerialTaskQueue()
  private readonly pendingGasReceipts = new Map<string, Submission>()
  private pollTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: GasStationFundingCoordinatorOptions) {
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
  }

  async start(inputValue: GasStationFundingStartInput): Promise<GasStationFundingTask> {
    const input = parseStartInput(inputValue)
    if (this.options.isUnavailable()) throw new Error('Noir Wallet is unavailable')
    const scope = await this.options.readActiveScope()
    if (!scope || scope.network !== this.options.network) {
      throw new GasStationError('gasStation.activeAccountUnavailable')
    }
    if (!(await this.options.isUnlocked())) throw new Error('Wallet is locked')
    return this.taskWrites.run(() => this.startExclusive(input, scope))
  }

  private async startExclusive(
    input: GasStationFundingStartInput,
    scope: Scope
  ): Promise<GasStationFundingTask> {
    const tasks = await this.readTasks()
    const existing = tasks.find(
      task =>
        task.intentKey === input.intentKey &&
        task.keyDomainId === scope.keyDomainId &&
        task.accountId === scope.accountId &&
        task.network === this.options.network &&
        (task.status === 'funding' ||
          task.status === 'submitting' ||
          task.status === 'awaiting-signature')
    )
    if (existing) {
      if (input.continuation.kind === 'dapp-transaction') {
        // A resumed task keeps its funded amount and requirement; only its deadline moves.
        // Already inside the task-write queue, so the patch is written directly.
        return this.patchTaskExclusive(tasks, existing.id, {
          expiresAt: input.expiresAt,
          updatedAt: this.now()
        })
      }
      return existing
    }
    if (input.continuation.kind === 'dapp-transaction') {
      const restored = await this.restoreDappTransactionTask(tasks, input, scope)
      if (restored) {
        await this.options.scheduleAlarm?.()
        void this.resume()
        return restored
      }
    }

    const id = this.createId()
    const family =
      input.continuation.kind === 'public-send' && chainFamilyForId(input.chainId) === 'near'
        ? 'near'
        : 'evm'
    const reserved =
      input.continuation.kind === 'confidential'
        ? {
            transactionId: `tx:confidential:${input.continuation.planId}`,
            segmentId: `segment:confidential:${input.continuation.planId}:origin`
          }
        : {
            transactionId: parseTransactionId(`transaction:${family}:${id}`),
            segmentId: `segment:${family}:${id}`
          }
    const now = this.now()
    const task: GasStationFundingTask = {
      id,
      idempotencyKey: this.createId(),
      network: scope.network,
      keyDomainId: scope.keyDomainId,
      accountId: scope.accountId,
      unlockEpoch: await this.options.readUnlockEpoch(scope.keyDomainId),
      chainId: input.chainId,
      chain: input.chain,
      recipient: input.recipient,
      amount: input.amount,
      intentKey: input.intentKey,
      expiresAt: input.expiresAt,
      transactionId: reserved.transactionId,
      segmentId: reserved.segmentId,
      continuation: input.continuation,
      // dApp tasks keep the incoming top-up visible in Activity instead of a placeholder.
      ...(input.continuation.kind === 'dapp-transaction' ? {} : { activity: input.activity }),
      createdAt: now,
      updatedAt: now,
      status: 'funding',
      gasStatus: 'PENDING',
      gasRequestId: null,
      gasSubmission: null,
      gasTxHash: null,
      error: null,
      result: null
    }
    if (input.continuation.kind !== 'dapp-transaction') {
      await createGasStationFundingActivity(this.options.repository, task, now)
    }
    await this.writeTasks([...tasks, task])
    await this.options.scheduleAlarm?.()
    void this.resume()
    return task
  }

  /**
   * Reuse rules for dApp funding: one charge per review. A charged task is restored, never
   * replaced; only provably uncharged failures may start over with a new idempotency key.
   */
  private async restoreDappTransactionTask(
    tasks: readonly GasStationFundingTask[],
    input: GasStationFundingStartInput,
    scope: Scope
  ): Promise<GasStationFundingTask | null> {
    if (input.continuation.kind !== 'dapp-transaction') return null
    const matching = tasks.filter(
      task =>
        task.intentKey === input.intentKey &&
        task.keyDomainId === scope.keyDomainId &&
        task.accountId === scope.accountId &&
        task.network === this.options.network &&
        task.continuation.kind === 'dapp-transaction'
    )
    const prior = matching.length > 0 ? matching[matching.length - 1]! : null
    if (!prior) return null
    if (prior.status === 'completed') return prior
    if (prior.status !== 'failed') return prior
    const uncharged =
      prior.gasStatus === 'REJECTED' ||
      prior.gasStatus === 'RELEASED' ||
      prior.gasSubmission === 'not-accepted'
    if (uncharged) return null
    const patch: Partial<GasStationFundingTask> = {
      expiresAt: input.expiresAt,
      error: null,
      result: null,
      updatedAt: this.now()
    }
    // The caller already holds the task-write queue, so the patch is written directly.
    if (prior.gasStatus === 'SETTLED') {
      // The gas payment succeeded; only the on-chain balance check remains.
      return this.patchTaskExclusive(tasks, prior.id, { ...patch, status: 'submitting' })
    }
    // Unknown or FAILED outcomes may have charged, so the same request is retried.
    return this.patchTaskExclusive(tasks, prior.id, {
      ...patch,
      status: 'funding',
      gasStatus: 'PENDING'
    })
  }

  /** Patch one task inside a caller-held task-write queue section. */
  private async patchTaskExclusive(
    tasks: readonly GasStationFundingTask[],
    id: string,
    patch: Partial<GasStationFundingTask>
  ): Promise<GasStationFundingTask> {
    const index = tasks.findIndex(task => task.id === id)
    if (index < 0) throw new Error('Gas Station funding task is unavailable')
    const updated = { ...tasks[index], ...patch }
    const next = [...tasks]
    next[index] = updated
    await this.writeTasks(next)
    return updated
  }

  async get(taskId: string): Promise<GasStationFundingTask | null> {
    return (await this.readTasks()).find(task => task.id === taskId) ?? null
  }

  async getByIntent(intentKey: string): Promise<GasStationFundingTask | null> {
    const scope = await this.options.readActiveScope()
    if (!scope) return null
    const tasks = (await this.readTasks()).filter(
      task =>
        task.intentKey === intentKey &&
        task.keyDomainId === scope.keyDomainId &&
        task.accountId === scope.accountId &&
        task.network === this.options.network
    )
    // A dApp review may replace a failed task, so the newest one is the live task.
    const dappTasks = tasks.filter(task => task.continuation.kind === 'dapp-transaction')
    if (dappTasks.length > 0) return dappTasks[dappTasks.length - 1]!
    return tasks[0] ?? null
  }

  resume(): Promise<void> {
    return this.running.run(() => this.resumeExclusive())
  }

  private async retireCompletedPlaceholders(): Promise<void> {
    const tasks = await this.readTasks()
    for (const task of tasks) {
      if (task.status !== 'completed') continue
      await retireGasStationFundingActivity(this.options.repository, task)
    }
  }

  private async resumeExclusive(): Promise<void> {
    const tasks = await this.readTasks()
    for (const task of tasks) {
      if (task.status === 'completed' || task.status === 'failed') continue
      if (task.status === 'awaiting-signature') continue
      try {
        await this.advance(task)
      } catch (cause) {
        if (
          cause instanceof GasStationFundingLockedError ||
          cause instanceof GasStationFundingPendingError
        ) {
          continue
        }
        await this.failTask(task, cause)
      }
    }
    await this.retireCompletedPlaceholders()
    this.schedulePoll()
  }

  private async advance(task: GasStationFundingTask): Promise<void> {
    if (task.network !== this.options.network) return
    if (!(await this.options.isUnlocked())) return
    const active = await this.options.readActiveScope()
    if (
      !active ||
      active.network !== task.network ||
      active.keyDomainId !== task.keyDomainId ||
      active.accountId !== task.accountId
    ) {
      return
    }
    let current = task
    if (current.status === 'funding') {
      current = await this.fund(current)
    }
    if (current.status !== 'submitting') return
    const scope = {
      keyDomainId: parseKeyDomainId(task.keyDomainId),
      accountId: parseAccountId(task.accountId)
    }
    const readActivity = () =>
      this.options.repository.get(scope, parseTransactionId(task.transactionId))
    let recovered: GasStationFundingResult | undefined
    if (
      task.status === 'submitting' &&
      task.continuation.kind !== 'confidential' &&
      task.continuation.kind !== 'dapp-transaction'
    ) {
      const graph = await readActivity()
      if (!graph) throw new Error('Gas Station funding activity is unavailable')
      if (!isFundingPlaceholder(task, graph)) recovered = recoverFundedSubmission(task, graph)
      else if (task.continuation.kind === 'swap' && chainFamilyForId(task.chainId) === 'near') {
        const { quoteHandle } = task.continuation
        const [prior] = await this.options.repository.list({
          scope,
          chainId: parseChainId(task.chainId).id,
          rheaQuoteHandle: quoteHandle,
          limit: 1
        })
        if (prior) recovered = recoverFundedSubmission(task, prior)
      }
    }
    const continued =
      recovered ??
      (await this.options.continueTask(current, async approvalId => {
        await this.updateTask(current.id, {
          result: {
            kind: 'swap',
            transactionId: approvalId,
            status: 'approving',
            approvalPending: true
          },
          updatedAt: this.now()
        })
      }))
    const result =
      (continued.kind === 'public-send' || continued.kind === 'near-private-send') &&
      !continued.graph
        ? { ...continued, graph: (await readActivity()) ?? undefined }
        : continued
    await this.persistFundingProgress(current.id, {
      status: result.kind === 'awaiting-signature' ? 'awaiting-signature' : 'completed',
      result,
      updatedAt: this.now(),
      error: null
    })
  }

  private async fund(task: GasStationFundingTask): Promise<GasStationFundingTask> {
    const scope = {
      network: task.network,
      keyDomainId: task.keyDomainId,
      accountId: task.accountId
    }
    const api = this.options.apiFor(scope)
    const address = task.recipient.toLowerCase()
    let gasRequestId = task.gasRequestId
    let status = task.gasStatus ?? 'PENDING'
    if (!gasRequestId) {
      let receipt = this.pendingGasReceipts.get(task.id)
      if (!receipt) {
        const request = {
          chain: task.chain,
          recipient: address,
          amount: task.amount,
          idempotency_key: task.idempotencyKey
        }
        // The signing wallet is pinned before the request leaves, so a wallet switch mid-task
        // cannot move the charge to a different Station identity. If the pin cannot be
        // persisted, nothing is sent; the next advance records it and tries again.
        let expectedKeyDomainId = task.signerKeyDomainId ?? null
        if (expectedKeyDomainId === null) {
          expectedKeyDomainId = await this.options.readSignerKeyDomainId()
          const pinned = await this.persistFundingProgress(task.id, {
            signerKeyDomainId: expectedKeyDomainId,
            updatedAt: this.now()
          })
          if (!pinned) return task
          task = pinned
        }
        const previouslySent = task.gasSubmission === 'sent'
        let signed: Awaited<ReturnType<typeof this.options.signGasRequest>>
        try {
          signed = await this.options.signGasRequest(request, expectedKeyDomainId)
        } catch (cause) {
          // Signing never reached the server, unless an earlier attempt already sent.
          if (!previouslySent) {
            await this.persistFundingProgress(task.id, {
              gasSubmission: 'not-accepted',
              updatedAt: this.now()
            })
          }
          throw new GasStationFundingStageError(cause)
        }
        if (!previouslySent) {
          // Recorded before the request leaves; if the write fails, nothing is sent.
          const sent = await this.persistFundingProgress(task.id, {
            gasSubmission: 'sent',
            updatedAt: this.now()
          })
          if (!sent) return task
          task = sent
        }
        try {
          receipt = await api.createGasRequest({ ...request, ...signed })
        } catch (cause) {
          if (!previouslySent && isGasRequestNotAccepted(cause)) {
            await this.persistFundingProgress(task.id, {
              gasSubmission: 'not-accepted',
              updatedAt: this.now()
            })
          }
          throw new GasStationFundingStageError(cause)
        }
        this.pendingGasReceipts.set(task.id, receipt)
      }
      gasRequestId = receipt.id
      status = receipt.status
      const receiptProgress = {
        gasRequestId,
        gasStatus: status,
        updatedAt: this.now()
      }
      const persisted =
        (await this.persistFundingProgress(task.id, receiptProgress)) ??
        (await this.persistFundingProgress(task.id, receiptProgress))
      if (!persisted) return task
      task = persisted
    }
    this.pendingGasReceipts.delete(task.id)
    let settledTxHash: string | null = null
    const settlement = await waitForGasSettlement({
      api,
      request: { id: gasRequestId, status },
      startedAt: task.createdAt,
      now: this.now,
      canPoll: () => this.options.isUnlocked(),
      onUpdate: async detail => {
        if (detail.status === 'SETTLED') {
          settledTxHash = detail.tx_hash
          return
        }
        const persisted = await this.persistFundingProgress(task.id, {
          gasStatus: detail.status,
          ...(detail.tx_hash ? { gasTxHash: detail.tx_hash } : {}),
          updatedAt: this.now()
        })
        if (persisted) task = persisted
      }
    })
    if (settlement === 'paused') return task
    let gasTxHash = settledTxHash ?? task.gasTxHash
    if (!gasTxHash && gasRequestId) {
      try {
        const detail = await api.gasRequest(gasRequestId)
        gasTxHash = detail.tx_hash
      } catch {
        // Activity can still show the funded action if the settlement hash is delayed.
      }
    }
    return (
      (await this.persistFundingProgress(task.id, {
        status: 'submitting',
        gasStatus: 'SETTLED',
        ...(gasTxHash ? { gasTxHash } : {}),
        updatedAt: this.now()
      })) ?? task
    )
  }

  private async persistFundingProgress(
    id: string,
    patch: Partial<GasStationFundingTask>
  ): Promise<GasStationFundingTask | undefined> {
    try {
      return await this.updateTask(id, patch)
    } catch {
      return undefined
    }
  }

  private async failTask(task: GasStationFundingTask, cause: unknown): Promise<void> {
    const expired =
      cause instanceof GasStationReviewExpiredError ||
      (cause instanceof NoirApiError && cause.code === 600006)
    await failGasStationFundingActivity(
      this.options.repository,
      task,
      this.now(),
      expired ? 'expired' : 'unknown'
    )
    await this.updateTask(task.id, {
      status: 'failed',
      error:
        cause instanceof GasStationFundingExpiredError
          ? 'gasStation.gasSentNotArrived'
          : cause instanceof GasStationFundingStageError
            ? cause.message
            : gasRequestFailure(cause),
      updatedAt: this.now()
    })
  }

  private schedulePoll(): void {
    if (this.pollTimer !== undefined) return
    void this.readTasks().then(tasks => {
      if (!tasks.some(task => task.status === 'funding' || task.status === 'submitting')) return
      this.pollTimer = setTimeout(() => {
        this.pollTimer = undefined
        void this.resume()
      }, 2_500)
    })
  }

  private async readTasks(): Promise<GasStationFundingTask[]> {
    return readGasStationFundingTasks(this.options.storage)
  }

  private async writeTasks(tasks: readonly GasStationFundingTask[]): Promise<void> {
    await writeGasStationFundingTasks(tasks, this.options.storage)
  }

  private updateTask(
    id: string,
    patch: Partial<GasStationFundingTask>
  ): Promise<GasStationFundingTask> {
    return this.taskWrites.run(async () => {
      const tasks = await this.readTasks()
      const index = tasks.findIndex(task => task.id === id)
      if (index < 0) throw new GasStationError('gasStation.fundingTaskUnavailable')
      const updated = { ...tasks[index], ...patch }
      tasks[index] = updated
      await this.writeTasks(tasks)
      return updated
    })
  }
}

const DAPP_FUNDING_EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const DAPP_FUNDING_AMOUNT = /^(0|[1-9]\d*)$/

function isDappFundingAddress(chainId: string, address: string): boolean {
  if (chainId.startsWith('near:')) {
    try {
      parseNearAccountId(address)
      return true
    } catch {
      return false
    }
  }
  return DAPP_FUNDING_EVM_ADDRESS.test(address)
}

function sameDappFundingAddress(
  chainId: string,
  recipient: string,
  sourceAddress: string
): boolean {
  // NEAR account IDs are case-sensitive canonical identifiers, unlike EVM addresses.
  return chainId.startsWith('near:')
    ? recipient === sourceAddress
    : recipient.toLowerCase() === sourceAddress.toLowerCase()
}

function parseStartInput(value: GasStationFundingStartInput): GasStationFundingStartInput {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.chainId !== 'string' ||
    typeof value.chain !== 'string' ||
    typeof value.recipient !== 'string' ||
    typeof value.amount !== 'string' ||
    typeof value.intentKey !== 'string' ||
    typeof value.expiresAt !== 'number' ||
    !value.continuation ||
    typeof value.continuation !== 'object'
  ) {
    throw new Error('Gas Station funding request is invalid')
  }
  const dappTransaction =
    value.continuation.kind === 'dapp-transaction'
      ? (value.continuation as { sourceAddress?: unknown; requiredNativeRaw?: unknown })
      : null
  if (dappTransaction) {
    if (
      typeof dappTransaction.sourceAddress !== 'string' ||
      !isDappFundingAddress(value.chainId, dappTransaction.sourceAddress) ||
      typeof dappTransaction.requiredNativeRaw !== 'string' ||
      !DAPP_FUNDING_AMOUNT.test(dappTransaction.requiredNativeRaw) ||
      !sameDappFundingAddress(value.chainId, value.recipient, dappTransaction.sourceAddress)
    ) {
      throw new Error('Gas Station funding request is invalid')
    }
  } else if (!value.activity || typeof value.activity !== 'object') {
    throw new Error('Gas Station funding request is invalid')
  }
  if (
    value.continuation.kind !== 'public-send' &&
    value.continuation.kind !== 'near-private-send' &&
    value.continuation.kind !== 'swap' &&
    value.continuation.kind !== 'confidential' &&
    !dappTransaction
  ) {
    throw new Error('Gas Station funding request is invalid')
  }
  return value
}

export function handleGasStationFundingMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: { result: unknown } | { error: string }) => void,
  coordinator: GasStationFundingCoordinator
): void {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'gasStation.fundingUnavailable' })
    return
  }
  void (async () => {
    if (message.type === 'GAS_STATION_FUNDING_START') {
      return coordinator.start(message.input as GasStationFundingStartInput)
    }
    if (message.type === 'GAS_STATION_FUNDING_GET') {
      if (typeof message.taskId === 'string') return coordinator.get(message.taskId)
      if (typeof message.intentKey === 'string') return coordinator.getByIntent(message.intentKey)
      throw new GasStationError('gasStation.fundingTaskUnavailable')
    }
    throw new GasStationError('gasStation.fundingUnavailable')
  })()
    .then(result => sendResponse({ result }))
    .catch(cause =>
      sendResponse({
        error: gasStationFailure(cause) ?? 'gasStation.fundingUnavailable'
      })
    )
}

export { GAS_STATION_FUNDING_ALARM }
