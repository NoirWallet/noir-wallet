import { beforeEach, test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import { ChromeTaskPeaStore, TaskPeaService } from '../../../src/background/task/task-pea.ts'
import { parseSolanaPublicKey } from '../../../src/core/chains/solana/identifiers.ts'
import { canTransitionTaskPeaLeg, parseTaskPeaTask } from '../../../src/core/accounts/task-pea.ts'
import { createTaskPeaAuthorization } from '../../../src/core/accounts/task-pea-authorization.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'

const KEY_DOMAIN_ID = 'key-domain:task-pea-test'
const MAINNET = Object.freeze({
  network: 'mainnet',
  keyDomainId: KEY_DOMAIN_ID,
  accountId: 'account:task-pea-test',
  accountIndex: 0
})
const TESTNET = Object.freeze({ ...MAINNET, network: 'testnet' })
const OTHER_ACCOUNT = Object.freeze({
  ...MAINNET,
  accountId: 'account:task-pea-other',
  accountIndex: 1
})

let storage

function installChromeStorage() {
  const data = new Map()
  const clone = value => structuredClone(value)
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) {
            return Object.fromEntries([...data].map(([key, value]) => [key, clone(value)]))
          }
          const requested = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(
            requested.filter(key => data.has(key)).map(key => [key, clone(data.get(key))])
          )
        },
        async set(items) {
          for (const [key, value] of Object.entries(items)) data.set(key, clone(value))
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key)
        }
      }
    }
  }
  return data
}

function addressFor(appId) {
  return `0x${createHash('sha256').update(appId).digest('hex').slice(0, 40)}`
}

function solanaAddressFor(appId) {
  return encodeSolanaBase58(createHash('sha256').update(`solana:${appId}`).digest())
}

function evmLegs(count) {
  return Array.from({ length: count }, () => 'evm')
}

function createService({ deriveTaskPeas, calls = [] } = {}) {
  let clock = 1_000
  const derive = (family, addressFor) => async (keyDomainId, parentIndex, appIds) => {
    calls.push([family, keyDomainId, parentIndex, [...appIds]])
    if (deriveTaskPeas) return deriveTaskPeas(appIds, family)
    return appIds.map(appId => ({ appId, address: addressFor(appId) }))
  }
  return new TaskPeaService({
    now: () => clock++,
    deriver: {
      deriveEvmTaskPeas: derive('evm', addressFor),
      deriveSolanaTaskPeas: derive('solana', solanaAddressFor)
    }
  })
}

function taskKeys() {
  return [...storage.keys()].filter(key => key.startsWith('task_pea_'))
}

beforeEach(() => {
  storage = installChromeStorage()
})

test('creates task PEAs with sequential appIds shared across network modes', async () => {
  const calls = []
  const service = createService({ calls })

  const mainnetTask = await service.createTask({
    scope: MAINNET,
    scene: 'meme',
    legFamilies: evmLegs(3)
  })
  const testnetTask = await service.createTask({
    scope: TESTNET,
    scene: 'gacha',
    legFamilies: evmLegs(1)
  })

  expect(mainnetTask).toMatchObject({ taskSequence: 0, scene: 'meme', scope: MAINNET })
  expect(mainnetTask.legs.map(leg => [leg.appId, leg.address, leg.state])).toEqual([
    ['noir:task:v1:0:0', addressFor('noir:task:v1:0:0'), 'active'],
    ['noir:task:v1:0:1', addressFor('noir:task:v1:0:1'), 'active'],
    ['noir:task:v1:0:2', addressFor('noir:task:v1:0:2'), 'active']
  ])
  expect(testnetTask).toMatchObject({ taskSequence: 1, scope: TESTNET })
  expect(await service.listTasks(MAINNET)).toEqual([mainnetTask])
  expect(await service.listTasks(TESTNET)).toEqual([testnetTask])
  expect(calls).toEqual([
    ['evm', KEY_DOMAIN_ID, 0, ['noir:task:v1:0:0', 'noir:task:v1:0:1', 'noir:task:v1:0:2']],
    ['evm', KEY_DOMAIN_ID, 0, ['noir:task:v1:1:0']]
  ])
  await expect(
    service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(0) })
  ).rejects.toThrow()
  await expect(
    service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(21) })
  ).rejects.toThrow()
  await expect(
    service.createTask({ scope: MAINNET, scene: 'casino', legFamilies: evmLegs(1) })
  ).rejects.toThrow()
  await expect(
    service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: ['bitcoin'] })
  ).rejects.toThrow()
})

