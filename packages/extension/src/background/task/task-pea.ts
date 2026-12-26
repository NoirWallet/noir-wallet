import {
  authorizeTaskPeaTask,
  createTaskPeaTask,
  mergeRecoveredTaskPeaTasks,
  parseTaskPeaScope,
  revokeTaskPeaAuthorization,
  parseTaskPeaTask,
  TASK_PEA_LEG_FAMILIES,
  TASK_PEA_SCENES,
  TASK_PEA_TASKS_STORAGE_PREFIX,
  taskPeaAccountKey,
  transitionTaskPeaLeg,
  type TaskPeaLegFamily,
  type TaskPeaLegState,
  type TaskPeaScene,
  type TaskPeaScope,
  type TaskPeaLeg,
  type TaskPeaTask
} from '@/core/accounts/task-pea'
import {
  reserveTaskPeaTrade,
  type TaskPeaAuthorization
} from '@/core/accounts/task-pea-authorization'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  taskPeaAppId
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { SerialTaskQueue } from '@/lib/async-utils'

const TASKS_PREFIX = TASK_PEA_TASKS_STORAGE_PREFIX
const SEQUENCE_PREFIX = 'task_pea_sequence_v1:'
// Set once an account's tasks were looked for on chain from the first task number.
const SEARCHED_PREFIX = 'task_pea_searched_v1:'
// Task numbers one new task may try before giving up on finding unused addresses.
const MAX_TASK_NUMBER_ATTEMPTS = 50
const MAX_TASKS_PER_ACCOUNT = 10_000
const NETWORKS = Object.freeze(['mainnet', 'testnet'] as const)

// Every store instance shares one queue because cleanup and the service write the same keys.
const taskPeaWrites = new SerialTaskQueue()

export interface RestoredTaskPeaTasks {
  // The tasks added or replaced; see mergeRecoveredTaskPeaTasks.
  readonly tasks: readonly TaskPeaTask[]
  // The account's next task number after the write.
  readonly nextSequence: number
}

export interface TaskPeaStore {
  reserveTaskSequence(keyDomainId: string, accountIndex: number): Promise<number>
  listTasks(scope: TaskPeaScope): Promise<readonly TaskPeaTask[]>
  insertTask(task: TaskPeaTask): Promise<void>
  // Stores tasks found on chain and raises the next task number to at least `nextSequence`, in
  // one write.
  restoreTasks(
    scope: TaskPeaScope,
    found: readonly TaskPeaTask[],
    nextSequence: number
  ): Promise<RestoredTaskPeaTasks>
  // Whether the account's tasks were looked for on chain on this device.
  wasSearched(scope: TaskPeaScope): Promise<boolean>
  markSearched(scope: TaskPeaScope): Promise<void>
  updateTask(
    scope: TaskPeaScope,
    taskSequence: number,
    update: (task: TaskPeaTask) => TaskPeaTask
  ): Promise<TaskPeaTask>
  revokeOriginAuthorizations(origin: string, now: number): Promise<void>
  removeAccount(keyDomainId: string, accountId: string): Promise<void>
  removeKeyDomain(keyDomainId: string): Promise<void>
  clearAll(): Promise<void>
}

function tasksKey(scope: Pick<TaskPeaScope, 'network' | 'keyDomainId' | 'accountId'>): string {
  return `${TASKS_PREFIX}${taskPeaAccountKey(scope)}`
}

function searchedKey(scope: Pick<TaskPeaScope, 'network' | 'keyDomainId' | 'accountId'>): string {
  return `${SEARCHED_PREFIX}${taskPeaAccountKey(scope)}`
}

// Sequences are shared across network modes and leg families: the appId names neither, so a
// narrower counter would derive the same address for two tasks of one parent account.
function sequenceKey(keyDomainId: string, accountIndex: number): string {
  return `${SEQUENCE_PREFIX}${encodeURIComponent(keyDomainId)}/${accountIndex}`
}

function sameAccount(task: TaskPeaTask, scope: TaskPeaScope): boolean {
  return (
    task.scope.network === scope.network &&
    task.scope.keyDomainId === scope.keyDomainId &&
    task.scope.accountId === scope.accountId &&
    task.scope.accountIndex === scope.accountIndex
  )
}

