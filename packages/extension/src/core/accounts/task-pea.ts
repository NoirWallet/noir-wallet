import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { parseTaskPeaAuthorization, type TaskPeaAuthorization } from './task-pea-authorization'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  taskPeaAppId
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'

// chrome.storage.local key prefix for each account's task records.
export const TASK_PEA_TASKS_STORAGE_PREFIX = 'task_pea_tasks_v1:'

export const TASK_PEA_SCENES = Object.freeze(['generic', 'meme', 'gacha', 'perpetual'] as const)
export type TaskPeaScene = (typeof TASK_PEA_SCENES)[number]

// EVM legs use PEA v1 with an appId; Solana legs use PEA v2 with the same appId namespace.
export const TASK_PEA_LEG_FAMILIES = Object.freeze(['evm', 'solana'] as const)
export type TaskPeaLegFamily = (typeof TASK_PEA_LEG_FAMILIES)[number]

export const TASK_PEA_LEG_STATES = Object.freeze([
  'active',
  'holding',
  'sweeping',
  'retired'
] as const)
export type TaskPeaLegState = (typeof TASK_PEA_LEG_STATES)[number]

// Retired is terminal so a swept appId never returns to service; a failed sweep may resume.
const TASK_PEA_LEG_TRANSITIONS: Readonly<Record<TaskPeaLegState, readonly TaskPeaLegState[]>> =
  Object.freeze({
    active: Object.freeze(['holding', 'sweeping'] as const),
    holding: Object.freeze(['active', 'sweeping'] as const),
    sweeping: Object.freeze(['active', 'holding', 'retired'] as const),
    retired: Object.freeze([] as const)
  })

export interface TaskPeaScope {
  readonly network: 'mainnet' | 'testnet'
  readonly keyDomainId: string
  readonly accountId: string
  // Software accounts derive every family at this index: EVM legs use the PEA v1 parent
  // m/44'/60'/0'/0/{accountIndex}, Solana legs the PEA v2 parent m/44'/501'/{accountIndex}'/0'.
  readonly accountIndex: number
}

export interface TaskPeaLeg {
  readonly legIndex: number
  readonly family: TaskPeaLegFamily
  readonly appId: string
  readonly address: string
  readonly state: TaskPeaLegState
  readonly stateChangedAt: number
}

export interface TaskPeaTask {
  readonly schemaVersion: 1
  readonly scope: TaskPeaScope
  readonly taskSequence: number
  readonly scene: TaskPeaScene
  readonly createdAt: number
  readonly updatedAt: number
  readonly legs: readonly TaskPeaLeg[]
  // At most one authorization at a time; a new grant replaces the old one and its spend.
  readonly authorization?: TaskPeaAuthorization
  // When the wallet found this task on chain from its recovery phrase: a task made on another
  // device, whose funding and trades this device never saw.
  readonly recoveredAt?: number
}

function readTimestamp(value: unknown, label: string): number {
  return readSafeInteger(value, label, Number.MAX_SAFE_INTEGER)
}

function readLegAddress(value: unknown, family: TaskPeaLegFamily, label: string): string {
  if (family === 'solana') {
    try {
      return parseSolanaPublicKey(readString(value, label, 44))
    } catch {
      throw new Error(`${label} is invalid`)
    }
  }
  const address = readString(value, label, 42)
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`${label} is invalid`)
  return address
}

// EVM addresses are case-insensitive hex while Solana base58 is case-sensitive.
function legAddressKey(leg: TaskPeaLeg): string {
  return leg.family === 'evm' ? `evm:${leg.address.toLowerCase()}` : `solana:${leg.address}`
}

export function parseTaskPeaScope(value: unknown): TaskPeaScope {
  const record = readRecord(value, 'task PEA scope')
  assertExactKeys(
    record,
    ['network', 'keyDomainId', 'accountId', 'accountIndex'],
    [],
    'task PEA scope'
  )
  return Object.freeze({
    network: readLiteral(record.network, ['mainnet', 'testnet'], 'task PEA network'),
    keyDomainId: readString(record.keyDomainId, 'task PEA keyDomainId', 256),
    accountId: readString(record.accountId, 'task PEA accountId', 256),
    accountIndex: readSafeInteger(record.accountIndex, 'task PEA accountIndex', MAX_BIP32_INDEX)
  })
}