test('derives each leg family once while keeping task-wide appIds', async () => {
  const calls = []
  const service = createService({ calls })

  const task = await service.createTask({
    scope: OTHER_ACCOUNT,
    scene: 'meme',
    legFamilies: ['solana', 'evm', 'solana']
  })

  expect(calls).toEqual([
    ['evm', KEY_DOMAIN_ID, 1, ['noir:task:v1:0:1']],
    ['solana', KEY_DOMAIN_ID, 1, ['noir:task:v1:0:0', 'noir:task:v1:0:2']]
  ])
  expect(task.legs.map(leg => [leg.family, leg.appId, leg.address])).toEqual([
    ['solana', 'noir:task:v1:0:0', solanaAddressFor('noir:task:v1:0:0')],
    ['evm', 'noir:task:v1:0:1', addressFor('noir:task:v1:0:1')],
    ['solana', 'noir:task:v1:0:2', solanaAddressFor('noir:task:v1:0:2')]
  ])
  expect(await service.listTasks(OTHER_ACCOUNT)).toEqual([task])

  // Leg addresses must match their family, and base58 comparison stays case-sensitive.
  const [solanaLeg, evmLeg] = task.legs
  expect(() =>
    parseTaskPeaTask({ ...task, legs: [{ ...solanaLeg, address: evmLeg.address }] })
  ).toThrow('address is invalid')
  expect(() =>
    parseTaskPeaTask({ ...task, legs: [solanaLeg, { ...evmLeg, address: solanaLeg.address }] })
  ).toThrow(/leg 1\.address/)
  const caseVariant = [...solanaLeg.address]
    .map((character, index) => {
      const flipped =
        character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase()
      if (index === 0 || flipped === character) return undefined
      const candidate = `${solanaLeg.address.slice(0, index)}${flipped}${solanaLeg.address.slice(index + 1)}`
      try {
        return parseSolanaPublicKey(candidate)
      } catch {
        return undefined
      }
    })
    .find(candidate => candidate !== undefined)
  expect(caseVariant).toBeDefined()
  expect(
    parseTaskPeaTask({
      ...task,
      legs: [solanaLeg, { ...task.legs[1], family: 'solana', address: caseVariant }]
    }).legs
  ).toHaveLength(2)
  expect(() =>
    parseTaskPeaTask({
      ...task,
      legs: [solanaLeg, { ...task.legs[1], family: 'solana', address: solanaLeg.address }]
    })
  ).toThrow('reuse an address')

  const mismatched = createService({
    deriveTaskPeas: (appIds, family) =>
      appIds.map(appId => ({
        appId: family === 'solana' ? `${appId}0` : appId,
        address: family === 'solana' ? solanaAddressFor(appId) : addressFor(appId)
      }))
  })
  await expect(
    mismatched.createTask({ scope: MAINNET, scene: 'meme', legFamilies: ['evm', 'solana'] })
  ).rejects.toThrow('do not match')
})