function parseStoredTasks(value: unknown, scope: TaskPeaScope): TaskPeaTask[] {
  if (value === undefined) return []
  const record = readRecord(value, 'stored task PEA tasks')
  assertExactKeys(record, ['schemaVersion', 'tasks'], [], 'stored task PEA tasks')
  readLiteral(record.schemaVersion, [1], 'stored task PEA schemaVersion')
  const tasks = [
    ...readArray(record.tasks, 'stored task PEA tasks', parseTaskPeaTask, MAX_TASKS_PER_ACCOUNT)
  ]
  if (tasks.some(task => !sameAccount(task, scope))) {
    throw new Error('Stored task PEA tasks belong to another account')
  }
  if (new Set(tasks.map(task => task.taskSequence)).size !== tasks.length) {
    throw new Error('Stored task PEA tasks reuse a sequence')
  }
  return tasks
}

// Reads an account's task list when only its storage key is known. A list that fails to parse
// is skipped: signing parses the same list before every gate decision, so it authorizes nothing.
function readStoredTasksAt(key: string, value: unknown): TaskPeaTask[] | null {
  try {
    const stored = readRecord(value, 'stored task PEA tasks').tasks
    if (!Array.isArray(stored) || stored.length === 0) return null
    const scope = parseTaskPeaTask(stored[0]).scope
    return tasksKey(scope) === key ? parseStoredTasks(value, scope) : null
  } catch {
    return null
  }
}

/** Whether an address is a leg of one of the account's tasks, retired legs included. */
export async function isTaskPeaLegAddress(
  scope: Pick<TaskPeaScope, 'network' | 'keyDomainId' | 'accountId'>,
  family: TaskPeaLegFamily,
  address: string
): Promise<boolean> {
  const key = tasksKey(scope)
  const tasks = readStoredTasksAt(key, (await chrome.storage.local.get(key))[key]) ?? []
  return tasks.some(task =>
    task.legs.some(
      leg =>
        leg.family === family &&
        (family === 'evm'
          ? leg.address.toLowerCase() === address.toLowerCase()
          : leg.address === address)
    )
  )
}

function parseStoredSequence(value: unknown): number {
  const record = readRecord(value, 'stored task PEA sequence')
  assertExactKeys(record, ['schemaVersion', 'next'], [], 'stored task PEA sequence')
  readLiteral(record.schemaVersion, [1], 'stored task PEA sequence schemaVersion')
  return readSafeInteger(record.next, 'stored task PEA next sequence', MAX_BIP32_INDEX + 1)
}

function keyDomainOfKey(key: string): string | null {
  const prefix = key.startsWith(TASKS_PREFIX)
    ? TASKS_PREFIX
    : key.startsWith(SEQUENCE_PREFIX)
      ? SEQUENCE_PREFIX
      : key.startsWith(SEARCHED_PREFIX)
        ? SEARCHED_PREFIX
        : null
  if (!prefix) return null
  const parts = key.slice(prefix.length).split('/')
  const encoded = prefix === SEQUENCE_PREFIX ? parts[0] : parts[1]
  return encoded === undefined ? null : decodeURIComponent(encoded)
}

export class ChromeTaskPeaStore implements TaskPeaStore {
  reserveTaskSequence(keyDomainId: string, accountIndex: number): Promise<number> {
    const key = sequenceKey(keyDomainId, accountIndex)
    return taskPeaWrites.run(async () => {
      const stored = (await chrome.storage.local.get(key))[key]
      const next = stored === undefined ? 0 : parseStoredSequence(stored)
      if (next > MAX_BIP32_INDEX) throw new Error('Task PEA sequences are exhausted')
      await chrome.storage.local.set({ [key]: { schemaVersion: 1, next: next + 1 } })
      return next
    })
  }

  async listTasks(scopeValue: TaskPeaScope): Promise<readonly TaskPeaTask[]> {
    const scope = parseTaskPeaScope(scopeValue)
    const key = tasksKey(scope)
    return Object.freeze(parseStoredTasks((await chrome.storage.local.get(key))[key], scope))
  }

  insertTask(taskValue: TaskPeaTask): Promise<void> {
    const task = parseTaskPeaTask(taskValue)
    const key = tasksKey(task.scope)
    return taskPeaWrites.run(async () => {
      const tasks = parseStoredTasks((await chrome.storage.local.get(key))[key], task.scope)
      if (tasks.some(stored => stored.taskSequence === task.taskSequence)) {
        throw new Error('Task PEA task already exists')
      }
      tasks.push(task)
      tasks.sort((left, right) => left.taskSequence - right.taskSequence)
      await chrome.storage.local.set({ [key]: { schemaVersion: 1, tasks } })
    })
  }

