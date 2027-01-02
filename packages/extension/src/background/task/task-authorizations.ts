import { resolveKeyDomain } from '@/core/accounts/application'
import {
  revokeTaskPeaAuthorization,
  taskPeaAccountKey,
  type TaskPeaScope
} from '@/core/accounts/task-pea'
import {
  summarizeTaskAuthorizations,
  type TaskAuthorizationList
} from '@/core/accounts/task-authorization-list'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import { ChromeTaskPeaStore, type TaskPeaStore } from './task-pea'

/** The active account's task scope, or null when it cannot hold task addresses. */
export async function loadActiveTaskPeaScope(
  repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
): Promise<TaskPeaScope | null> {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  const active = snapshot?.manifest.activeAccount
  if (!snapshot || !active) return null
  const accounts = snapshot.accounts.filter(
    account => account.keyDomainId === active.keyDomainId && account.id === active.accountId
  )
  if (accounts.length !== 1) throw new Error('Active Account metadata is missing or ambiguous')
  // Task addresses derive from keys inside the wallet, so hardware accounts never have tasks.
  if (resolveKeyDomain(snapshot.keyDomains, active.keyDomainId).source.kind !== 'software') {
    return null
  }
  return Object.freeze({
    network: DEFAULT_NETWORK,
    keyDomainId: active.keyDomainId,
    accountId: active.accountId,
    accountIndex: accounts[0].accountIndex
  })
}

/** Tells wallet pages about the active account's tasks, and revokes their authorizations. */
export class TaskAuthorizationManager {
  private readonly loadScope: () => Promise<TaskPeaScope | null>
  private readonly store: Pick<
    TaskPeaStore,
    'listTasks' | 'updateTask' | 'revokeOriginAuthorizations'
  >
  private readonly now: () => number

  constructor(
    options: Readonly<{
      loadScope: () => Promise<TaskPeaScope | null>
      store?: Pick<TaskPeaStore, 'listTasks' | 'updateTask' | 'revokeOriginAuthorizations'>
      now?: () => number
    }>
  ) {
    this.loadScope = options.loadScope
    this.store = options.store ?? new ChromeTaskPeaStore()
    this.now = options.now ?? Date.now
  }

  /**
   * Whether the active account has had a task. The wallet shows its task settings only then; an
   * account keeps every task it has had, so they stay once they appear.
   */
  async hasTasks(): Promise<boolean> {
    const scope = await this.loadScope()
    return scope !== null && (await this.store.listTasks(scope)).length > 0
  }

  async list(): Promise<TaskAuthorizationList> {
    const scope = await this.loadScope()
    if (!scope) return Object.freeze({ accountKey: null, authorizations: Object.freeze([]) })
    const tasks = await this.store.listTasks(scope)
    return Object.freeze({
      accountKey: taskPeaAccountKey(scope),
      authorizations: summarizeTaskAuthorizations(tasks, this.now())
    })
  }

  /**
   * Removes the task's authorization so its next transaction asks the user again. The write
   * shares the store queue with signing, so it lands between two gate decisions, never inside
   * one; a transaction the gate already passed still completes.
   */
  async revoke(accountKey: string, taskSequence: number): Promise<void> {
    const scope = await this.loadScope()
    if (!scope || taskPeaAccountKey(scope) !== accountKey) {
      throw new Error('The active account changed. Review its task authorizations again.')
    }
    await this.store.updateTask(scope, taskSequence, task =>
      task.authorization === undefined ? task : revokeTaskPeaAuthorization(task, this.now())
    )
  }

  /** Disconnecting a site from the wallet also ends its task authorizations in every account. */
  revokeOrigin(origin: string): Promise<void> {
    return this.store.revokeOriginAuthorizations(origin, this.now())
  }
}
