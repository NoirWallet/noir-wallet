import { test } from 'node:test'
import { expect } from '@playwright/test'

import { toCaip25ErrorShape } from '../../../src/background/dapp/multichain-session-dapp-handler.ts'
import { createEvmJsonRpcReader, EvmTradeRefusedError } from '@noir-wallet/bsc-trade'
import {
  TaskPeaNotAuthorizedError,
  TaskPeaTransactionRejectedError
} from '../../../src/background/task/task-pea-signing.ts'
import { ChromeWorkbenchConnectionStore } from '../../../src/background/dapp/workbench/workbench-connections.ts'
import {
  WORKBENCH_ACCOUNT_UNAVAILABLE,
  WorkbenchDAppHandler
} from '../../../src/background/dapp/workbench/workbench-dapp-handler.ts'
import { TaskPeaTradeDeniedError } from '../../../src/core/accounts/task-pea-authorization.ts'
import { Caip25ProviderError } from '../../../src/core/dapp/caip25.ts'
import { Eip1193ProviderError } from '../../../src/core/dapp/eip1193.ts'

const ORIGIN = 'https://app.zknoir.com'
const CHAIN_ID = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const SCOPE = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'key-domain:workbench',
  accountId: 'account:workbench',
  accountIndex: 2
})
const ACCOUNT = Object.freeze({ scope: SCOPE, walletName: 'Wallet 1', accountName: 'Account 3' })
// Another account of the same wallet.
const SECOND_ACCOUNT = Object.freeze({
  scope: Object.freeze({ ...SCOPE, accountId: 'account:second', accountIndex: 3 }),
  walletName: 'Wallet 1',
  accountName: 'Account 4'
})
const NOT_CONNECTED = { code: 4100, message: 'Connect Noir Wallet to this site first.' }
const REQUEST_FAILED = { code: -32603, message: 'Noir Wallet could not complete the request.' }

function connectionKey(origin, scope) {
  return JSON.stringify([origin, scope.network, scope.keyDomainId, scope.accountId])
}

function memoryConnections(connected) {
  const keys = new Set(connected.map(([origin, scope]) => connectionKey(origin, scope)))
  return {
    has: async (origin, scope) => keys.has(connectionKey(origin, scope)),
    put: async (origin, scope) => {
      keys.add(connectionKey(origin, scope))
    }
  }
}
const SOLANA_LEG = 'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu'
const SHIELD = '61vsZeMvWughy4e93mcFUtEBghJbC9jvr4tBwxTCTZdJ'

function leg(legIndex, family, state = 'active') {
  return {
    legIndex,
    family,
    appId: `noir:task:v1:4:${legIndex}`,
    address: family === 'solana' ? SOLANA_LEG : `0x${'ab'.repeat(20)}`,
    state,
    stateChangedAt: 1_000
  }
}

const TASK = Object.freeze({
  schemaVersion: 1,
  scope: SCOPE,
  taskSequence: 4,
  scene: 'meme',
  createdAt: 1_000,
  updatedAt: 1_000,
  legs: [leg(0, 'solana'), leg(1, 'evm')]
})

const POLICY = Object.freeze({
  destinations: [SHIELD],
  lamportsCap: '500000000',
  tokenCaps: [],
  maxPriorityFeeLamports: '100000'
})

function createHandler({
  approve = true,
  signError,
  proofError,
  empty = true,
  funding = null,
  approveFunding = true,
  tradeError,
  task = TASK,
  ensureUnlocked,
  // The active account, or null when it cannot hold task addresses.
  account = ACCOUNT,
  unlocked = true,
  connected = true,
  connections,
  // The user's answer in the connect window, or a function giving it.
  approveConnection = true,
  // The wallet's auto-lock setting in ms; left out, the handler is not told it.
  autoLockMs,
  // How late a scheduled task step may run before the task pauses, in ms; left out, likewise.
  pauseAfterMs,
  // Whether the account's tasks were looked for on chain; left out, the handler is not told.
  searched,
  walletVersion,
  // False for a build without Solana operations; left out, the handler is not told.
  solanaTasksEnabled,
  // What the user does in the key export window, given its submit: whether one went through.
  keyExportWindow = async () => false
} = {}) {
  const calls = []
  const state = { account, unlocked }
  const store = connections ?? memoryConnections(connected ? [[ORIGIN, SCOPE]] : [])
  const handler = new WorkbenchDAppHandler({
    ...(ensureUnlocked ? { ensureUnlocked: () => ensureUnlocked(calls) } : {}),
    ...(solanaTasksEnabled === undefined ? {} : { solanaTasksEnabled }),
    funding: () => funding,
    approveFunding: async (origin, data) => {
      calls.push(['approveFunding', origin, data])
      return approveFunding
    },
    now: () => 50_000,
    loadContext: async () => {
      if (!state.account) throw new Caip25ProviderError(4100, WORKBENCH_ACCOUNT_UNAVAILABLE)
      return {
        scope: state.account.scope,
        solanaChainId: CHAIN_ID,
        solanaChainName: 'Solana Mainnet'
      }
    },
    readAccount: async () => state.account,
    isUnlocked: async () => state.unlocked,
    ...(autoLockMs === undefined ? {} : { readAutoLockMs: async () => autoLockMs }),
    ...(pauseAfterMs === undefined ? {} : { readPauseAfterMs: async () => pauseAfterMs }),
    ...(searched === undefined ? {} : { wasSearched: async () => searched }),
    ...(walletVersion === undefined ? {} : { walletVersion }),
    connections: store,
    approveConnection: async (origin, data) => {
      calls.push(['approveConnection', origin, data])
      return typeof approveConnection === 'function' ? approveConnection(state) : approveConnection
    },
    tasks: {
      async createTask(input) {
        calls.push(['createTask', input])
        return { ...TASK, legs: input.legFamilies.map((family, index) => leg(index, family)) }
      },
      async listTasks(scope) {
        calls.push(['listTasks', scope])
        return [task]
      },
      async authorizeTask(scope, taskSequence, authorization) {
        calls.push(['authorizeTask', taskSequence, authorization])
        return { ...task, authorization }
      },
      async reserveTrade(scope, taskSequence, input) {
        calls.push(['reserveTrade', taskSequence, input])
        if (tradeError) throw tradeError
        return TASK
      },
      async retireLegs(scope, taskSequence, legIndexes, isEmpty) {
        const legEmpty = await isEmpty(TASK.legs[0])
        calls.push(['retireLegs', taskSequence, legIndexes, legEmpty])
        return {
          ...TASK,
          legs: [leg(0, 'solana', legEmpty ? 'retired' : 'sweeping'), TASK.legs[1]]
        }
      }
    },
    signing: {
      async signSolanaTransaction(input) {
        calls.push(['sign', input])
        if (signError) throw signError
        return {
          legIndex: input.legIndex,
          signedTransaction: `signed:${input.transaction}`,
          transactionId: 'signature',
          approval: 'task-authorization'
        }
      },
      async signRelayLaneProof(input) {
        calls.push(['prove', input])
        if (proofError) throw proofError
        return { lanes: [SOLANA_LEG], signatures: ['proof-signature'] }
      }
    },
    approveAuthorization: async (origin, data) => {
      calls.push(['approve', origin, data])
      return approve
    },
    approveKeyExport: async (origin, data, submit) => {
      calls.push(['approveKeyExport', origin, data])
      return keyExportWindow(submit)
    },
    exportTaskKeys: async input => {
      calls.push(['exportTaskKeys', input])
      return 'the key file'
    },
    readSolanaLegHoldings: async address => {
      calls.push(['holdings', address])
      return { lamports: '24000000', tokens: [{ mint: 'MINT', amountRaw: '777', decimals: 5 }] }
    },
    isSolanaLegEmpty: async (address, chainId) => {
      calls.push(['isEmpty', address, chainId])
      return empty
    }
  })
  return { handler, calls, state }
}

const PROVISION = Object.freeze({
  method: 'noir_provisionPeaBatch',
  params: { scene: 'meme', legs: ['solana'] }
})

test('serves task methods only to the Noir workbench origins', async () => {
  const { handler, calls } = createHandler({ connected: false })
  for (const request of [
    PROVISION,
    { method: 'noir_connect', params: {} },
    { method: 'noir_getConnection', params: {} }
  ]) {
    await expect(handler.request(request, 'https://evil.example')).rejects.toMatchObject({
      code: 4200
    })
  }
  expect(calls).toEqual([])
})