  restoreTasks(
    scopeValue: TaskPeaScope,
    found: readonly TaskPeaTask[],
    nextSequence: number
  ): Promise<RestoredTaskPeaTasks> {
    const scope = parseTaskPeaScope(scopeValue)
    const recovered = found.map(task => parseTaskPeaTask(task))
    if (recovered.some(task => !sameAccount(task, scope) || task.recoveredAt === undefined)) {
      throw new Error('Recovered task PEA tasks do not match their account')
    }
    const key = tasksKey(scope)
    const counterKey = sequenceKey(scope.keyDomainId, scope.accountIndex)
    return taskPeaWrites.run(async () => {
      const stored = await chrome.storage.local.get([key, counterKey])
      const merged = mergeRecoveredTaskPeaTasks(parseStoredTasks(stored[key], scope), recovered)
      const counter = stored[counterKey] === undefined ? 0 : parseStoredSequence(stored[counterKey])
      const next = Math.max(counter, nextSequence)
      if (!Number.isSafeInteger(next) || next > MAX_BIP32_INDEX + 1) {
        throw new Error('Task PEA sequences are exhausted')
      }
      await chrome.storage.local.set({
        [key]: { schemaVersion: 1, tasks: merged.tasks },
        [counterKey]: { schemaVersion: 1, next }
      })
      return Object.freeze({ tasks: merged.restored, nextSequence: next })
    })
  }

  async wasSearched(scopeValue: TaskPeaScope): Promise<boolean> {
    const key = searchedKey(parseTaskPeaScope(scopeValue))
    return (await chrome.storage.local.get(key))[key] === true
  }

  markSearched(scopeValue: TaskPeaScope): Promise<void> {
    const key = searchedKey(parseTaskPeaScope(scopeValue))
    return taskPeaWrites.run(() => chrome.storage.local.set({ [key]: true }))
  }

  updateTask(
    scopeValue: TaskPeaScope,
    taskSequence: number,
    update: (task: TaskPeaTask) => TaskPeaTask
  ): Promise<TaskPeaTask> {
    const scope = parseTaskPeaScope(scopeValue)
    const key = tasksKey(scope)
    return taskPeaWrites.run(async () => {
      const tasks = parseStoredTasks((await chrome.storage.local.get(key))[key], scope)
      const index = tasks.findIndex(task => task.taskSequence === taskSequence)
      const current = tasks[index]
      if (!current) throw new Error('Task PEA task does not exist')
      const next = parseTaskPeaTask(update(current))
      if (!sameAccount(next, scope) || next.taskSequence !== taskSequence) {
        throw new Error('Task PEA update changed its scope')
      }
      tasks[index] = next
      await chrome.storage.local.set({ [key]: { schemaVersion: 1, tasks } })
      return next
    })
  }

  /** Revokes every task authorization the origin holds, in every account and network mode. */
  revokeOriginAuthorizations(origin: string, now: number): Promise<void> {
    return taskPeaWrites.run(async () => {
      const stored = await chrome.storage.local.get(null)
      const updates: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(stored)) {
        if (!key.startsWith(TASKS_PREFIX)) continue
        const tasks = readStoredTasksAt(key, value)
        if (!tasks?.some(task => task.authorization?.origin === origin)) continue
        updates[key] = {
          schemaVersion: 1,
          tasks: tasks.map(task =>
            task.authorization?.origin === origin ? revokeTaskPeaAuthorization(task, now) : task
          )
        }
      }
      if (Object.keys(updates).length > 0) await chrome.storage.local.set(updates)
    })
  }

  removeAccount(keyDomainId: string, accountId: string): Promise<void> {
    return taskPeaWrites.run(() =>
      chrome.storage.local.remove(
        NETWORKS.flatMap(network => {
          const account = { network, keyDomainId, accountId }
          return [tasksKey(account), searchedKey(account)]
        })
      )
    )
  }

  removeKeyDomain(keyDomainId: string): Promise<void> {
    return taskPeaWrites.run(async () => {
      const stored = await chrome.storage.local.get(null)
      const keys = Object.keys(stored).filter(key => keyDomainOfKey(key) === keyDomainId)
      if (keys.length > 0) await chrome.storage.local.remove(keys)
    })
  }

  clearAll(): Promise<void> {
    return taskPeaWrites.run(async () => {
      const stored = await chrome.storage.local.get(null)
      const keys = Object.keys(stored).filter(
        key =>
          key.startsWith(TASKS_PREFIX) ||
          key.startsWith(SEQUENCE_PREFIX) ||
          key.startsWith(SEARCHED_PREFIX)
      )
      if (keys.length > 0) await chrome.storage.local.remove(keys)
    })
  }
}

type DerivedTaskPea = Readonly<{ address: string; appId: string }>