test('tasks found on chain take only free task numbers or an unfunded BSC task made here', async () => {
  const service = createService()
  // Made here: task 0 with BSC addresses and task 1 with a Solana address, neither funded.
  const bsc = await service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(1) })
  await service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: ['solana'] })
  const found = taskSequence => ({
    taskSequence,
    addresses: [0, 1].map(legIndex => addressFor(`noir:task:v1:${taskSequence}:${legIndex}`))
  })

  const first = await service.restoreTasks(MAINNET, [found(0), found(1), found(4)], 5)
  expect(first.tasks.map(task => task.taskSequence)).toEqual([0, 4])
  expect(first.nextSequence).toBe(5)
  const tasks = await service.listTasks(MAINNET)
  expect(tasks.map(task => [task.taskSequence, task.legs.length, task.scene])).toEqual([
    [0, 2, 'meme'],
    [1, 1, 'meme'],
    [4, 2, 'generic']
  ])
  // Task 0 keeps when it was made here; its addresses are the ones found on chain.
  expect(tasks[0]).toMatchObject({ createdAt: bsc.createdAt })
  expect(tasks[0].recoveredAt).toBeGreaterThan(bsc.createdAt)
  expect(tasks[0].legs[0].address).toBe(bsc.legs[0].address)
  expect(tasks[1].recoveredAt).toBeUndefined()

  // Found again, nothing changes; the next task number never moves back.
  const again = await service.restoreTasks(MAINNET, [found(4)], 2)
  expect(again).toEqual({ tasks: [], nextSequence: 5 })
  expect(await service.listTasks(MAINNET)).toEqual(tasks)
  expect(
    (await service.createTask({ scope: TESTNET, scene: 'meme', legFamilies: evmLegs(1) }))
      .taskSequence
  ).toBe(5)
})

test('moves legs only through allowed states and keeps retired legs retired', async () => {
  const service = createService()
  const task = await service.createTask({ scope: MAINNET, scene: 'gacha', legFamilies: evmLegs(2) })

  await service.transitionLeg(MAINNET, task.taskSequence, 0, 'sweeping')
  await service.transitionLeg(MAINNET, task.taskSequence, 0, 'retired')
  await service.transitionLeg(MAINNET, task.taskSequence, 1, 'holding')
  const latest = await service.transitionLeg(MAINNET, task.taskSequence, 1, 'active')

  expect(latest.legs.map(leg => leg.state)).toEqual(['retired', 'active'])
  expect(latest.updatedAt).toBeGreaterThan(task.updatedAt)
  await expect(service.transitionLeg(MAINNET, task.taskSequence, 0, 'active')).rejects.toThrow(
    'cannot move from retired to active'
  )
  await expect(service.transitionLeg(MAINNET, task.taskSequence, 1, 'retired')).rejects.toThrow(
    'cannot move from active to retired'
  )
  await expect(service.transitionLeg(MAINNET, task.taskSequence, 5, 'holding')).rejects.toThrow()
  await expect(service.transitionLeg(MAINNET, 99, 0, 'holding')).rejects.toThrow()
  expect((await service.listTasks(MAINNET))[0].legs.map(leg => leg.state)).toEqual([
    'retired',
    'active'
  ])
  expect(canTransitionTaskPeaLeg('active', 'sweeping')).toBe(true)
  expect(canTransitionTaskPeaLeg('sweeping', 'retired')).toBe(true)
  expect(canTransitionTaskPeaLeg('holding', 'retired')).toBe(false)
  expect(canTransitionTaskPeaLeg('retired', 'sweeping')).toBe(false)
})

test('never reuses a reserved sequence when derivation fails or mismatches', async () => {
  let attempt = 0
  const service = createService({
    deriveTaskPeas: appIds => {
      attempt += 1
      if (attempt === 1) throw new Error('Worker unavailable')
      if (attempt === 2)
        return appIds.map(appId => ({ appId: `${appId}0`, address: addressFor(appId) }))
      return appIds.map(appId => ({ appId, address: addressFor(appId) }))
    }
  })

  await expect(
    service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(1) })
  ).rejects.toThrow('Worker unavailable')
  await expect(
    service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(1) })
  ).rejects.toThrow('do not match')
  expect(await service.listTasks(MAINNET)).toEqual([])
  const task = await service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(1) })
  expect(task.taskSequence).toBe(2)
  expect(task.legs[0].appId).toBe('noir:task:v1:2:0')
})