function parseTaskPeaLeg(value: unknown, index: number, taskSequence: number): TaskPeaLeg {
  const label = `task PEA leg ${index}`
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['legIndex', 'family', 'appId', 'address', 'state', 'stateChangedAt'],
    [],
    label
  )
  const legIndex = readSafeInteger(record.legIndex, `${label}.legIndex`, MAX_TASK_PEA_LEGS - 1)
  if (legIndex !== index) throw new Error(`${label} is out of order`)
  const appId = readString(record.appId, `${label}.appId`, 64)
  if (appId !== taskPeaAppId(taskSequence, legIndex)) {
    throw new Error(`${label} appId does not match its task`)
  }
  const family = readLiteral(record.family, TASK_PEA_LEG_FAMILIES, `${label}.family`)
  return Object.freeze({
    legIndex,
    family,
    appId,
    address: readLegAddress(record.address, family, `${label}.address`),
    state: readLiteral(record.state, TASK_PEA_LEG_STATES, `${label}.state`),
    stateChangedAt: readTimestamp(record.stateChangedAt, `${label}.stateChangedAt`)
  })
}

// Task records track funded addresses, so a malformed record fails loudly instead of disappearing.
export function parseTaskPeaTask(value: unknown): TaskPeaTask {
  const record = readRecord(value, 'task PEA task')
  assertExactKeys(
    record,
    ['schemaVersion', 'scope', 'taskSequence', 'scene', 'createdAt', 'updatedAt', 'legs'],
    ['authorization', 'recoveredAt'],
    'task PEA task'
  )
  readLiteral(record.schemaVersion, [1], 'task PEA schemaVersion')
  const taskSequence = readSafeInteger(record.taskSequence, 'task PEA sequence', MAX_BIP32_INDEX)
  const createdAt = readTimestamp(record.createdAt, 'task PEA createdAt')
  const updatedAt = readTimestamp(record.updatedAt, 'task PEA updatedAt')
  if (updatedAt < createdAt) throw new Error('task PEA updatedAt precedes createdAt')
  const legs = readArray(
    record.legs,
    'task PEA legs',
    (leg, index) => parseTaskPeaLeg(leg, index, taskSequence),
    MAX_TASK_PEA_LEGS
  )
  if (legs.length === 0) throw new Error('task PEA task has no legs')
  if (new Set(legs.map(legAddressKey)).size !== legs.length) {
    throw new Error('task PEA legs reuse an address')
  }
  if (legs.some(leg => leg.stateChangedAt < createdAt || leg.stateChangedAt > updatedAt)) {
    throw new Error('task PEA leg state time is outside its task')
  }
  const authorization =
    record.authorization === undefined ? undefined : parseTaskPeaAuthorization(record.authorization)
  if (
    authorization &&
    (authorization.authorizedAt < createdAt || authorization.authorizedAt > updatedAt)
  ) {
    throw new Error('task PEA authorization time is outside its task')
  }
  const recoveredAt =
    record.recoveredAt === undefined
      ? undefined
      : readTimestamp(record.recoveredAt, 'task PEA recoveredAt')
  if (recoveredAt !== undefined && (recoveredAt < createdAt || recoveredAt > updatedAt)) {
    throw new Error('task PEA recovery time is outside its task')
  }
  return Object.freeze({
    schemaVersion: 1,
    scope: parseTaskPeaScope(record.scope),
    taskSequence,
    scene: readLiteral(record.scene, TASK_PEA_SCENES, 'task PEA scene'),
    createdAt,
    updatedAt,
    legs,
    ...(authorization === undefined ? {} : { authorization }),
    ...(recoveredAt === undefined ? {} : { recoveredAt })
  })
}