export interface TaskPeaDeriver {
  deriveEvmTaskPeas(
    keyDomainId: KeyDomainId,
    addressIndex: number,
    appIds: readonly string[]
  ): Promise<readonly DerivedTaskPea[]>
  deriveSolanaTaskPeas(
    keyDomainId: KeyDomainId,
    accountIndex: number,
    appIds: readonly string[]
  ): Promise<readonly DerivedTaskPea[]>
}

export class TaskPeaService {
  private readonly store: TaskPeaStore
  private readonly deriver: TaskPeaDeriver
  private readonly now: () => number

  constructor(
    options: Readonly<{ deriver: TaskPeaDeriver; store?: TaskPeaStore; now?: () => number }>
  ) {
    this.deriver = options.deriver
    this.store = options.store ?? new ChromeTaskPeaStore()
    this.now = options.now ?? Date.now
  }

  async createTask(
    input: Readonly<{
      scope: TaskPeaScope
      scene: TaskPeaScene
      legFamilies: readonly TaskPeaLegFamily[]
      // Whether a task number's addresses were used before, such as on another device; the task
      // then takes the next number.
      isUsed?: (taskSequence: number, addresses: readonly string[]) => Promise<boolean>
    }>
  ): Promise<TaskPeaTask> {
    const scope = parseTaskPeaScope(input.scope)
    const scene = readLiteral(input.scene, TASK_PEA_SCENES, 'task PEA scene')
    const legFamilies = readArray(
      input.legFamilies,
      'task PEA leg families',
      (family, legIndex) =>
        readLiteral(family, TASK_PEA_LEG_FAMILIES, `task PEA leg ${legIndex} family`),
      MAX_TASK_PEA_LEGS
    )
    if (legFamilies.length === 0) throw new Error('Task PEA leg count must be positive')
    for (let attempt = 0; attempt < MAX_TASK_NUMBER_ATTEMPTS; attempt += 1) {
      // A reserved sequence is never released, even when derivation fails, so no leg address
      // is handed out twice. Seed-only recovery must therefore tolerate sequence gaps.
      const taskSequence = await this.store.reserveTaskSequence(
        scope.keyDomainId,
        scope.accountIndex
      )
      const addresses = await this.deriveLegs(scope, taskSequence, legFamilies)
      if (await input.isUsed?.(taskSequence, addresses)) continue
      const task = createTaskPeaTask({
        scope,
        taskSequence,
        scene,
        legs: legFamilies.map((family, legIndex) => ({ family, address: addresses[legIndex] })),
        now: this.now()
      })
      await this.store.insertTask(task)
      return task
    }
    throw new Error('No unused task PEA sequence was found')
  }

  private async deriveLegs(
    scope: TaskPeaScope,
    taskSequence: number,
    legFamilies: readonly TaskPeaLegFamily[]
  ): Promise<readonly string[]> {
    const keyDomainId = parseKeyDomainId(scope.keyDomainId)
    const addresses: string[] = []
    // Each family derives its legs in one worker call; every leg keeps its task-wide appId,
    // so recovery maps an appId back to exactly one leg whatever its family.
    for (const family of TASK_PEA_LEG_FAMILIES) {
      const legIndexes = legFamilies.flatMap((legFamily, legIndex) =>
        legFamily === family ? [legIndex] : []
      )
      if (legIndexes.length === 0) continue
      const appIds = legIndexes.map(legIndex => taskPeaAppId(taskSequence, legIndex))
      const accounts =
        family === 'evm'
          ? await this.deriver.deriveEvmTaskPeas(keyDomainId, scope.accountIndex, appIds)
          : await this.deriver.deriveSolanaTaskPeas(keyDomainId, scope.accountIndex, appIds)
      if (
        accounts.length !== appIds.length ||
        accounts.some((account, index) => account.appId !== appIds[index])
      ) {
        throw new Error('Derived task PEAs do not match their task')
      }
      legIndexes.forEach((legIndex, index) => {
        addresses[legIndex] = accounts[index].address
      })
    }
    return addresses
  }

  markSearched(scope: TaskPeaScope): Promise<void> {
    return this.store.markSearched(scope)
  }

  listTasks(scope: TaskPeaScope): Promise<readonly TaskPeaTask[]> {
    return this.store.listTasks(parseTaskPeaScope(scope))
  }