test('tells the page only whether Shield holds enough for a BSC round, never an amount', async () => {
  let enough = false
  const checks = []
  const funding = {
    async checkShieldFunding(scope, principal, totalRaw) {
      checks.push([principal, totalRaw])
      return enough === null ? null : { enough }
    }
  }
  const bscTask = { ...TASK, legs: [leg(0, 'evm'), leg(1, 'evm')] }
  const { handler, state } = createHandler({ task: bscTask, funding })
  const check = () =>
    handler.request(
      {
        method: 'noir_checkShieldFunding',
        params: { taskSequence: 4, totalRaw: '6000000000000000' }
      },
      ORIGIN
    )
  await expect(check()).resolves.toEqual({ status: 'short' })
  expect(checks).toEqual([['bnb', '6000000000000000']])
  enough = true
  await expect(check()).resolves.toEqual({ status: 'enough' })
  enough = null
  await expect(check()).resolves.toEqual({ status: 'unknown' })
  // A locked wallet is not asked, and opens no window.
  state.unlocked = false
  checks.length = 0
  await expect(check()).resolves.toEqual({ status: 'unknown' })
  expect(checks).toEqual([])
})

test('a Solana task gets no Shield check', async () => {
  const funding = {
    checkShieldFunding: async () => {
      throw new Error('not asked')
    }
  }
  const { handler } = createHandler({ funding })
  await expect(
    handler.request(
      { method: 'noir_checkShieldFunding', params: { taskSequence: 4, totalRaw: '1' } },
      ORIGIN
    )
  ).resolves.toEqual({ status: 'unknown' })
})