test('rejects corrupted task records instead of hiding funded addresses', async () => {
  const service = createService()
  const task = await service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(2) })
  const [key] = taskKeys().filter(entry => entry.startsWith('task_pea_tasks_v1:'))
  const stored = storage.get(key)

  storage.set(key, {
    ...stored,
    tasks: [{ ...stored.tasks[0], legs: [stored.tasks[0].legs[1], stored.tasks[0].legs[0]] }]
  })
  await expect(service.listTasks(MAINNET)).rejects.toThrow()

  storage.set(key, { ...stored, tasks: [{ ...stored.tasks[0], label: 'unexpected' }] })
  await expect(service.listTasks(MAINNET)).rejects.toThrow()

  const reusedAddress = { ...task.legs[1], address: task.legs[0].address }
  expect(() => parseTaskPeaTask({ ...task, legs: [task.legs[0], reusedAddress] })).toThrow(
    'reuse an address'
  )
  expect(() =>
    parseTaskPeaTask({ ...task, legs: [{ ...task.legs[0], appId: 'noir:task:v1:9:0' }] })
  ).toThrow('appId does not match')
})

test('scopes cleanup to the account, wallet, or full reset', async () => {
  const service = createService()
  const store = new ChromeTaskPeaStore()
  await service.createTask({ scope: MAINNET, scene: 'meme', legFamilies: evmLegs(1) })
  await service.createTask({ scope: TESTNET, scene: 'meme', legFamilies: evmLegs(1) })
  await service.createTask({ scope: OTHER_ACCOUNT, scene: 'gacha', legFamilies: evmLegs(1) })
  await service.createTask({
    scope: { ...MAINNET, keyDomainId: 'key-domain:task-pea-second' },
    scene: 'generic',
    legFamilies: evmLegs(1)
  })

  await store.removeAccount(KEY_DOMAIN_ID, MAINNET.accountId)
  expect(await service.listTasks(MAINNET)).toEqual([])
  expect(await service.listTasks(TESTNET)).toEqual([])
  expect(await service.listTasks(OTHER_ACCOUNT)).toHaveLength(1)
  const recreated = await service.createTask({
    scope: MAINNET,
    scene: 'meme',
    legFamilies: evmLegs(1)
  })
  expect(recreated.taskSequence).toBe(2)

  await store.removeKeyDomain(KEY_DOMAIN_ID)
  expect(taskKeys().every(key => key.includes('task-pea-second'))).toBe(true)
  expect(taskKeys()).toHaveLength(2)

  await store.clearAll()
  expect(taskKeys()).toEqual([])
})

test('retires only legs confirmed empty and drops the authorization with the last leg', async () => {
  const service = createService()
  const task = await service.createTask({
    scope: MAINNET,
    scene: 'meme',
    legFamilies: ['solana', 'solana']
  })
  await service.authorizeTask(
    MAINNET,
    task.taskSequence,
    createTaskPeaAuthorization({
      origin: 'https://app.zknoir.com',
      now: 5_000,
      durationMs: 60_000,
      solana: {
        chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        destinations: [],
        lamportsCap: '1',
        tokenCaps: [],
        maxPriorityFeeLamports: '0'
      }
    })
  )
  const emptyLegs = new Set([task.legs[0].address])
  const checked = []
  const isEmpty = async leg => {
    checked.push(leg.legIndex)
    return emptyLegs.has(leg.address)
  }

  const partial = await service.retireLegs(MAINNET, task.taskSequence, [0, 1], isEmpty)
  expect(partial.legs.map(leg => leg.state)).toEqual(['retired', 'sweeping'])
  expect(partial.authorization).toBeDefined()

  emptyLegs.add(task.legs[1].address)
  const done = await service.retireLegs(MAINNET, task.taskSequence, [0, 1], isEmpty)
  expect(done.legs.map(leg => leg.state)).toEqual(['retired', 'retired'])
  expect(done.authorization).toBeUndefined()
  // A retired leg is never checked again.
  expect(checked).toEqual([0, 1, 1])
  await expect(service.retireLegs(MAINNET, task.taskSequence, [7], isEmpty)).rejects.toThrow()
})