  /** The BSC addresses of legs 0 to `legCount` - 1 of each task number, derived 20 at a time. */
  async deriveEvmLegs(
    scope: TaskPeaScope,
    taskSequences: readonly number[],
    legCount: number
  ): Promise<readonly (readonly string[])[]> {
    const parsedScope = parseTaskPeaScope(scope)
    const keyDomainId = parseKeyDomainId(parsedScope.keyDomainId)
    const appIds = taskSequences.flatMap(taskSequence =>
      Array.from({ length: legCount }, (_, legIndex) => taskPeaAppId(taskSequence, legIndex))
    )
    const addresses: string[] = []
    for (let start = 0; start < appIds.length; start += MAX_TASK_PEA_LEGS) {
      const chunk = appIds.slice(start, start + MAX_TASK_PEA_LEGS)
      const accounts = await this.deriver.deriveEvmTaskPeas(
        keyDomainId,
        parsedScope.accountIndex,
        chunk
      )
      if (
        accounts.length !== chunk.length ||
        accounts.some((account, index) => account.appId !== chunk[index])
      ) {
        throw new Error('Derived task PEAs do not match their task')
      }
      addresses.push(...accounts.map(account => account.address))
    }
    return taskSequences.map((_, index) =>
      addresses.slice(index * legCount, (index + 1) * legCount)
    )
  }

  /**
   * Stores tasks found on chain from the recovery phrase, each with the BSC addresses given and
   * `recoveredAt` set, and moves the next task number to at least `nextSequence`, in one write.
   * Pass only task numbers this device never funded; see mergeRecoveredTaskPeaTasks.
   */
  restoreTasks(
    scope: TaskPeaScope,
    found: readonly Readonly<{ taskSequence: number; addresses: readonly string[] }>[],
    nextSequence: number
  ): Promise<RestoredTaskPeaTasks> {
    const parsedScope = parseTaskPeaScope(scope)
    const now = this.now()
    return this.store.restoreTasks(
      parsedScope,
      found.map(item =>
        createTaskPeaTask({
          scope: parsedScope,
          taskSequence: item.taskSequence,
          scene: 'generic',
          legs: item.addresses.map(address => ({ family: 'evm' as const, address })),
          now,
          recovered: true
        })
      ),
      nextSequence
    )
  }

  transitionLeg(
    scope: TaskPeaScope,
    taskSequence: number,
    legIndex: number,
    to: TaskPeaLegState
  ): Promise<TaskPeaTask> {
    return this.store.updateTask(parseTaskPeaScope(scope), taskSequence, task =>
      transitionTaskPeaLeg(task, legIndex, to, this.now())
    )
  }

  /** Reserves a wallet-built trade against the task authorization; see reserveTaskPeaTrade. */
  reserveTrade(
    scope: TaskPeaScope,
    taskSequence: number,
    input: Parameters<typeof reserveTaskPeaTrade>[1]
  ): Promise<TaskPeaTask> {
    return this.store.updateTask(parseTaskPeaScope(scope), taskSequence, task =>
      reserveTaskPeaTrade(task, input)
    )
  }

  authorizeTask(
    scope: TaskPeaScope,
    taskSequence: number,
    authorization: TaskPeaAuthorization
  ): Promise<TaskPeaTask> {
    return this.store.updateTask(parseTaskPeaScope(scope), taskSequence, task =>
      authorizeTaskPeaTask(task, authorization)
    )
  }

  /**
   * Moves legs into sweeping and retires those whose on-chain balances are already empty.
   * Retired is terminal, so emptiness is checked by the caller against chain state; legs that
   * still hold value stay in sweeping. Once every leg is retired the authorization is dropped.
   */
  async retireLegs(
    scope: TaskPeaScope,
    taskSequence: number,
    legIndexes: readonly number[],
    isEmpty: (leg: TaskPeaLeg) => Promise<boolean>
  ): Promise<TaskPeaTask> {
    const parsedScope = parseTaskPeaScope(scope)
    const requested = [...new Set(legIndexes)]
    let task = await this.store.updateTask(parsedScope, taskSequence, current =>
      requested.reduce((next, legIndex) => {
        const leg = next.legs[legIndex]
        if (!leg) throw new Error('task PEA leg does not exist')
        return leg.state === 'active' || leg.state === 'holding'
          ? transitionTaskPeaLeg(next, legIndex, 'sweeping', this.now())
          : next
      }, current)
    )
    const empty = new Set<number>()
    for (const legIndex of requested) {
      const leg = task.legs[legIndex]
      if (leg?.state === 'sweeping' && (await isEmpty(leg))) empty.add(legIndex)
    }
    task = await this.store.updateTask(parsedScope, taskSequence, current => {
      const retired = [...empty].reduce(
        (next, legIndex) =>
          next.legs[legIndex]?.state === 'sweeping'
            ? transitionTaskPeaLeg(next, legIndex, 'retired', this.now())
            : next,
        current
      )
      return retired.authorization !== undefined &&
        retired.legs.every(leg => leg.state === 'retired')
        ? revokeTaskPeaAuthorization(retired, this.now())
        : retired
    })
    return task
  }
}
