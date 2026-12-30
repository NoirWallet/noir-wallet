import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseTransactionId } from '@/core/transactions/domain'
import { DedupPromise } from '@/lib/async-utils'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { Network } from '@/types'
import type { TransactionRepository } from '@/ports/repositories'
import {
  GAS_REQUEST_TERMINAL,
  gasRequestPollDelay,
  gasStationErrorMessage,
  GasRequestStopped
} from '@/popup/pages/gas-station/gas-panel/request-gas'
import { NoirApiError } from '@/services/noir-api-client'
import type { CreateGasRequest, GasStationApi } from '@/popup/pages/gas-station/api/endpoints'
import {
  createGasStationFundingActivity,
  failGasStationFundingActivity,
  retireGasStationFundingActivity
} from './gas-station-funding-activity'
import {
  continueGasStationFunding,
  GasStationFundingLockedError,
  reservedEvmIds,
  reservedNearIds,
  type GasStationFundingContinuationDeps
} from './gas-station-funding-continuation'
import {
  GAS_STATION_FUNDING_ALARM,
  readGasStationFundingTasks,
  writeGasStationFundingTasks,
  type GasStationFundingActivityIntent,
  type GasStationFundingContinuation,
  type GasStationFundingTask
} from './gas-station-funding-task'

export interface GasStationFundingStartInput {
  readonly chainId: string
  readonly chain: string
  readonly recipient: string
  readonly amount: string
  readonly intentKey: string
  readonly expiresAt: number
  readonly continuation: GasStationFundingContinuation
  readonly activity: GasStationFundingActivityIntent
}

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
  readonly signGasRequest: (input: {
    readonly chain: string
    readonly recipient: string
    readonly amount: string
    readonly idempotency_key: string
  }) => Promise<Pick<CreateGasRequest, 'time' | 'signature' | 'signer_family' | 'signer_address'>>
  readonly continuation: GasStationFundingContinuationDeps
  readonly continueTask?: (
    task: GasStationFundingTask
  ) => Promise<import('./gas-station-funding-task').GasStationFundingResult>
  readonly now?: () => number
  readonly createId?: () => string
  readonly storage?: Pick<typeof chrome.storage.local, 'get' | 'set'>
  readonly scheduleAlarm?: () => Promise<void>
}

const running = new DedupPromise<void>()

/** Distinguish submission errors without exposing request data. */
class GasStationFundingStageError extends Error {
  constructor(cause: unknown) {
    const detail =
      cause instanceof NoirApiError && cause.message === 'Noir API authentication unavailable'
        ? 'Gas Station sign-in is unavailable. Unlock the main wallet and try again.'
        : cause instanceof NoirApiError
          ? gasStationErrorMessage(cause)
          : null
    super(detail ?? 'The gas request could not be submitted. Try again.')
    this.name = 'GasStationFundingStageError'
  }
}