test('a build without Solana creates BSC task addresses only', async () => {
  const { handler, calls } = createHandler({ solanaTasksEnabled: false })
  for (const legs of [['solana'], ['evm', 'solana']]) {
    await expect(
      handler.request({ method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs } }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  expect(calls.filter(call => call[0] === 'createTask')).toEqual([])
  await handler.request(
    { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: ['evm'] } },
    ORIGIN
  )
  expect(calls.filter(call => call[0] === 'createTask')).toHaveLength(1)
})

test('connects the site to the active account once, after the user approves', async () => {
  const { handler, calls } = createHandler({ connected: false })
  const getConnection = () => handler.request({ method: 'noir_getConnection' }, ORIGIN)
  await expect(getConnection()).resolves.toEqual({ status: 'disconnected' })
  // Until then every task method is refused, the progress read included.
  await expect(handler.request(PROVISION, ORIGIN)).rejects.toMatchObject(NOT_CONNECTED)
  await expect(
    handler.request({ method: 'noir_getTaskFunding', params: { taskSequence: 4 } }, ORIGIN)
  ).rejects.toMatchObject(NOT_CONNECTED)
  expect(calls).toEqual([])

  const connected = {
    status: 'connected',
    walletName: 'Wallet 1',
    accountName: 'Account 3',
    canExportTaskKeys: true
  }
  await expect(handler.request({ method: 'noir_connect' }, ORIGIN)).resolves.toEqual(connected)
  expect(calls).toEqual([
    ['approveConnection', ORIGIN, { walletName: 'Wallet 1', accountName: 'Account 3' }]
  ])
  // Connected: no second window, and the page learns the two names and that it may offer to export
  // a task's keys, and nothing else.
  await expect(handler.request({ method: 'noir_connect', params: {} }, ORIGIN)).resolves.toEqual(
    connected
  )
  await expect(getConnection()).resolves.toEqual(connected)
  expect(calls.filter(call => call[0] === 'approveConnection')).toHaveLength(1)
  // A connected site also learns how long the wallet stays unlocked and how late a task step may
  // run before the task pauses, to plan its tasks and say so.
  const timed = createHandler({ autoLockMs: 900_000, pauseAfterMs: 600_000 })
  await expect(timed.handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual({
    ...connected,
    autoLockMs: 900_000,
    pauseAfterMs: 600_000
  })
  await expect(timed.handler.request({ method: 'noir_connect' }, ORIGIN)).resolves.toEqual({
    ...connected,
    autoLockMs: 900_000,
    pauseAfterMs: 600_000
  })
  // A test build says which one it is, also while locked.
  const versioned = createHandler({ walletVersion: '2.1.4-dev.1', unlocked: false })
  await expect(
    versioned.handler.request({ method: 'noir_getConnection' }, ORIGIN)
  ).resolves.toEqual({ status: 'locked', walletVersion: '2.1.4-dev.1' })
  // It is told to ask for a search of the account's batches until one was done on this device.
  for (const searched of [false, true]) {
    const told = createHandler({ searched, funding: {} })
    await expect(told.handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual(
      searched ? connected : { ...connected, needsBatchSearch: true }
    )
  }
  await handler.request(PROVISION, ORIGIN)
  expect(calls.at(-1)[0]).toBe('createTask')

  for (const method of ['noir_connect', 'noir_getConnection']) {
    await expect(
      handler.request({ method, params: { origin: ORIGIN } }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
})

test('a declined connect window leaves the site disconnected', async () => {
  const { handler, calls } = createHandler({ connected: false, approveConnection: false })
  await expect(handler.request({ method: 'noir_connect' }, ORIGIN)).rejects.toMatchObject({
    code: 4001
  })
  await expect(handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual({
    status: 'disconnected'
  })
  await expect(handler.request(PROVISION, ORIGIN)).rejects.toMatchObject(NOT_CONNECTED)
  expect(calls.map(call => call[0])).toEqual(['approveConnection'])
})

test('reads the connection without unlocking or opening any window', async () => {
  const unlock = async log => {
    log.push(['unlock'])
  }
  const locked = createHandler({ unlocked: false, ensureUnlocked: unlock })
  await expect(locked.handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual({
    status: 'locked'
  })
  expect(locked.calls).toEqual([])

  // A hardware account, say: the wallet says why, and connecting asks nothing.
  const unavailable = createHandler({ account: null, connected: false, ensureUnlocked: unlock })
  await expect(
    unavailable.handler.request({ method: 'noir_getConnection' }, ORIGIN)
  ).resolves.toEqual({ status: 'unavailable', reason: WORKBENCH_ACCOUNT_UNAVAILABLE })
  expect(unavailable.calls).toEqual([])
  await expect(
    unavailable.handler.request({ method: 'noir_connect' }, ORIGIN)
  ).rejects.toMatchObject({ code: 4100, message: WORKBENCH_ACCOUNT_UNAVAILABLE })
  expect(unavailable.calls).toEqual([['unlock']])
})

test('a connection belongs to one account; another account connects on its own', async () => {
  const { handler, calls, state } = createHandler()
  state.account = SECOND_ACCOUNT
  await expect(handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual({
    status: 'disconnected'
  })
  await expect(handler.request(PROVISION, ORIGIN)).rejects.toMatchObject(NOT_CONNECTED)
  await expect(handler.request({ method: 'noir_connect' }, ORIGIN)).resolves.toMatchObject({
    accountName: 'Account 4'
  })
  expect(calls).toEqual([
    ['approveConnection', ORIGIN, { walletName: 'Wallet 1', accountName: 'Account 4' }]
  ])
  state.account = ACCOUNT
  await expect(handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toMatchObject({
    status: 'connected',
    accountName: 'Account 3'
  })

  // Switching accounts while the connect window is open connects neither.
  const switching = createHandler({
    connected: false,
    approveConnection: current => {
      current.account = SECOND_ACCOUNT
      return true
    }
  })
  await expect(switching.handler.request({ method: 'noir_connect' }, ORIGIN)).rejects.toMatchObject(
    { code: 4100 }
  )
  await expect(
    switching.handler.request({ method: 'noir_getConnection' }, ORIGIN)
  ).resolves.toEqual({ status: 'disconnected' })
  switching.state.account = ACCOUNT
  await expect(
    switching.handler.request({ method: 'noir_getConnection' }, ORIGIN)
  ).resolves.toEqual({ status: 'disconnected' })
})

function storageArea(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    get: async key =>
      key === null
        ? Object.fromEntries(values)
        : Object.fromEntries(
            (Array.isArray(key) ? key : [key])
              .filter(item => values.has(item))
              .map(item => [item, structuredClone(values.get(item))])
          ),
    set: async entries => {
      for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value))
    },
    remove: async key => {
      for (const item of Array.isArray(key) ? key : [key]) values.delete(item)
    }
  }
}

// Stored connections go through chrome.storage and the wallet metadata lock.
async function withWalletStorage(initial, run) {
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  let tail = Promise.resolve()
  globalThis.chrome = { storage: { local: storageArea(initial) } }
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name, operation) => {
        const previous = tail
        let release
        tail = new Promise(resolve => {
          release = resolve
        })
        await previous
        try {
          return await operation()
        } finally {
          release()
        }
      }
    }
  })
  try {
    await run()
  } finally {
    globalThis.chrome = previousChrome
    if (previousLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', previousLocks)
  }
}

test('disconnecting the site, removing the account or changing network mode ends the connection', async () => {
  await withWalletStorage({}, async () => {
    const connections = new ChromeWorkbenchConnectionStore()
    const { handler, calls, state } = createHandler({ connections })
    const status = async () =>
      (await handler.request({ method: 'noir_getConnection' }, ORIGIN)).status
    const connect = () => handler.request({ method: 'noir_connect' }, ORIGIN)
    const revocations = [
      () => connections.deleteByOrigin(ORIGIN),
      () => connections.deleteByAccount(SCOPE.keyDomainId, SCOPE.accountId),
      () => connections.deleteByAccount(SCOPE.keyDomainId),
      () => connections.clear()
    ]
    for (const revoke of revocations) {
      await connect()
      expect(await status()).toBe('connected')
      await revoke()
      expect(await status()).toBe('disconnected')
      await expect(handler.request(PROVISION, ORIGIN)).rejects.toMatchObject(NOT_CONNECTED)
    }
    expect(calls.filter(call => call[0] === 'approveConnection')).toHaveLength(4)

    // Another site, account or network mode never matches the grant.
    await connect()
    await connections.deleteByOrigin('https://other.example')
    await connections.deleteByAccount(SCOPE.keyDomainId, SECOND_ACCOUNT.scope.accountId)
    expect(await status()).toBe('connected')
    state.account = SECOND_ACCOUNT
    expect(await status()).toBe('disconnected')
    state.account = { ...ACCOUNT, scope: { ...SCOPE, network: 'testnet' } }
    expect(await status()).toBe('disconnected')
    // The wallet lists the site so it can be disconnected there.
    expect(await connections.list('mainnet')).toEqual([
      {
        origin: ORIGIN,
        network: 'mainnet',
        keyDomainId: SCOPE.keyDomainId,
        accountId: SCOPE.accountId
      }
    ])
    expect(await connections.list('testnet')).toEqual([])
  })

  // An account being removed gets no new connection.
  await withWalletStorage(
    { wallet_deleted_account_keys: [`mainnet_${SCOPE.keyDomainId}_${SCOPE.accountId}`] },
    async () => {
      const { handler } = createHandler({ connections: new ChromeWorkbenchConnectionStore() })
      await expect(handler.request({ method: 'noir_connect' }, ORIGIN)).rejects.toMatchObject(
        REQUEST_FAILED
      )
      await expect(handler.request({ method: 'noir_getConnection' }, ORIGIN)).resolves.toEqual({
        status: 'disconnected'
      })
    }
  )
})

test('opens the unlock window before acting for the user, never for a progress read', async () => {
  const { handler, calls } = createHandler({
    ensureUnlocked: async log => {
      log.push(['unlock'])
    }
  })
  await handler.request(
    { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: ['solana'] } },
    ORIGIN
  )
  expect(calls[0]).toEqual(['unlock'])
  expect(calls[1][0]).toBe('createTask')
  calls.length = 0
  await expect(
    handler.request({ method: 'noir_getTaskFunding', params: { taskSequence: 4 } }, ORIGIN)
  ).rejects.toMatchObject({ code: 4200 })
  expect(calls).toEqual([])
  await expect(
    handler.request(
      { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: ['solana'] } },
      'https://evil.example'
    )
  ).rejects.toMatchObject({ code: 4200 })
  expect(calls).toEqual([])
})

test('noir_requestUnlock only opens the unlock window', async () => {
  const { handler, calls } = createHandler({
    ensureUnlocked: async log => {
      log.push(['unlock'])
    }
  })
  await expect(handler.request({ method: 'noir_requestUnlock' }, ORIGIN)).resolves.toEqual({
    unlocked: true
  })
  await expect(
    handler.request({ method: 'noir_requestUnlock', params: {} }, ORIGIN)
  ).resolves.toEqual({ unlocked: true })
  expect(calls).toEqual([['unlock'], ['unlock']])
  await expect(
    handler.request({ method: 'noir_requestUnlock', params: { extra: 1 } }, ORIGIN)
  ).rejects.toMatchObject({ code: -32602 })
})

test('closing the unlock window rejects the request before anything happens', async () => {
  const { handler, calls } = createHandler({
    ensureUnlocked: async () => {
      throw new Eip1193ProviderError(4001, 'User cancelled the unlock request.')
    }
  })
  await expect(
    handler.request(
      { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: ['solana'] } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  expect(calls).toEqual([])
})

test('provisions task legs for the active account', async () => {
  const { handler, calls } = createHandler()
  const result = await handler.request(
    { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: ['solana', 'evm'] } },
    ORIGIN
  )
  expect(calls).toEqual([
    ['createTask', { scope: SCOPE, scene: 'meme', legFamilies: ['solana', 'evm'] }]
  ])
  expect(result).toEqual({
    taskSequence: 4,
    scene: 'meme',
    legs: [
      { legIndex: 0, family: 'solana', address: SOLANA_LEG, state: 'active' },
      { legIndex: 1, family: 'evm', address: `0x${'ab'.repeat(20)}`, state: 'active' }
    ]
  })
  for (const params of [
    { scene: 'meme', legs: [] },
    { scene: 'casino', legs: ['solana'] },
    { scene: 'meme', legs: ['bitcoin'] },
    { scene: 'meme', legs: ['solana'], extra: true }
  ]) {
    await expect(
      handler.request({ method: 'noir_provisionPeaBatch', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
})

test('authorizes a task only after the user approves its exact policy', async () => {
  const { handler, calls } = createHandler()
  const result = await handler.request(
    {
      method: 'noir_authorizeWorkflowTask',
      params: { taskSequence: 4, durationMs: 3_600_000, solana: POLICY }
    },
    ORIGIN
  )
  const approval = calls.find(call => call[0] === 'approve')
  expect(approval).toEqual([
    'approve',
    ORIGIN,
    {
      chain: 'solana',
      taskSequence: 4,
      scene: 'meme',
      chainName: 'Solana Mainnet',
      legs: [{ legIndex: 0, address: SOLANA_LEG }],
      destinations: [SHIELD],
      lamportsCap: '500000000',
      tokenCaps: [],
      maxPriorityFeeLamports: '100000',
      durationMs: 3_600_000
    }
  ])
  const [, , authorization] = calls.find(call => call[0] === 'authorizeTask')
  expect(authorization).toMatchObject({
    origin: ORIGIN,
    authorizedAt: 50_000,
    expiresAt: 3_650_000,
    solana: { ...POLICY, chainId: CHAIN_ID },
    spent: { lamports: '0', tokens: [] }
  })
  expect(result).toEqual({ taskSequence: 4, expiresAt: 3_650_000 })

  const rejected = createHandler({ approve: false })
  await expect(
    rejected.handler.request(
      {
        method: 'noir_authorizeWorkflowTask',
        params: { taskSequence: 4, durationMs: 3_600_000, solana: POLICY }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  expect(rejected.calls.some(call => call[0] === 'authorizeTask')).toBe(false)

  for (const params of [
    { taskSequence: 4, durationMs: 3_600_000, solana: { ...POLICY, chainId: CHAIN_ID } },
    { taskSequence: 4, durationMs: 59_999, solana: POLICY },
    { taskSequence: 4, durationMs: 3_600_001, solana: POLICY },
    { taskSequence: 9, durationMs: 3_600_000, solana: POLICY }
  ]) {
    const { handler: invalid, calls: invalidCalls } = createHandler()
    await expect(
      invalid.request({ method: 'noir_authorizeWorkflowTask', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
    expect(invalidCalls.some(call => call[0] === 'approve')).toBe(false)
  }
})

test('signs task transactions in order and maps a rejected prompt', async () => {
  const { handler, calls } = createHandler()
  const result = await handler.request(
    {
      method: 'noir_signTaskTransactions',
      params: { taskSequence: 4, transactions: [{ legIndex: 0, transaction: 'AQ==' }] }
    },
    ORIGIN
  )
  expect(result).toEqual({
    signed: [
      {
        legIndex: 0,
        signedTransaction: 'signed:AQ==',
        transactionId: 'signature',
        approval: 'task-authorization'
      }
    ]
  })
  expect(calls).toEqual([
    [
      'sign',
      {
        origin: ORIGIN,
        scope: SCOPE,
        taskSequence: 4,
        legIndex: 0,
        chainId: CHAIN_ID,
        transaction: 'AQ=='
      }
    ]
  ])

  const rejected = createHandler({ signError: new TaskPeaTransactionRejectedError() })
  await expect(
    rejected.handler.request(
      {
        method: 'noir_signTaskTransactions',
        params: { taskSequence: 4, transactions: [{ legIndex: 0, transaction: 'AQ==' }] }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
})

test('retires only empty Solana legs', async () => {
  const { handler, calls } = createHandler()
  const result = await handler.request(
    { method: 'noir_sweepAndRetirePeaBatch', params: { taskSequence: 4, legIndexes: [0] } },
    ORIGIN
  )
  expect(calls).toContainEqual(['isEmpty', SOLANA_LEG, CHAIN_ID])
  expect(result).toEqual({
    taskSequence: 4,
    legs: [{ legIndex: 0, family: 'solana', address: SOLANA_LEG, state: 'retired' }],
    authorized: false
  })

  const holding = createHandler({ empty: false })
  await expect(
    holding.handler.request(
      { method: 'noir_sweepAndRetirePeaBatch', params: { taskSequence: 4, legIndexes: [0] } },
      ORIGIN
    )
  ).resolves.toMatchObject({ legs: [{ legIndex: 0, state: 'sweeping' }] })

  await expect(
    handler.request(
      { method: 'noir_sweepAndRetirePeaBatch', params: { taskSequence: 4, legIndexes: [1] } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})

const CHALLENGE = `c1.${'A'.repeat(22)}.1999999999.${'B'.repeat(43)}`

test('proves task lanes to the relay for the authorized site', async () => {
  const { handler, calls } = createHandler()
  await expect(
    handler.request(
      { method: 'noir_proveTaskLanes', params: { taskSequence: 4, challenge: CHALLENGE } },
      ORIGIN
    )
  ).resolves.toEqual({ taskSequence: 4, lanes: [SOLANA_LEG], signatures: ['proof-signature'] })
  expect(calls).toEqual([
    [
      'prove',
      { origin: ORIGIN, scope: SCOPE, taskSequence: 4, chainId: CHAIN_ID, challenge: CHALLENGE }
    ]
  ])

  for (const params of [
    { taskSequence: 4 },
    { taskSequence: 4, challenge: CHALLENGE, extra: true },
    { taskSequence: 4, challenge: 'x'.repeat(201) }
  ]) {
    await expect(
      createHandler().handler.request({ method: 'noir_proveTaskLanes', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  await expect(
    createHandler({ proofError: new TaskPeaNotAuthorizedError() }).handler.request(
      { method: 'noir_proveTaskLanes', params: { taskSequence: 4, challenge: CHALLENGE } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4100 })
  await expect(
    createHandler({ proofError: new Error('Relay challenge is malformed') }).handler.request(
      { method: 'noir_proveTaskLanes', params: { taskSequence: 4, challenge: 'c1.bad' } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})

const SOL_ASSET = { symbol: 'SOL', decimals: 9 }
const ZEC_ASSET = { symbol: 'ZEC', decimals: 8 }

function fundingLoop(stage, overrides = {}) {
  return {
    loopId: 'task-loop:1',
    taskSequence: 4,
    stage,
    reviewFingerprint: 'f'.repeat(64),
    reviewExpiresAt: 1_000_000,
    principal: SOL_ASSET,
    legs: [
      {
        legIndex: 0,
        address: SOLANA_LEG,
        deliveries: [
          {
            kind: 'principal',
            amountRaw: '31000000',
            releaseAt: stage === 'review' ? 0 : 1_000,
            state: stage === 'review' ? 'planned' : 'arrived',
            attempts:
              stage === 'review'
                ? []
                : [
                    {
                      outcome: 'arrived',
                      receivedRaw: '30900000',
                      transactionHash: 'arrival',
                      submittedAt: 1_200,
                      arrivedAt: 1_900
                    }
                  ]
          }
        ],
        transactions: [],
        worked: false,
        unwind: { state: 'idle', deposits: [] }
      }
    ],
    ...overrides
  }
}

function fakeFunding(calls, loop) {
  return {
    async createReview(input) {
      calls.push(['createReview', input])
      const review = fundingLoop('review')
      return {
        loop: {
          ...review,
          ...(input.evmPay ? { evmPay: input.evmPay } : {}),
          ...(input.source ? { shieldAsset: ZEC_ASSET } : {})
        }
      }
    },
    async approve(loopId, fingerprint) {
      calls.push(['approveLoop', loopId, fingerprint])
      return { loop: fundingLoop('funding'), friction: null }
    },
    async discard(loopId) {
      calls.push(['discard', loopId])
    },
    async trade(input) {
      calls.push(['trade', input])
      return {
        signature: 'trade-signature',
        outAmount: '5000',
        minAmountOut: '4900',
        router: 'Jupiter'
      }
    },
    async endTask(loopId) {
      calls.push(['endTask', loopId])
      return { loop: fundingLoop('unwinding'), friction: null }
    },
    async findTaskLoop() {
      return loop
    },
    async viewTaskLoop() {
      return loop ? { loop, friction: null } : null
    }
  }
}

test('funds a workbench task from Shield only after the wallet approval', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({ funding: fakeFunding(calls, null) })
  const result = await handler.request(
    { method: 'noir_fundTaskFromShield', params: { taskSequence: 4, totalLamports: '62000000' } },
    ORIGIN
  )
  expect(calls[0]).toEqual([
    'createReview',
    {
      taskSequence: 4,
      legCount: 2,
      principal: 'sol',
      totalRaw: '62000000',
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100
    }
  ])
  const approval = handlerCalls.find(call => call[0] === 'approveFunding')
  expect(approval[2]).toMatchObject({ phase: 'fund', taskSequence: 4, totalRaw: '31000000' })
  expect(calls[1]).toEqual(['approveLoop', 'task-loop:1', 'f'.repeat(64)])
  expect(result).toMatchObject({
    taskSequence: 4,
    stage: 'funding',
    legs: [
      {
        legIndex: 0,
        receivedRaw: '30900000',
        fundingTransaction: 'arrival',
        // Timing lets the page show what is scheduled and draw the run afterwards.
        releaseAt: 1_000,
        submittedAt: 1_200,
        arrivedAt: 1_900
      }
    ]
  })
  // The page never sees the signed bytes or Shield plan details.
  expect(JSON.stringify(result)).not.toContain('signedTransaction')

  const rejectedCalls = []
  const rejected = createHandler({
    funding: fakeFunding(rejectedCalls, null),
    approveFunding: false
  })
  await expect(
    rejected.handler.request(
      { method: 'noir_fundTaskFromShield', params: { taskSequence: 4, totalLamports: '62000000' } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  expect(rejectedCalls.map(call => call[0])).toEqual(['createReview', 'discard'])

  // The window says how late a step may run, and until when the user can approve: two minutes after
  // it opens, when it closes by itself, unless the review expires first.
  const window = async reviewExpiresAt => {
    const { handler, calls } = createHandler({
      funding: {
        ...fakeFunding([], null),
        createReview: async () => ({ loop: fundingLoop('review', { reviewExpiresAt }) })
      },
      pauseAfterMs: 600_000
    })
    await handler.request(
      { method: 'noir_fundTaskFromShield', params: { taskSequence: 4, totalLamports: '62000000' } },
      ORIGIN
    )
    return calls.find(call => call[0] === 'approveFunding')[2]
  }
  expect(await window(1_000_000)).toMatchObject({ pauseAfterMs: 600_000, approveBy: 170_000 })
  expect(await window(90_000)).toMatchObject({ approveBy: 90_000 })

  const tooSmall = createHandler({ funding: fakeFunding([], null) })
  await expect(
    tooSmall.handler.request(
      { method: 'noir_fundTaskFromShield', params: { taskSequence: 4, totalLamports: '9000000' } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
  const unavailable = createHandler()
  await expect(
    unavailable.handler.request(
      { method: 'noir_getTaskFunding', params: { taskSequence: 4 } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4200 })
})

test('trades reserve the authorization first and Shield-funded tasks refuse page signing', async () => {
  const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    funding: fakeFunding(calls, fundingLoop('funding'))
  })
  const params = {
    taskSequence: 4,
    legIndex: 0,
    side: 'buy',
    mint: MINT,
    amountRaw: '10000000',
    slippageBps: 300
  }
  const result = await handler.request({ method: 'noir_swapOnTask', params }, ORIGIN)
  expect(result).toMatchObject({ signature: 'trade-signature', minAmountOut: '4900' })
  expect(handlerCalls.find(call => call[0] === 'reserveTrade')).toEqual([
    'reserveTrade',
    4,
    { origin: ORIGIN, now: 50_000, legIndex: 0, mint: MINT, nativeIn: '10000000' }
  ])
  expect(calls.at(-1)).toEqual([
    'trade',
    {
      taskSequence: 4,
      legIndex: 0,
      inputMint: null,
      outputMint: MINT,
      amountIn: '10000000',
      slippageBps: 300
    }
  ])
  await handler.request({ method: 'noir_swapOnTask', params: { ...params, side: 'sell' } }, ORIGIN)
  expect(handlerCalls.filter(call => call[0] === 'reserveTrade').at(-1)[2].nativeIn).toBe('0')
  expect(calls.at(-1)[1]).toMatchObject({ inputMint: MINT, outputMint: null })

  for (const invalid of [
    { ...params, slippageBps: 501 },
    { ...params, mint: 'not-a-mint' }
  ]) {
    await expect(
      handler.request({ method: 'noir_swapOnTask', params: invalid }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  const deniedCalls = []
  const denied = createHandler({
    funding: fakeFunding(deniedCalls, fundingLoop('funding')),
    tradeError: new TaskPeaTradeDeniedError('mint-not-allowed')
  })
  await expect(
    denied.handler.request({ method: 'noir_swapOnTask', params }, ORIGIN)
  ).rejects.toMatchObject({ code: 4100 })
  expect(deniedCalls.some(call => call[0] === 'trade')).toBe(false)

  await expect(
    handler.request(
      {
        method: 'noir_signTaskTransactions',
        params: { taskSequence: 4, transactions: [{ legIndex: 0, transaction: 'AQ==' }] }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4100 })
  expect(handlerCalls.some(call => call[0] === 'sign')).toBe(false)
})

test('returns a funded task to Shield after approval', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    funding: fakeFunding(calls, fundingLoop('funding'))
  })
  const result = await handler.request(
    { method: 'noir_returnTaskToShield', params: { taskSequence: 4 } },
    ORIGIN
  )
  expect(handlerCalls.find(call => call[0] === 'approveFunding')[2]).toMatchObject({
    phase: 'return',
    legs: [{ legIndex: 0, address: SOLANA_LEG }]
  })
  expect(calls).toEqual([['endTask', 'task-loop:1']])
  expect(result.stage).toBe('unwinding')

  // A transaction in flight no longer holds the user back: ending waits for it in the wallet.
  const busy = fundingLoop('funding')
  busy.legs[0].pending = { kind: 'trade', signature: 'in-flight', sentAt: 1_500 }
  const busyCalls = []
  const ended = await createHandler({ funding: fakeFunding(busyCalls, busy) }).handler.request(
    { method: 'noir_returnTaskToShield', params: { taskSequence: 4 } },
    ORIGIN
  )
  expect([busyCalls, ended.stage]).toEqual([[['endTask', 'task-loop:1']], 'unwinding'])
  // Ending a task that is already ending asks nothing again.
  const againCalls = []
  const again = createHandler({
    funding: fakeFunding(againCalls, fundingLoop('funding', { endRequestedAt: 1_800 }))
  })
  const repeated = await again.handler.request(
    { method: 'noir_returnTaskToShield', params: { taskSequence: 4 } },
    ORIGIN
  )
  expect(repeated.status).toBe('ending')
  expect(againCalls).toEqual([])
  expect(again.calls.some(call => call[0] === 'approveFunding')).toBe(false)

  const status = await handler.request(
    { method: 'noir_getTaskFunding', params: { taskSequence: 4 } },
    ORIGIN
  )
  expect(status.legs[0].holdings).toEqual({
    lamports: '24000000',
    tokens: [{ mint: 'MINT', amountRaw: '777', decimals: 5 }]
  })
  expect(status.legs[0].toShieldRaw).toBe('0')

  // Swept and depositing: the page sees what is on its way and when the return started.
  const depositing = fundingLoop('unwinding', { unwindStartedAt: 1_700 })
  depositing.legs[0].unwind = {
    state: 'depositing',
    deposits: [{ amountRaw: '23990000', outcome: 'pending' }]
  }
  const inTransit = await createHandler({
    funding: fakeFunding([], depositing)
  }).handler.request({ method: 'noir_getTaskFunding', params: { taskSequence: 4 } }, ORIGIN)
  expect(inTransit.returnStartedAt).toBe(1_700)
  expect(inTransit.legs[0].toShieldRaw).toBe('23990000')

  const unfunded = createHandler({ funding: fakeFunding([], null) })
  await expect(
    unfunded.handler.request(
      { method: 'noir_returnTaskToShield', params: { taskSequence: 4 } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
  expect(
    await unfunded.handler.request(
      { method: 'noir_getTaskFunding', params: { taskSequence: 4 } },
      ORIGIN
    )
  ).toBeNull()
})

test('returns chosen task addresses to Shield while the others keep trading', async () => {
  const first = fundingLoop('funding').legs[0]
  const loop = fundingLoop('funding', {
    legs: [
      { ...first, pending: { kind: 'trade', signature: 'in-flight', sentAt: 1_500 } },
      { ...first, legIndex: 1, address: SHIELD }
    ]
  })
  const calls = []
  const funding = {
    ...fakeFunding(calls, loop),
    async returnLegs(loopId, legIndexes) {
      calls.push(['returnLegs', loopId, legIndexes])
      return { loop, friction: null }
    }
  }
  const { handler, calls: handlerCalls } = createHandler({ funding })
  const request = legIndexes =>
    handler.request(
      { method: 'noir_returnTaskToShield', params: { taskSequence: 4, legIndexes } },
      ORIGIN
    )
  const windows = () => handlerCalls.filter(call => call[0] === 'approveFunding')

  // Only address 2 is in the window, and address 1's trade in flight holds nothing back.
  await request([1])
  expect(windows().map(call => call[2].legs)).toEqual([[{ legIndex: 1, address: SHIELD }]])
  expect(calls).toEqual([['returnLegs', 'task-loop:1', [1]]])
  // Address 1 returns once its trade lands.
  await expect(request([0])).rejects.toMatchObject({ code: 4100 })
  for (const invalid of [[], [1, 1], [2], [64], ['1']]) {
    await expect(request(invalid)).rejects.toMatchObject({ code: -32602 })
  }
  // A return that stopped is tried again without asking again.
  loop.legs[1].unwind = { state: 'blocked', deposits: [], blockedReason: 'unswappable-token' }
  await request([1])
  expect(windows()).toHaveLength(1)
  expect(calls.at(-1)).toEqual(['returnLegs', 'task-loop:1', [1]])
  // Money Shield refunded again and again stays on the address; the wallet says so.
  loop.legs[1].unwind = { state: 'blocked', deposits: [], blockedReason: 'refunded-repeatedly' }
  await expect(request([1])).rejects.toMatchObject({ code: 4100 })
  expect(calls).toHaveLength(2)
})

const BSC_TASK = Object.freeze({ ...TASK, legs: [leg(0, 'evm'), leg(1, 'evm')] })
const BSC_TOKEN = '0x147019C9F6F122C5B8C864B78669F05AE50EFFFF'

test('a BSC task is authorized for named tokens and a BNB budget, on the chain the wallet picks', async () => {
  const { handler, calls } = createHandler({ task: BSC_TASK })
  const params = {
    taskSequence: 4,
    durationMs: 3_600_000,
    bsc: { tokens: [BSC_TOKEN], weiCap: '50000000000000000' }
  }
  await handler.request({ method: 'noir_authorizeWorkflowTask', params }, ORIGIN)
  const [, , approval] = calls.find(call => call[0] === 'approve')
  expect(approval).toMatchObject({
    chain: 'bsc',
    chainName: 'BNB Smart Chain',
    lamportsCap: '50000000000000000',
    tokenCaps: [{ mint: BSC_TOKEN.toLowerCase(), amountRaw: '0' }],
    destinations: [],
    legs: [
      { legIndex: 0, address: BSC_TASK.legs[0].address },
      { legIndex: 1, address: BSC_TASK.legs[1].address }
    ]
  })
  const [, , authorization] = calls.find(call => call[0] === 'authorizeTask')
  expect(authorization.solana).toBeUndefined()
  expect(authorization.evm).toEqual({
    chainId: 'eip155:56',
    weiCap: '50000000000000000',
    tokens: [BSC_TOKEN.toLowerCase()]
  })

  for (const invalid of [
    { ...params, bsc: { ...params.bsc, chainId: 'eip155:1' } },
    { ...params, bsc: { ...params.bsc, tokens: [] } },
    { ...params, solana: POLICY },
    { taskSequence: 4, durationMs: 3_600_000 }
  ]) {
    await expect(
      handler.request({ method: 'noir_authorizeWorkflowTask', params: invalid }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  // A grant for BSC needs BSC legs.
  const solanaOnly = createHandler({
    task: { ...TASK, legs: [leg(0, 'solana')] }
  })
  await expect(
    solanaOnly.handler.request({ method: 'noir_authorizeWorkflowTask', params }, ORIGIN)
  ).rejects.toMatchObject({ code: -32602 })
})

test('a BSC task is funded in BNB and trades token contracts with 18-decimal amounts', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    task: BSC_TASK,
    funding: fakeFunding(calls, fundingLoop('funding'))
  })
  await handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: { taskSequence: 4, totalRaw: '10000000000000000' }
    },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'createReview')[1]).toMatchObject({
    principal: 'bnb',
    totalRaw: '10000000000000000',
    legCount: 2
  })
  expect(handlerCalls.find(call => call[0] === 'approveFunding')[2].chainName).toBe(
    'BNB Smart Chain'
  )
  for (const params of [
    { taskSequence: 4, totalLamports: '10000000000000000' },
    { taskSequence: 4, totalRaw: '3000000000000000' },
    { taskSequence: 4, totalRaw: '10000000000000000', totalLamports: '1' }
  ]) {
    await expect(
      handler.request({ method: 'noir_fundTaskFromShield', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }

  const params = {
    taskSequence: 4,
    legIndex: 1,
    side: 'sell',
    mint: BSC_TOKEN,
    amountRaw: '43654434953554000000000',
    slippageBps: 300
  }
  await handler.request({ method: 'noir_swapOnTask', params }, ORIGIN)
  expect(handlerCalls.find(call => call[0] === 'reserveTrade')[2]).toMatchObject({
    legIndex: 1,
    mint: BSC_TOKEN.toLowerCase(),
    nativeIn: '0'
  })
  expect(calls.at(-1)[1]).toMatchObject({
    inputMint: BSC_TOKEN.toLowerCase(),
    outputMint: null,
    amountIn: '43654434953554000000000'
  })
  await expect(
    handler.request({ method: 'noir_swapOnTask', params: { ...params, mint: SOLANA_LEG } }, ORIGIN)
  ).rejects.toMatchObject({ code: -32602 })
})

test('a BSC task is funded from Shield ZEC on request, and the page sees its BNB and its ZEC', async () => {
  const calls = []
  const checks = []
  const funding = {
    ...fakeFunding(calls, null),
    async checkShieldFunding(scope, principal, totalRaw, source) {
      checks.push([principal, totalRaw, source])
      return { enough: true }
    }
  }
  const { handler, calls: handlerCalls } = createHandler({ task: BSC_TASK, funding })
  await handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: { taskSequence: 4, totalRaw: '1000000', source: 'zec' }
    },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'createReview')[1]).toMatchObject({
    principal: 'bnb',
    totalRaw: '1000000',
    source: 'zec'
  })
  // The window shows the ZEC that leaves Shield.
  expect(handlerCalls.find(call => call[0] === 'approveFunding')[2]).toMatchObject({
    symbol: 'ZEC',
    decimals: 8,
    source: 'zec',
    totalRaw: '31000000'
  })
  for (const params of [
    // Under 0.002 ZEC an address.
    { taskSequence: 4, totalRaw: '300000', source: 'zec' },
    { taskSequence: 4, totalRaw: '1000000', source: 'btc' }
  ]) {
    await expect(
      handler.request({ method: 'noir_fundTaskFromShield', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  await expect(
    createHandler({ task: TASK, funding }).handler.request(
      {
        method: 'noir_fundTaskFromShield',
        params: { taskSequence: 4, totalLamports: '100000000', source: 'zec' }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602, message: expect.stringContaining('Shield ZEC') })

  await expect(
    handler.request(
      {
        method: 'noir_checkShieldFunding',
        params: { taskSequence: 4, totalRaw: '1000000', source: 'zec' }
      },
      ORIGIN
    )
  ).resolves.toEqual({ status: 'enough' })
  expect(checks).toEqual([['bnb', '1000000', 'zec']])

  // Planned amounts stay in BNB, what the quote expects to land; the ZEC rides beside them.
  const loop = fundingLoop('funding', { shieldAsset: ZEC_ASSET })
  loop.legs[0].deliveries[0] = {
    ...loop.legs[0].deliveries[0],
    amountRaw: '700000',
    expectedOutputRaw: '10010000000000000'
  }
  loop.legs[0].unwind = {
    state: 'retired',
    deposits: [
      {
        depositId: 'd',
        amountRaw: '9000000000000000',
        outcome: 'settled',
        settledOutputRaw: '620000'
      }
    ]
  }
  loop.legs[0].lastWithdrawal = {
    signature: '0xsweep',
    amountRaw: '4000000000000000',
    settledOutputRaw: '280000',
    settledAt: 1_700_000_000_000
  }
  const seen = await createHandler({
    task: BSC_TASK,
    funding: fakeFunding([], loop)
  }).handler.request({ method: 'noir_getTaskFunding', params: { taskSequence: 4 } }, ORIGIN)
  expect(seen.source).toEqual({ symbol: 'ZEC', decimals: 8 })
  expect(seen.legs[0]).toMatchObject({
    plannedRaw: '10010000000000000',
    sourceRaw: '700000',
    returnedRaw: '9000000000000000',
    sourceReturnedRaw: '620000',
    lastWithdrawal: {
      signature: '0xsweep',
      returnedRaw: '4000000000000000',
      sourceReturnedRaw: '280000',
      settledAt: 1_700_000_000_000
    }
  })
})

test('a BSC task funded to trade in ZEC is authorized with a bnbZEC budget, and only so', async () => {
  const calls = []
  const zecLoop = { ...fundingLoop('funding'), evmPay: 'zec' }
  const { handler, calls: handlerCalls } = createHandler({
    task: BSC_TASK,
    funding: fakeFunding(calls, zecLoop)
  })
  await handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: { taskSequence: 4, totalRaw: '10000000000000000', pay: 'zec' }
    },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'createReview')[1]).toMatchObject({
    principal: 'bnb',
    evmPay: 'zec'
  })
  expect(handlerCalls.find(call => call[0] === 'approveFunding')[2].pay).toBe('zec')
  for (const pay of ['bnb', 'ZEC']) {
    await expect(
      handler.request(
        {
          method: 'noir_fundTaskFromShield',
          params: { taskSequence: 4, totalRaw: '10000000000000000', pay }
        },
        ORIGIN
      )
    ).rejects.toMatchObject({ code: -32602 })
  }

  // The grant must count what the task's buys spend.
  const params = {
    taskSequence: 4,
    durationMs: 3_600_000,
    bsc: { tokens: [BSC_TOKEN], weiCap: '50000000000000000' }
  }
  await expect(
    handler.request({ method: 'noir_authorizeWorkflowTask', params }, ORIGIN)
  ).rejects.toMatchObject({ code: -32602, message: expect.stringContaining('trades in ZEC') })
  await handler.request(
    {
      method: 'noir_authorizeWorkflowTask',
      params: { ...params, bsc: { ...params.bsc, pay: 'zec' } }
    },
    ORIGIN
  )
  expect(handlerCalls.find(call => call[0] === 'approve')[2]).toMatchObject({
    chain: 'bsc',
    pay: 'zec',
    lamportsCap: '50000000000000000'
  })
  expect(handlerCalls.find(call => call[0] === 'authorizeTask')[2].evm).toEqual({
    chainId: 'eip155:56',
    weiCap: '50000000000000000',
    tokens: [BSC_TOKEN.toLowerCase()],
    pay: 'zec'
  })

  // Only a BSC task trades in ZEC.
  const solana = createHandler({ funding: fakeFunding([], fundingLoop('funding')) })
  await expect(
    solana.handler.request(
      {
        method: 'noir_fundTaskFromShield',
        params: { taskSequence: 4, totalLamports: '10000000', pay: 'zec' }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})

test('funding a BSC task can allow trading on it in the same window, up to all of the funding', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    task: BSC_TASK,
    funding: fakeFunding(calls, fundingLoop('funding'))
  })
  const authorize = { durationMs: 3_600_000, tokens: [BSC_TOKEN] }
  const funded = await handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: { taskSequence: 4, totalRaw: '10000000000000000', authorize }
    },
    ORIGIN
  )
  // One window shows both, and no trading window opens after it.
  expect(handlerCalls.filter(call => call[0] === 'approve')).toEqual([])
  expect(handlerCalls.find(call => call[0] === 'approveFunding')[2].authorization).toEqual({
    tokens: [BSC_TOKEN.toLowerCase()],
    weiCap: '31000000',
    durationMs: 3_600_000
  })
  const [, , grant] = handlerCalls.find(call => call[0] === 'authorizeTask')
  expect(grant.evm).toEqual({
    chainId: 'eip155:56',
    weiCap: '31000000',
    tokens: [BSC_TOKEN.toLowerCase()]
  })
  expect(funded.authorization).toEqual({ expiresAt: grant.expiresAt })

  // A page may name a smaller cap; a task Shield funds from ZEC to trade in bnbZEC may spend the
  // ZEC it sends, in bnbZEC's 18 decimals.
  const zec = createHandler({ task: BSC_TASK, funding: fakeFunding([], fundingLoop('funding')) })
  await zec.handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: { taskSequence: 4, totalRaw: '1000000', source: 'zec', pay: 'zec', authorize }
    },
    ORIGIN
  )
  expect(zec.calls.find(call => call[0] === 'authorizeTask')[2].evm).toEqual({
    chainId: 'eip155:56',
    weiCap: '310000000000000000',
    tokens: [BSC_TOKEN.toLowerCase()],
    pay: 'zec'
  })
  const capped = createHandler({ task: BSC_TASK, funding: fakeFunding([], fundingLoop('funding')) })
  await capped.handler.request(
    {
      method: 'noir_fundTaskFromShield',
      params: {
        taskSequence: 4,
        totalRaw: '10000000000000000',
        authorize: { ...authorize, weiCap: '5000' }
      }
    },
    ORIGIN
  )
  expect(capped.calls.find(call => call[0] === 'authorizeTask')[2].evm.weiCap).toBe('5000')

  // Declining funds nothing and grants nothing.
  const declined = createHandler({
    task: BSC_TASK,
    funding: fakeFunding([], fundingLoop('funding')),
    approveFunding: false
  })
  await expect(
    declined.handler.request(
      {
        method: 'noir_fundTaskFromShield',
        params: { taskSequence: 4, totalRaw: '10000000000000000', authorize }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  expect(declined.calls.some(call => call[0] === 'authorizeTask')).toBe(false)

  for (const params of [
    { taskSequence: 4, totalRaw: '10000000000000000', authorize: { ...authorize, tokens: [] } },
    { taskSequence: 4, totalRaw: '10000000000000000', authorize: { ...authorize, durationMs: 1 } },
    {
      taskSequence: 4,
      totalRaw: '10000000000000000',
      authorize: { ...authorize, durationMs: 3_600_001 }
    },
    { taskSequence: 4, totalRaw: '10000000000000000', authorize: { ...authorize, chainId: 'x' } },
    // A task funded from Shield BNB to trade in bnbZEC names its bnbZEC cap.
    { taskSequence: 4, totalRaw: '10000000000000000', pay: 'zec', authorize }
  ]) {
    await expect(
      handler.request({ method: 'noir_fundTaskFromShield', params }, ORIGIN)
    ).rejects.toMatchObject({ code: -32602 })
  }
  // Only a BSC task.
  await expect(
    createHandler({ funding: fakeFunding([], fundingLoop('funding')) }).handler.request(
      {
        method: 'noir_fundTaskFromShield',
        params: { taskSequence: 4, totalLamports: '10000000', authorize }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})

const EXPORT_KEYS = Object.freeze({ method: 'noir_exportTaskKeys', params: { taskSequence: 4 } })

test('exports a BSC task’s keys in the wallet’s window, and the page learns only that it did', async () => {
  const answers = []
  const { handler, calls } = createHandler({
    task: BSC_TASK,
    keyExportWindow: async submit => {
      for (const confirm of [
        { password: '', filePassword: null },
        { password: 'wallet password', filePassword: '7 chars' },
        { password: 'wallet password', filePassword: '' },
        { password: 'wallet password' },
        { password: 'wallet password', filePassword: '8 letter' }
      ]) {
        answers.push(
          await submit(confirm).then(
            data => data,
            error => error.message
          )
        )
      }
      return true
    }
  })

  await expect(handler.request(EXPORT_KEYS, ORIGIN)).resolves.toEqual({ exported: true })
  const accounts = BSC_TASK.legs.map(({ appId, address }) => ({ appId, address }))
  expect(calls.filter(([kind]) => kind !== 'listTasks')).toEqual([
    [
      'approveKeyExport',
      ORIGIN,
      {
        taskSequence: 4,
        scene: 'meme',
        legs: BSC_TASK.legs.map(({ legIndex, address }) => ({ legIndex, address }))
      }
    ],
    // Only the last answer had both passwords; saying nothing about the file's is no choice.
    [
      'exportTaskKeys',
      {
        scope: SCOPE,
        taskSequence: 4,
        accounts,
        password: 'wallet password',
        filePassword: '8 letter'
      }
    ]
  ])
  expect(answers.at(-1)).toEqual({ file: 'the key file' })
  expect(answers.slice(0, 3)).toEqual([
    'Enter the wallet password.',
    'Use at least 8 characters.',
    'Use at least 8 characters.'
  ])
  // Closing the window exports nothing, and is no error.
  const closed = createHandler({ task: BSC_TASK })
  await expect(closed.handler.request(EXPORT_KEYS, ORIGIN)).resolves.toEqual({ exported: false })
})

test('exports the keys of a BSC task in any state, without encrypting them if the user says so', async () => {
  for (const state of ['active', 'holding', 'sweeping', 'retired']) {
    const { handler, calls } = createHandler({
      task: { ...BSC_TASK, legs: BSC_TASK.legs.map(item => ({ ...item, state })) },
      // A task Shield never funded, as in a build without Shield funding.
      funding: null,
      keyExportWindow: async submit => {
        await submit({ password: 'wallet password', filePassword: null })
        return true
      }
    })
    await expect(handler.request(EXPORT_KEYS, ORIGIN)).resolves.toEqual({ exported: true })
    expect(calls.at(-1)).toMatchObject(['exportTaskKeys', { filePassword: null }])
  }
})

test('opens no key export window for another task, or for a site that is not connected', async () => {
  for (const [options, params, refusal] of [
    [{ task: TASK }, EXPORT_KEYS.params, { code: 4100 }],
    [{ task: BSC_TASK }, { taskSequence: 5 }, { code: -32602 }],
    [{ task: BSC_TASK }, { taskSequence: 4, filePassword: null }, { code: -32602 }],
    [{ task: BSC_TASK, connected: false }, EXPORT_KEYS.params, NOT_CONNECTED]
  ]) {
    const { handler, calls } = createHandler(options)
    await expect(
      handler.request({ method: 'noir_exportTaskKeys', params }, ORIGIN)
    ).rejects.toMatchObject(refusal)
    expect(calls.some(([kind]) => kind === 'approveKeyExport')).toBe(false)
  }
})

// What the page receives for a failed request: the error shape the background sends back.
async function pageSees(request) {
  try {
    await request
  } catch (error) {
    return toCaip25ErrorShape(error)
  }
  throw new Error('The request should have failed')
}

// The error the wallet's BSC reader throws when a node answers with a JSON-RPC error.
async function nodeError(code, message) {
  const reader = createEvmJsonRpcReader({
    rpcUrls: ['https://bsc-node.test'],
    fetchImpl: async (url, init) => ({
      ok: true,
      json: async () => ({ jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code, message } })
    })
  })
  return reader.getGasPrice().then(
    () => {
      throw new Error('The node should have refused')
    },
    error => error
  )
}

test('the page gets the wallet’s own words, never a node’s or a contract’s', async () => {
  const failingTrade = error =>
    createHandler({
      task: BSC_TASK,
      funding: {
        ...fakeFunding([], fundingLoop('funding')),
        async trade() {
          throw error
        }
      }
    }).handler.request(
      {
        method: 'noir_swapOnTask',
        params: {
          taskSequence: 4,
          legIndex: 1,
          side: 'buy',
          mint: BSC_TOKEN,
          amountRaw: '1000000000000000',
          slippageBps: 300
        }
      },
      ORIGIN
    )
  // A trade the wallet refuses tells the page why.
  const reason =
    'Selling right after this buy would bring back only 63.3% of the BNB, so the wallet does not buy it'
  expect(await pageSees(failingTrade(new EvmTradeRefusedError(reason)))).toEqual({
    code: 4100,
    message: reason
  })
  // A node's error carries the node's JSON-RPC code and text. Neither reaches the page, even when
  // the code is one the wallet's own refusals use.
  for (const failure of [
    await nodeError(3, 'execution reverted: TransferHelper: TRANSFER_FROM_FAILED'),
    await nodeError(-32602, 'invalid argument 0: hex string has length 3, want 40'),
    new Error('eth_estimateGas failed: upstream timeout')
  ]) {
    expect(await pageSees(failingTrade(failure))).toEqual(REQUEST_FAILED)
  }
  // The wallet's refusals keep their code and words.
  expect(
    await pageSees(
      createHandler({
        ensureUnlocked: async () => {
          throw new Eip1193ProviderError(4001, 'User cancelled the unlock request.')
        }
      }).handler.request(PROVISION, ORIGIN)
    )
  ).toEqual({ code: 4001, message: 'User cancelled the unlock request.' })
  expect(
    await pageSees(createHandler({ connected: false }).handler.request(PROVISION, ORIGIN))
  ).toEqual(NOT_CONNECTED)
  expect(
    await pageSees(
      createHandler().handler.request(
        { method: 'noir_provisionPeaBatch', params: { scene: 'meme', legs: [] } },
        ORIGIN
      )
    )
  ).toEqual({ code: -32602, message: 'Invalid noir_provisionPeaBatch params.' })
  expect(
    await pageSees(
      createHandler({ funding: null, task: BSC_TASK }).handler.request(
        { method: 'noir_getTaskFunding', params: { taskSequence: 4 } },
        ORIGIN
      )
    )
  ).toEqual({ code: 4200, message: 'Shield funding is unavailable in this wallet build.' })
})

const ONE_BSC_TASK = Object.freeze({ ...TASK, legs: [leg(0, 'evm')] })
const BNB_ASSET = { symbol: 'BNB', decimals: 18 }
const ZCASH_QUOTE = Object.freeze({
  quoteId: 'zq1',
  amountRaw: '3000000',
  expectedOutputRaw: '42900000021000000',
  minimumOutputRaw: '42471000020790000',
  expiresAt: 600_000,
  feeRaw: '15000'
})

function zcashFunding(calls, existing = null) {
  const loop = stage =>
    fundingLoop(stage, { principal: BNB_ASSET, shieldAsset: ZEC_ASSET, zcashQuoteId: 'zq1' })
  return {
    ...fakeFunding(calls, existing),
    async approve(loopId, fingerprint) {
      calls.push(['approveLoop', loopId, fingerprint])
      return { loop: loop('funding'), friction: null }
    },
    async createZcashReview(input) {
      calls.push(['createZcashReview', input])
      const review = loop('review')
      return {
        view: { loop: { ...review, ...(input.evmPay ? { evmPay: input.evmPay } : {}) } },
        quote: ZCASH_QUOTE
      }
    },
    async quoteTopUp(input) {
      calls.push(['quoteTopUp', input])
      return { view: { loop: existing }, quote: { ...ZCASH_QUOTE, quoteId: 'zq2' } }
    },
    async topUp(loopId, legIndex, quoteId) {
      calls.push(['topUp', loopId, legIndex, quoteId])
      return { loop: existing, friction: null }
    },
    async withdraw(loopId, legIndexes) {
      calls.push(['withdraw', loopId, legIndexes])
      return { loop: existing, friction: null }
    },
    async pickTradeLeg(taskSequence, side, token) {
      calls.push(['pickTradeLeg', taskSequence, side, token])
      return 0
    }
  }
}

test('a one-address BSC task is funded from the Zcash account in one window, with trading', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    task: ONE_BSC_TASK,
    funding: zcashFunding(calls)
  })
  const authorize = { durationMs: 3_600_000, tokens: [BSC_TOKEN] }
  const funded = await handler.request(
    {
      method: 'noir_fundTaskFromZcash',
      params: { taskSequence: 4, amountRaw: '3000000', pay: 'zec', authorize }
    },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'createZcashReview')[1]).toEqual({
    taskSequence: 4,
    amountRaw: '3000000',
    evmPay: 'zec'
  })
  // The window shows the ZEC that leaves the account, its fee and the BNB it arrives as.
  const window = handlerCalls.find(call => call[0] === 'approveFunding')[2]
  expect(window).toMatchObject({
    phase: 'fund',
    symbol: 'ZEC',
    decimals: 8,
    totalRaw: '3000000',
    pay: 'zec',
    zcash: {
      feeRaw: '15000',
      expectedOutputRaw: ZCASH_QUOTE.expectedOutputRaw,
      minimumOutputRaw: ZCASH_QUOTE.minimumOutputRaw,
      outputSymbol: 'BNB',
      outputDecimals: 18
    },
    legs: [{ legIndex: 0, address: SOLANA_LEG, amountRaw: '3000000' }],
    // The trading cap is all the ZEC the loop sends (31000000 here), in bnbZEC's 18 decimals.
    authorization: { weiCap: '310000000000000000', durationMs: 3_600_000 }
  })
  expect(window.approveBy).toBeLessThanOrEqual(ZCASH_QUOTE.expiresAt)
  expect(calls.some(call => call[0] === 'approveLoop')).toBe(true)
  expect(handlerCalls.find(call => call[0] === 'authorizeTask')[2].evm).toMatchObject({
    weiCap: '310000000000000000',
    pay: 'zec'
  })
  expect(funded.from).toBe('zcash')
  expect(funded.authorization.expiresAt).toBeGreaterThan(50_000)

  // Declining discards the review and sends nothing.
  const declinedCalls = []
  const declined = createHandler({
    task: ONE_BSC_TASK,
    funding: zcashFunding(declinedCalls),
    approveFunding: false
  })
  await expect(
    declined.handler.request(
      { method: 'noir_fundTaskFromZcash', params: { taskSequence: 4, amountRaw: '3000000' } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  expect(declinedCalls.some(call => call[0] === 'approveLoop')).toBe(false)
  expect(declinedCalls.some(call => call[0] === 'discard')).toBe(true)

  for (const [task, params] of [
    // Under 0.002 ZEC, a task of two addresses, and a Solana task.
    [ONE_BSC_TASK, { taskSequence: 4, amountRaw: '100000' }],
    [BSC_TASK, { taskSequence: 4, amountRaw: '3000000' }],
    [TASK, { taskSequence: 4, amountRaw: '3000000' }],
    [ONE_BSC_TASK, { taskSequence: 4, amountRaw: '3000000', pay: 'bnb' }]
  ]) {
    await expect(
      createHandler({ task, funding: zcashFunding([]) }).handler.request(
        { method: 'noir_fundTaskFromZcash', params },
        ORIGIN
      )
    ).rejects.toMatchObject({ code: -32602 })
  }
})

test('a funded BSC task is topped up from Zcash and withdraws to Shield, each after its window', async () => {
  const calls = []
  const existing = fundingLoop('funding', {
    principal: BNB_ASSET,
    shieldAsset: ZEC_ASSET,
    evmChainId: 'eip155:56',
    evmPay: 'zec'
  })
  const { handler, calls: handlerCalls } = createHandler({
    task: ONE_BSC_TASK,
    funding: zcashFunding(calls, existing)
  })
  await handler.request(
    { method: 'noir_fundTaskFromZcash', params: { taskSequence: 4, amountRaw: '1000000' } },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'quoteTopUp')[1]).toEqual({
    taskSequence: 4,
    legIndex: 0,
    amountRaw: '1000000'
  })
  expect(handlerCalls.at(-1)[2].zcash.topUp).toBe(true)
  expect(calls.find(call => call[0] === 'topUp')).toEqual(['topUp', 'task-loop:1', 0, 'zq2'])
  expect(calls.some(call => call[0] === 'createZcashReview')).toBe(false)

  await handler.request({ method: 'noir_withdrawFromTask', params: { taskSequence: 4 } }, ORIGIN)
  expect(handlerCalls.at(-1)[2]).toMatchObject({
    phase: 'withdraw',
    legs: [{ legIndex: 0, address: SOLANA_LEG }]
  })
  expect(calls.at(-1)).toEqual(['withdraw', 'task-loop:1', [0]])

  const declined = createHandler({
    task: ONE_BSC_TASK,
    funding: zcashFunding([], existing),
    approveFunding: false
  })
  await expect(
    declined.handler.request(
      { method: 'noir_withdrawFromTask', params: { taskSequence: 4 } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: 4001 })
  await expect(
    handler.request(
      { method: 'noir_withdrawFromTask', params: { taskSequence: 4, legIndexes: [3] } },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})

test('a BSC trade without a task address goes to the address the wallet picks', async () => {
  const calls = []
  const { handler, calls: handlerCalls } = createHandler({
    task: ONE_BSC_TASK,
    funding: zcashFunding(calls, fundingLoop('funding', { principal: BNB_ASSET }))
  })
  const result = await handler.request(
    {
      method: 'noir_swapOnTask',
      params: {
        taskSequence: 4,
        side: 'sell',
        mint: BSC_TOKEN,
        amountRaw: '1000',
        slippageBps: 300
      }
    },
    ORIGIN
  )
  expect(calls.find(call => call[0] === 'pickTradeLeg')).toEqual([
    'pickTradeLeg',
    4,
    'sell',
    BSC_TOKEN.toLowerCase()
  ])
  expect(handlerCalls.find(call => call[0] === 'reserveTrade')[2]).toMatchObject({ legIndex: 0 })
  expect(result.legIndex).toBe(0)
  // A Solana task still names its address.
  await expect(
    createHandler({ funding: fakeFunding([], fundingLoop('funding')) }).handler.request(
      {
        method: 'noir_swapOnTask',
        params: { taskSequence: 4, side: 'buy', mint: 'MINT', amountRaw: '1000', slippageBps: 300 }
      },
      ORIGIN
    )
  ).rejects.toMatchObject({ code: -32602 })
})