export function createTaskPeaTask(
  input: Readonly<{
    scope: TaskPeaScope
    taskSequence: number
    scene: TaskPeaScene
    legs: readonly Readonly<{ family: TaskPeaLegFamily; address: string }>[]
    now: number
    // A task found on chain rather than made here.
    recovered?: boolean
  }>
): TaskPeaTask {
  return parseTaskPeaTask({
    schemaVersion: 1,
    scope: input.scope,
    taskSequence: input.taskSequence,
    scene: input.scene,
    createdAt: input.now,
    updatedAt: input.now,
    legs: input.legs.map(({ family, address }, legIndex) => ({
      legIndex,
      family,
      appId: taskPeaAppId(input.taskSequence, legIndex),
      address,
      state: 'active',
      stateChangedAt: input.now
    })),
    ...(input.recovered ? { recoveredAt: input.now } : {})
  })
}

/**
 * Adds tasks found on chain to an account's stored tasks, by task number. A stored task keeps its
 * number unless it is one this device made with only BSC addresses and never funded: its
 * addresses are the ones found on chain, so the found task replaces it and keeps its scene and
 * creation time. The caller passes only task numbers this device never funded. Returns every task
 * after the merge, in order, and the tasks it added or replaced.
 */
export function mergeRecoveredTaskPeaTasks(
  stored: readonly TaskPeaTask[],
  found: readonly TaskPeaTask[]
): Readonly<{ tasks: readonly TaskPeaTask[]; restored: readonly TaskPeaTask[] }> {
  const tasks = [...stored]
  const restored: TaskPeaTask[] = []
  for (const task of found) {
    const index = tasks.findIndex(item => item.taskSequence === task.taskSequence)
    const current = tasks[index]
    if (
      current &&
      (current.recoveredAt !== undefined || current.legs.some(leg => leg.family !== 'evm'))
    ) {
      continue
    }
    const next = current
      ? parseTaskPeaTask({ ...task, scene: current.scene, createdAt: current.createdAt })
      : task
    if (current) tasks[index] = next
    else tasks.push(next)
    restored.push(next)
  }
  tasks.sort((left, right) => left.taskSequence - right.taskSequence)
  return Object.freeze({ tasks: Object.freeze(tasks), restored: Object.freeze(restored) })
}

export function canTransitionTaskPeaLeg(from: TaskPeaLegState, to: TaskPeaLegState): boolean {
  return TASK_PEA_LEG_TRANSITIONS[from].includes(to)
}

export function transitionTaskPeaLeg(
  task: TaskPeaTask,
  legIndex: number,
  to: TaskPeaLegState,
  now: number
): TaskPeaTask {
  const leg = task.legs[legIndex]
  if (!leg) throw new Error('task PEA leg does not exist')
  if (!canTransitionTaskPeaLeg(leg.state, to)) {
    throw new Error(`task PEA leg cannot move from ${leg.state} to ${to}`)
  }
  const changedAt = Math.max(now, task.updatedAt)
  return parseTaskPeaTask({
    ...task,
    updatedAt: changedAt,
    legs: task.legs.map(current =>
      current.legIndex === legIndex ? { ...current, state: to, stateChangedAt: changedAt } : current
    )
  })
}

export function authorizeTaskPeaTask(
  task: TaskPeaTask,
  authorization: TaskPeaAuthorization
): TaskPeaTask {
  if (task.legs.every(leg => leg.state === 'retired')) {
    throw new Error('task PEA task has no leg left to authorize')
  }
  return parseTaskPeaTask({
    ...task,
    updatedAt: Math.max(task.updatedAt, authorization.authorizedAt),
    authorization
  })
}

export function revokeTaskPeaAuthorization(task: TaskPeaTask, now: number): TaskPeaTask {
  const { authorization: _revoked, ...rest } = task
  return parseTaskPeaTask({ ...rest, updatedAt: Math.max(now, task.updatedAt) })
}

export function taskPeaAccountKey(
  scope: Pick<TaskPeaScope, 'network' | 'keyDomainId' | 'accountId'>
): string {
  return [scope.network, scope.keyDomainId, scope.accountId].map(encodeURIComponent).join('/')
}