export class GasStationFundingCoordinator {
  private readonly now: () => number
  private readonly createId: () => string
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
      throw new Error('Active account unavailable')
    }
    if (!(await this.options.isUnlocked())) throw new Error('Wallet is locked')
    const tasks = await this.readTasks()
    const existing = tasks.find(
      task =>
        task.intentKey === input.intentKey &&
        task.keyDomainId === scope.keyDomainId &&
        task.accountId === scope.accountId &&
        task.network === scope.network &&
        (task.status === 'funding' ||
          task.status === 'submitting' ||
          task.status === 'awaiting-signature')
    )
    if (existing) return existing

    const id = this.createId()
    const reserved =
      input.continuation.kind === 'confidential'
        ? {
            transactionId: `tx:confidential:${input.continuation.planId}`,
            segmentId: `segment:confidential:${input.continuation.planId}:origin`
          }
        : input.chainId.startsWith('near:')
          ? reservedNearIds(id)
          : reservedEvmIds(id)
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
      activity: input.activity,
      createdAt: now,
      updatedAt: now,
      status: 'funding',
      gasStatus: 'PENDING',
      gasRequestId: null,
      gasTxHash: null,
      error: null,
      result: null
    }
    await createGasStationFundingActivity(this.options.repository, task, now)
    await this.writeTasks([...tasks, task])
    await this.options.scheduleAlarm?.()
    void this.resume()
    return task
  }

  async get(taskId: string): Promise<GasStationFundingTask | null> {
    return (await this.readTasks()).find(task => task.id === taskId) ?? null
  }

  async getByIntent(intentKey: string): Promise<GasStationFundingTask | null> {
    const scope = await this.options.readActiveScope()
    if (!scope) return null
    return (
      (await this.readTasks()).find(
        task =>
          task.intentKey === intentKey &&
          task.keyDomainId === scope.keyDomainId &&
          task.accountId === scope.accountId &&
          task.network === scope.network
      ) ?? null
    )
  }

  resume(): Promise<void> {
    return running.run(() => this.resumeExclusive())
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
        if (cause instanceof GasStationFundingLockedError) continue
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
    if (!active || active.keyDomainId !== task.keyDomainId || active.accountId !== task.accountId) {
      return
    }
    let current = task
    if (current.status === 'funding') {
      current = await this.fund(current)
      if (current.status !== 'submitting') return
    }
    if (current.status === 'submitting') {
      const continued = this.options.continueTask
        ? await this.options.continueTask(current)
        : await continueGasStationFunding(current, this.options.continuation)
      const result =
        continued.kind === 'public-send' || continued.kind === 'near-private-send'
          ? {
              ...continued,
              graph:
                (await this.options.repository.get(
                  {
                    keyDomainId: parseKeyDomainId(current.keyDomainId),
                    accountId: parseAccountId(current.accountId)
                  },
                  parseTransactionId(current.transactionId)
                )) ?? undefined
            }
          : continued
      if (result.kind === 'awaiting-signature') {
        await this.updateTask(current.id, {
          status: 'awaiting-signature',
          result,
          updatedAt: this.now()
        })
        return
      }
      await this.updateTask(current.id, {
        status: 'completed',
        result,
        updatedAt: this.now(),
        error: null
      })
      await retireGasStationFundingActivity(this.options.repository, current)
    }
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
      const signed = await this.options
        .signGasRequest({
          chain: task.chain,
          recipient: address,
          amount: task.amount,
          idempotency_key: task.idempotencyKey
        })
        .catch(cause => {
          throw new GasStationFundingStageError(cause)
        })
      const created = await api
        .createGasRequest({
          chain: task.chain,
          recipient: address,
          amount: task.amount,
          idempotency_key: task.idempotencyKey,
          ...signed
        })
        .catch(cause => {
          throw new GasStationFundingStageError(cause)
        })
      gasRequestId = created.id
      status = created.status
      task = await this.updateTask(task.id, {
        gasRequestId,
        gasStatus: status,
        updatedAt: this.now()
      })
    }
    const startedAt = task.createdAt
    while (!GAS_REQUEST_TERMINAL.has(status)) {
      await wait(gasRequestPollDelay(startedAt, this.now()))
      if (!(await this.options.isUnlocked())) return task
      try {
        const detail = await api.gasRequest(gasRequestId)
        status = detail.status
        task = await this.updateTask(task.id, {
          gasStatus: status,
          ...(detail.tx_hash ? { gasTxHash: detail.tx_hash } : {}),
          updatedAt: this.now()
        })
        if ((status === 'REJECTED' || status === 'FAILED') && detail.error) {
          throw new GasRequestStopped(detail.error)
        }
      } catch (cause) {
        if (cause instanceof GasRequestStopped) throw cause
      }
    }
    if (status !== 'SETTLED') {
      throw new GasRequestStopped(
        status === 'RELEASED'
          ? 'The gas request was not completed and the reserved balance was released.'
          : 'The gas request was not completed.'
      )
    }
    let gasTxHash = task.gasTxHash
    if (!gasTxHash && gasRequestId) {
      try {
        const detail = await api.gasRequest(gasRequestId)
        gasTxHash = detail.tx_hash
      } catch {
        // Activity can still show the funded action if the settlement hash is delayed.
      }
    }
    return this.updateTask(task.id, {
      status: 'submitting',
      gasStatus: 'SETTLED',
      ...(gasTxHash ? { gasTxHash } : {}),
      updatedAt: this.now()
    })
  }

  private async failTask(task: GasStationFundingTask, cause: unknown): Promise<void> {
    const error =
      cause instanceof GasStationFundingStageError
        ? cause.message
        : cause instanceof GasRequestStopped || cause instanceof NoirApiError
          ? gasStationErrorMessage(cause)
          : cause instanceof Error
            ? cause.message
            : 'The gas request could not be submitted. Try again.'
    const code = cause instanceof Error && /expired/i.test(cause.message) ? 'expired' : 'unknown'
    await failGasStationFundingActivity(this.options.repository, task, this.now(), code)
    await this.updateTask(task.id, {
      status: 'failed',
      error,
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

  private async updateTask(
    id: string,
    patch: Partial<GasStationFundingTask>
  ): Promise<GasStationFundingTask> {
    const tasks = await this.readTasks()
    const next = tasks.map(task => (task.id === id ? { ...task, ...patch } : task))
    await this.writeTasks(next)
    const updated = next.find(task => task.id === id)
    if (!updated) throw new Error('Gas Station funding task is unavailable')
    return updated
  }
}

function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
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
    typeof value.continuation !== 'object' ||
    !value.activity ||
    typeof value.activity !== 'object'
  ) {
    throw new Error('Gas Station funding request is invalid')
  }
  if (
    value.continuation.kind !== 'public-send' &&
    value.continuation.kind !== 'near-private-send' &&
    value.continuation.kind !== 'swap' &&
    value.continuation.kind !== 'confidential'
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
    sendResponse({ error: 'Gas Station funding is unavailable' })
    return
  }
  void (async () => {
    if (message.type === 'GAS_STATION_FUNDING_START') {
      return coordinator.start(message.input as GasStationFundingStartInput)
    }
    if (message.type === 'GAS_STATION_FUNDING_GET') {
      if (typeof message.taskId === 'string') return coordinator.get(message.taskId)
      if (typeof message.intentKey === 'string') return coordinator.getByIntent(message.intentKey)
      throw new Error('Gas Station funding task is unavailable')
    }
    throw new Error('Gas Station funding is unavailable')
  })()
    .then(result => sendResponse({ result }))
    .catch(cause =>
      sendResponse({
        error: cause instanceof Error ? cause.message : 'Gas Station funding is unavailable'
      })
    )
}

export { GAS_STATION_FUNDING_ALARM }
