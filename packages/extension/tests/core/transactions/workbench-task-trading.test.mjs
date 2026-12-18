import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  approveTaskFundingLoop,
  createRecoveredTaskFundingLoop,
  createTaskFundingLoop,
  markTaskDeliverySubmitted,
  openTaskDeliveryAttempt,
  parseTaskFundingLoop,
  settleTaskDeliveryAttempt,
  updateTaskDelivery
} from '../../../src/core/services/task-funding/index.ts'
import {
  createJupiterSwapClient,
  WRAPPED_SOL_MINT
} from '../../../src/core/services/task-funding/jupiter-swap.ts'
import {
  createTaskPeaAuthorization,
  parseTaskPeaAuthorization,
  parseTaskPeaSolanaPolicy,
  reserveTaskPeaTrade,
  TaskPeaTradeDeniedError
} from '../../../src/core/accounts/task-pea-authorization.ts'
import { taskPeaAccountKey } from '../../../src/core/accounts/task-pea.ts'
import {
  isDashboardPreviewOrigin,
  isDevelopmentWorkbenchOrigin,
  isWorkbenchOrigin,
  workbenchOriginFor
} from '../../../src/core/dapp/first-party-policy.ts'
import { TaskFundingLoopService } from '../../../src/background/task-funding-loop.ts'
import { createJupiterTokenInfoReader } from '../../../src/core/services/task-funding/jupiter-tokens.ts'
import {
  buildTaskWalletTask,
  isTaskWalletsLoop,
  taskWalletsUsd
} from '../../../src/core/services/task-funding/task-wallets.ts'
import { formatTimeOfDay } from '../../../src/popup/services/task-authorizations.ts'
import {
  continueTaskConfirm,
  returnToShieldConfirm,
  summarizeTaskWallets,
  taskWalletPauseText,
  taskWalletPermissionLeft,
  taskWalletBlockedReason,
  taskWalletFunding,
  taskWalletOriginLabel,
  taskWalletTaskStatus,
  taskWalletTaskTitle,
  taskWalletsAmountText,
  taskWalletsWorkbenchUrl,
  taskWorkbenchUrl,
  withTaskWalletsTotal
} from '../../../src/popup/services/task-wallets-presentation.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import { taskPeaAppId } from '../../../src/infrastructure/keyring/multichain/raw-wallet-engine.ts'

const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const SOL = Object.freeze({
  assetId: `${CHAIN}/slip44:501`,
  protocolAssetId: 'nep141:sol.omft.near',
  chainName: 'sol',
  symbol: 'SOL',
  decimals: 9,
  mint: null
})
const SCOPE = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'key-domain:trading-test',
  accountId: 'account:trading-test',
  accountIndex: 0
})
const ORIGIN = 'https://app.zknoir.com'

function address(label) {
  return encodeSolanaBase58(createHash('sha256').update(label).digest())
}

const MEME = address('meme-mint')

function signatureFor(index) {
  return encodeSolanaBase58(
    Buffer.concat([
      createHash('sha256').update(`sig:${index}:a`).digest(),
      createHash('sha256').update(`sig:${index}:b`).digest()
    ])
  )
}

function task(authorization) {
  return {
    schemaVersion: 1,
    scope: SCOPE,
    taskSequence: 3,
    scene: 'meme',
    createdAt: 0,
    updatedAt: 0,
    legs: [0, 1].map(legIndex => ({
      legIndex,
      family: 'solana',
      appId: taskPeaAppId(3, legIndex),
      address: address(`leg:${legIndex}`),
      state: 'active',
      stateChangedAt: 0
    })),
    ...(authorization ? { authorization } : {})
  }
}

function authorization(lamportsCap = '50000000') {
  return createTaskPeaAuthorization({
    origin: ORIGIN,
    now: 1_000,
    durationMs: 60 * 60_000,
    solana: parseTaskPeaSolanaPolicy({
      chainId: CHAIN,
      destinations: [],
      lamportsCap,
      tokenCaps: [{ mint: MEME, amountRaw: '0' }],
      maxPriorityFeeLamports: '100000'
    })
  })
}

test('workbench trades need the grant to list the mint and fit buys inside its SOL cap', () => {
  const granted = task(authorization())
  const trade = { origin: ORIGIN, now: 2_000, legIndex: 0, mint: MEME, nativeIn: '30000000' }
  const reserved = reserveTaskPeaTrade(granted, trade)
  assert.equal(reserved.authorization.spent.lamports, '30000000')
  // Selling back into the leg spends nothing; a second buy must fit what is left.
  assert.equal(
    reserveTaskPeaTrade(reserved, { ...trade, nativeIn: '0' }).authorization.spent.lamports,
    '30000000'
  )
  const denial = (value, input) => {
    try {
      reserveTaskPeaTrade(value, input)
    } catch (error) {
      assert.ok(error instanceof TaskPeaTradeDeniedError)
      return error.reason
    }
    assert.fail('trade should be denied')
  }
  assert.equal(denial(reserved, { ...trade, nativeIn: '20000001' }), 'cap-exceeded')
  assert.equal(denial(granted, { ...trade, mint: address('other-mint') }), 'mint-not-allowed')
  assert.equal(denial(granted, { ...trade, origin: 'https://evil.example' }), 'wrong-origin')
  assert.equal(denial(granted, { ...trade, now: 1_000 + 60 * 60_000 }), 'expired')
  assert.equal(denial(task(), trade), 'no-authorization')
})

test('a BSC grant lists token contracts and caps the BNB its buys spend', () => {
  const token = `0x${'ab'.repeat(20)}`
  const grant = createTaskPeaAuthorization({
    origin: ORIGIN,
    now: 1_000,
    durationMs: 60 * 60_000,
    evm: { chainId: 'eip155:56', weiCap: '10000000000000000', tokens: [token] }
  })
  const bscTask = {
    ...task(grant),
    legs: task().legs.map(leg => ({ ...leg, family: 'evm', address: `0x${'cd'.repeat(20)}` }))
  }
  const trade = {
    origin: ORIGIN,
    now: 2_000,
    legIndex: 0,
    mint: token.toUpperCase().replace('0X', '0x'),
    nativeIn: '6000000000000000'
  }
  const reserved = reserveTaskPeaTrade(bscTask, trade)
  assert.equal(reserved.authorization.spent.lamports, '6000000000000000')
  assert.throws(() => reserveTaskPeaTrade(reserved, trade), /budget/)
  assert.throws(
    () => reserveTaskPeaTrade(bscTask, { ...trade, mint: `0x${'ef'.repeat(20)}` }),
    /does not list/
  )
  // Solana legs cannot trade under a BSC grant.
  assert.throws(() => reserveTaskPeaTrade({ ...task(grant) }, trade), /cannot trade/)
  // A stored grant covers exactly one chain.
  assert.throws(
    () =>
      parseTaskPeaAuthorization({
        ...grant,
        solana: parseTaskPeaSolanaPolicy({
          chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
          destinations: [],
          lamportsCap: '1',
          tokenCaps: [],
          maxPriorityFeeLamports: '0'
        })
      }),
    /exactly one chain/
  )
  assert.deepEqual(parseTaskPeaAuthorization(JSON.parse(JSON.stringify(grant))), grant)

  // A grant for a task that trades in ZEC says so, and nothing else may stand in its place.
  const zec = createTaskPeaAuthorization({
    origin: ORIGIN,
    now: 1_000,
    durationMs: 60 * 60_000,
    evm: { chainId: 'eip155:56', weiCap: '10000000000000000', tokens: [token], pay: 'zec' }
  })
  assert.equal(zec.evm.pay, 'zec')
  assert.deepEqual(parseTaskPeaAuthorization(JSON.parse(JSON.stringify(zec))), zec)
  assert.throws(() => parseTaskPeaAuthorization({ ...zec, evm: { ...zec.evm, pay: 'bnb' } }), /pay/)
})

test('every build serves the hosted workbench, and only development builds a local one', () => {
  assert.equal(isDevelopmentWorkbenchOrigin('http://localhost:5005', true), true)
  assert.equal(isDevelopmentWorkbenchOrigin('http://127.0.0.1:5173', true), true)
  assert.equal(isDevelopmentWorkbenchOrigin('http://localhost:5005', false), false)
  assert.equal(isDevelopmentWorkbenchOrigin('http://localhost.evil.com:5005', true), false)
  assert.equal(isDevelopmentWorkbenchOrigin('https://localhost:5005', true), false)
  // The Dashboard's preview deployments, its branch and commit subdomains included, in
  // development and Beta builds only. They are never a local workbench.
  for (const origin of [
    'https://noir-meme-preview.pages.dev',
    'https://c259074f.noir-meme-preview.pages.dev',
    'https://feat-flap.noir-meme-preview.pages.dev'
  ]) {
    assert.equal(isDashboardPreviewOrigin(origin, true), true)
    assert.equal(isDashboardPreviewOrigin(origin, false), false)
    assert.equal(isDevelopmentWorkbenchOrigin(origin, true), false)
    assert.equal(isWorkbenchOrigin(origin), false)
    assert.equal(workbenchOriginFor(origin, false, true), origin)
    assert.equal(workbenchOriginFor(origin, false, false), 'https://noir-workbench.pages.dev')
  }
  for (const origin of [
    'http://noir-meme-preview.pages.dev',
    'https://a.b.noir-meme-preview.pages.dev',
    'https://noir-meme-preview.pages.dev.evil.com',
    'https://evilnoir-meme-preview.pages.dev',
    'https://noir-meme-preview.pages.dev:8443',
    'http://localhost:5005'
  ]) {
    assert.equal(isDashboardPreviewOrigin(origin, true), false)
  }
  assert.equal(isWorkbenchOrigin('https://noir-workbench.pages.dev'), true)
  assert.equal(isWorkbenchOrigin('https://app.zknoir.com'), true)
  // The Dashboard, in release builds too: its exact origin only.
  assert.equal(isWorkbenchOrigin('https://www.zknoir.com'), true)
  for (const origin of [
    'https://zknoir.com',
    'http://www.zknoir.com',
    'https://www.zknoir.com:8443',
    'https://beta.www.zknoir.com',
    'https://dashboard.zknoir.com',
    'https://www.zknoir.com.evil.com'
  ]) {
    assert.equal(isWorkbenchOrigin(origin), false)
  }
  // Preview deployments get their own subdomain and are not the workbench.
  assert.equal(isWorkbenchOrigin('https://f28e0764.noir-workbench.pages.dev'), false)
  assert.equal(isWorkbenchOrigin('http://noir-workbench.pages.dev'), false)
})

test('Beta builds serve the Dashboard preview but no local workbench, and production neither', () => {
  const preview = 'https://feat-flap.noir-meme-preview.pages.dev'
  const local = 'http://localhost:5005'
  const previous = globalThis.__BUILD_CHANNEL__
  try {
    for (const [channel, previewServed, localServed] of [
      ['development', true, true],
      ['beta', true, false],
      ['production', false, false]
    ]) {
      globalThis.__BUILD_CHANNEL__ = channel
      assert.equal(isWorkbenchOrigin(preview), previewServed, channel)
      assert.equal(isWorkbenchOrigin(local), localServed, channel)
      assert.equal(isWorkbenchOrigin('https://www.zknoir.com'), true, channel)
      assert.equal(
        workbenchOriginFor(preview),
        previewServed ? preview : 'https://noir-workbench.pages.dev',
        channel
      )
    }
  } finally {
    if (previous === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = previous
  }
})

test('the Jupiter client checks the quote it gets and builds each quote once', async () => {
  const calls = []
  const quoteBody = {
    inputMint: WRAPPED_SOL_MINT,
    outputMint: MEME,
    inAmount: '10000000',
    outAmount: '5000',
    otherAmountThreshold: '4850',
    swapMode: 'ExactIn',
    slippageBps: 300,
    priceImpactPct: '0.01',
    routePlan: [{ swapInfo: { label: 'Pump.fun Amm' } }]
  }
  let served = quoteBody
  const fetchImpl = async (url, init) => {
    calls.push([String(url), init?.body ? JSON.parse(init.body) : null])
    return String(url).includes('/quote')
      ? Response.json(served)
      : Response.json({ swapTransaction: 'AQID' })
  }
  const client = createJupiterSwapClient({ fetchImpl, createId: () => 'one' })
  const quote = await client.quote({
    sender: address('leg:0'),
    inputMint: null,
    outputMint: MEME,
    amountIn: '10000000',
    slippageBps: 300
  })
  assert.equal(quote.minAmountOut, '4850')
  assert.equal(quote.router, 'Jupiter · Pump.fun Amm')
  assert.match(calls[0][0], /maxAccounts=24/)
  assert.equal(await client.buildTransaction(quote.quoteHandle), 'AQID')
  assert.equal(calls[1][1].userPublicKey, address('leg:0'))
  assert.deepEqual(calls[1][1].quoteResponse, quoteBody)
  await assert.rejects(client.buildTransaction(quote.quoteHandle), /expired/)

  served = { ...quoteBody, inAmount: '9999999' }
  await assert.rejects(
    client.quote({
      sender: address('leg:0'),
      inputMint: null,
      outputMint: MEME,
      amountIn: '10000000',
      slippageBps: 300
    }),
    /does not match/
  )
})

function memoryLoopStore() {
  const loops = new Map()
  const load = id => parseTaskFundingLoop(structuredClone(loops.get(id)))
  return {
    async get(id) {
      return loops.has(id) ? load(id) : null
    },
    async list() {
      return [...loops.keys()].map(load)
    },
    async put(loop) {
      loops.set(loop.loopId, structuredClone(parseTaskFundingLoop(loop)))
    },
    async update(id, update) {
      const next = parseTaskFundingLoop(update(load(id)))
      loops.set(id, structuredClone(next))
      return next
    },
    async delete(id) {
      loops.delete(id)
    }
  }
}

function fundedLoop(legs, now) {
  let loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      loopId: 'loop:meme',
      scope: SCOPE,
      taskSequence: 3,
      solanaChainId: CHAIN,
      principal: SOL,
      gas: null,
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100,
      reviewFingerprint: 'c'.repeat(64),
      reviewExpiresAt: now + 60_000,
      legs: legs.map(leg => ({
        legIndex: leg.legIndex,
        address: leg.address,
        deliveries: [
          {
            kind: 'principal',
            amountRaw: '31000000',
            expectedOutputRaw: '30000000',
            minimumOutputRaw: '29000000'
          }
        ]
      })),
      now
    }),
    () => now,
    now
  )
  for (const leg of loop.legs.filter(item => item.legIndex === 0)) {
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      item =>
        settleTaskDeliveryAttempt(
          markTaskDeliverySubmitted(openTaskDeliveryAttempt(item, 'plan:0', now), now),
          {
            outcome: 'arrived',
            transactionHash: address('arrival'),
            receivedRaw: '30000000',
            arrivedAt: now
          },
          now
        ),
      now
    )
  }
  return loop
}

test('a Shield-funded workbench task trades repeatedly, one transaction per leg at a time', async () => {
  const now = 5_000
  const current = task()
  const store = memoryLoopStore()
  const quotes = []
  const signed = []
  const service = new TaskFundingLoopService({
    store,
    loadContext: async () => ({ scope: SCOPE, solanaChainId: CHAIN, families: ['solana'] }),
    resolveAsset: kind => (kind === 'sol' ? SOL : null),
    shield: {
      refreshBalances: async () => [{ tokenId: SOL.protocolAssetId, available: '1000000000' }],
      preview: async input => ({
        amountOutRaw: input.source.amountRaw,
        minimumOutputRaw: input.source.amountRaw,
        expiresAt: now + 600_000
      })
    },
    chain: {
      getLatestBlockhash: async () => ({ blockhash: address('hash'), lastValidBlockHeight: 900 }),
      getBlockHeight: async () => 10,
      getSignatureStatus: async () => ({ status: 'unknown' }),
      broadcast: async () => '',
      ownTokenAccounts: () => []
    },
    signer: {
      sign: async input => {
        signed.push(input.appId)
        return {
          signedTransaction: input.transaction,
          signature: signatureFor(signed.length)
        }
      }
    },
    swap: {
      quote: async input => {
        quotes.push(input)
        return { quoteHandle: 'q', outAmount: '5000', minAmountOut: '4900', router: 'Jupiter' }
      },
      buildTransaction: async () => 'AQID'
    },
    tasks: {
      createTask: async () => assert.fail('the workbench task is reused'),
      listTasks: async () => [current],
      retireLegs: async () => current
    },
    scheduleTick: async () => {},
    now: () => now
  })
  const trade = {
    taskSequence: 3,
    legIndex: 0,
    inputMint: null,
    outputMint: MEME,
    amountIn: '10000000',
    slippageBps: 300
  }
  await assert.rejects(service.trade(trade), /not funded/)

  // Funding adopts the workbench task instead of creating one.
  const review = await service.createReview({
    taskSequence: 3,
    legCount: 2,
    principal: 'sol',
    totalRaw: '62000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  assert.equal(review.loop.taskSequence, 3)
  assert.equal(review.loop.stage, 'review')
  await assert.rejects(
    service.createReview({
      taskSequence: 3,
      legCount: 3,
      principal: 'sol',
      totalRaw: '62000000',
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100
    }),
    /active Solana addresses/
  )

  await store.delete(review.loop.loopId)
  await store.put(fundedLoop(current.legs, now))
  await assert.rejects(
    service.createReview({
      taskSequence: 3,
      legCount: 2,
      principal: 'sol',
      totalRaw: '62000000',
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100
    }),
    /already funded/
  )

  const result = await service.trade(trade)
  assert.equal(result.signature, signatureFor(1))
  assert.equal(result.minAmountOut, '4900')
  assert.deepEqual(quotes[0], {
    sender: current.legs[0].address,
    inputMint: null,
    outputMint: MEME,
    amountIn: '10000000',
    slippageBps: 300
  })
  const loop = await service.findTaskLoop(SCOPE, 3)
  assert.equal(loop.legs[0].pending.kind, 'trade')
  await assert.rejects(service.trade(trade), /waiting for a transaction/)
  await assert.rejects(service.trade({ ...trade, legIndex: 1 }), /not reached/)
  await assert.rejects(service.trade({ ...trade, slippageBps: 501 }), /invalid/)
})

test('task addresses show what each funded leg holds, priced, and where the task came from', async () => {
  const now = 30 * 24 * 60 * 60_000
  const legs = task().legs
  const store = memoryLoopStore()
  await store.put(fundedLoop(legs, now))
  const reads = []
  const service = new TaskFundingLoopService({
    store,
    loadContext: async () => ({ scope: SCOPE, solanaChainId: CHAIN, families: ['solana'] }),
    resolveAsset: () => null,
    shield: {},
    chain: {
      getBalance: async owner => {
        reads.push(owner)
        return '25000000'
      },
      getTokenAccounts: async () => [
        {
          address: address('ata:meme'),
          mint: MEME,
          program: 'legacy',
          amountRaw: '5000',
          decimals: 6,
          isNative: false,
          state: 'initialized'
        },
        {
          address: address('ata:usdc'),
          mint: address('usdc'),
          program: 'legacy',
          amountRaw: '0',
          decimals: 6,
          isNative: false,
          state: 'initialized'
        }
      ]
    },
    signer: { sign: async () => assert.fail('nothing is signed') },
    swap: { quote: async () => assert.fail('no swap'), buildTransaction: async () => '' },
    tasks: { listTasks: async () => [task(authorization())] },
    tokenInfo: async mints =>
      new Map(
        mints.map(mint => [
          mint,
          mint === MEME
            ? { symbol: 'MEME', usdPrice: '0.5' }
            : mint === WRAPPED_SOL_MINT
              ? { symbol: 'SOL', usdPrice: '100' }
              : { symbol: null, usdPrice: null }
        ])
      ),
    scheduleTick: async () => {},
    now: () => now
  })

  const overview = await service.wallets()
  assert.equal(overview.solUsdPrice, '100')
  // A revoke from the page names the account by this key.
  assert.equal(overview.accountKey, taskPeaAccountKey(SCOPE))
  assert.equal(overview.tasks.length, 1)
  const [shown] = overview.tasks
  assert.equal(shown.origin, ORIGIN)
  assert.equal(shown.scene, 'meme')
  assert.equal(shown.fundedRaw, '30000000')
  // Leg 1 is still waiting for funds, so it is not read. Ending the task now would cancel them.
  assert.equal(shown.status, 'funding')
  assert.equal(shown.canReturn, true)
  assert.deepEqual(reads, [legs[0].address])
  assert.equal(shown.legs[0].state, 'active')
  assert.equal(shown.legs[0].lamports, '25000000')
  assert.deepEqual(
    shown.legs[0].tokens.map(token => [token.symbol, token.amountRaw, token.usdPrice]),
    [['MEME', '5000', '0.5']]
  )
  assert.equal(shown.legs[1].state, 'funding')
  assert.equal(shown.legs[1].lamports, null)

  // 0.025 SOL at $100 plus 0.005 MEME at $0.50; the unfunded leg does not make it partial.
  const value = taskWalletsUsd(overview)
  assert.equal(value.partial, false)
  assert.equal(value.holding, true)
  assert.ok(Math.abs(value.usd - 2.5025) < 1e-9)

  // Closed tasks stay listed for a week to show where the money went, then drop off.
  const closed = { stage: 'closed', closedAt: now - 6 * 24 * 60 * 60_000 }
  assert.equal(isTaskWalletsLoop(closed, now), true)
  assert.equal(isTaskWalletsLoop({ ...closed, closedAt: now - 8 * 24 * 60 * 60_000 }, now), false)
  assert.equal(isTaskWalletsLoop({ stage: 'review' }, now), false)

  const summary = summarizeTaskWallets(overview)
  const display = {
    totals: { all: '10.00', public: '4.00', shield: '6.00', private: null },
    loading: { all: false, public: false, shield: false, private: false },
    partial: { all: false, public: false, shield: false, private: false }
  }
  const withTasks = withTaskWalletsTotal(display, summary)
  assert.equal(withTasks.totals.all, '12.50')
  assert.equal(withTasks.totals.shield, '6.00')
  // Task addresses are not the Incognito account's, so its balance leaves them out.
  assert.equal(withTasks.totals.private, null)
  const incognito = { ...display, totals: { ...display.totals, private: '1.00' } }
  assert.equal(withTaskWalletsTotal(incognito, summary).totals.private, '1.00')
  assert.equal(summary.tasks.length, 1)
  assert.equal(summary.tasks[0].usd, summary.usd)
  assert.equal(withTaskWalletsTotal(display, null), display)
  // Home shows the holding in dollars like other balances, never with a plus sign.
  assert.equal(taskWalletsAmountText(summary, false), '$2.50')
  assert.equal(taskWalletsAmountText({ ...summary, partial: true }, false), '≥ $2.50')
  assert.equal(taskWalletsAmountText(summary, true), '••••')
})

test('a live trading permission shows how much of its limit is left, until it ends', () => {
  const shown = authorization =>
    buildTaskWalletTask({
      loop: fundedLoop(task().legs, 50_000),
      task: task(authorization),
      holdings: new Map(),
      tokenInfo: new Map(),
      now: 50_000
    })
  const granted = authorization('50000000')
  const { authorization: spending } = reserveTaskPeaTrade(task(granted), {
    origin: ORIGIN,
    now: 2_000,
    legIndex: 0,
    mint: MEME,
    nativeIn: '20000000'
  })
  const ends = granted.expiresAt
  assert.equal(taskWalletPermissionLeft(shown(granted), 2_000), '0.05 of 0.05 SOL')
  assert.equal(taskWalletPermissionLeft(shown(spending), ends - 1), '0.03 of 0.05 SOL')
  assert.equal(taskWalletPermissionLeft(shown(spending), ends), null)
  assert.equal(shown(spending).permission.expiresAt, ends)
  assert.equal(taskWalletPermissionLeft(shown(undefined), 2_000), null)

  // On BSC the limit is the BNB the buys may spend.
  const bnb = createTaskPeaAuthorization({
    origin: ORIGIN,
    now: 1_000,
    durationMs: 60 * 60_000,
    evm: { chainId: 'eip155:56', weiCap: '20000000000000000', tokens: [`0x${'ab'.repeat(20)}`] }
  })
  const bsc = { ...shown(bnb), nativeSymbol: 'BNB', nativeDecimals: 18 }
  assert.equal(taskWalletPermissionLeft(bsc, 2_000), '0.02 of 0.02 BNB')

  // A task that trades in ZEC counts its limit in bnbZEC.
  const zec = createTaskPeaAuthorization({
    origin: ORIGIN,
    now: 1_000,
    durationMs: 60 * 60_000,
    evm: {
      chainId: 'eip155:56',
      weiCap: '30000000000000000',
      tokens: [`0x${'ab'.repeat(20)}`],
      pay: 'zec'
    }
  })
  const zecTask = { ...shown(zec), nativeSymbol: 'BNB', nativeDecimals: 18 }
  assert.equal(taskWalletPermissionLeft(zecTask, 2_000), '0.03 of 0.03 ZEC')
})

test('task addresses still list holdings when token prices are unavailable', async () => {
  const now = 50_000
  const legs = task().legs
  const store = memoryLoopStore()
  await store.put(fundedLoop(legs, now))
  const service = new TaskFundingLoopService({
    store,
    loadContext: async () => ({ scope: SCOPE, solanaChainId: CHAIN, families: ['solana'] }),
    resolveAsset: () => null,
    shield: {},
    chain: { getBalance: async () => '25000000', getTokenAccounts: async () => [] },
    signer: { sign: async () => assert.fail('nothing is signed') },
    swap: { quote: async () => assert.fail('no swap'), buildTransaction: async () => '' },
    tasks: { listTasks: async () => [task()] },
    tokenInfo: async () => {
      throw new Error('offline')
    },
    scheduleTick: async () => {},
    now: () => now
  })
  const overview = await service.wallets()
  assert.equal(overview.solUsdPrice, null)
  assert.equal(overview.tasks[0].legs[0].lamports, '25000000')
  assert.equal(overview.tasks[0].origin, null)
  const value = taskWalletsUsd(overview)
  assert.equal(value.partial, true)
  assert.equal(value.usd, 0)
  // With nothing priced, Home shows no amount rather than "≥ $0.00".
  assert.equal(taskWalletsAmountText(value, false), null)
})

test('the Jupiter token reader keeps only names and prices it can trust, and caches them', async () => {
  const calls = []
  let clock = 0
  const read = createJupiterTokenInfoReader({
    now: () => clock,
    fetchImpl: async url => {
      calls.push(String(url))
      return new Response(
        JSON.stringify([
          { id: MEME, symbol: 'MEME', usdPrice: 0.5 },
          { id: WRAPPED_SOL_MINT, symbol: '<script>', usdPrice: -1 },
          { id: address('stranger'), symbol: 'X', usdPrice: 1 }
        ]),
        { status: 200 }
      )
    }
  })
  const info = await read([MEME, WRAPPED_SOL_MINT])
  assert.deepEqual(info.get(MEME), { symbol: 'MEME', usdPrice: '0.5' })
  assert.deepEqual(info.get(WRAPPED_SOL_MINT), { symbol: null, usdPrice: null })
  assert.equal(info.has(address('stranger')), false)
  await read([MEME])
  assert.equal(calls.length, 1)
  clock = 60_000
  await read([MEME])
  assert.equal(calls.length, 2)
})

test('task address titles use plain names and never claim the wallet started a site task', () => {
  const base = { taskSequence: 2, origin: null }
  assert.equal(taskWalletTaskTitle({ ...base, scene: 'generic' }), 'Task Funding · Task #2')
  assert.equal(taskWalletTaskTitle({ ...base, scene: 'meme' }), 'Meme · Task #2')
  assert.equal(taskWalletOriginLabel({ ...base, scene: 'generic' }), 'Started in Noir Wallet')
  // A closed Meme task has lost its grant, so its site is unknown, not the wallet.
  assert.equal(taskWalletOriginLabel({ ...base, scene: 'meme' }), 'Started by a connected site')
  assert.equal(
    taskWalletOriginLabel({ ...base, scene: 'meme', origin: 'http://localhost:5006' }),
    'From localhost:5006'
  )
})

test('SOL on its way to Shield stays visible and counted until Shield credits it', () => {
  const now = 50_000
  const funded = fundedLoop(task().legs, now)
  const loop = {
    ...funded,
    stage: 'unwinding',
    legs: funded.legs.map(leg =>
      leg.legIndex === 0
        ? {
            ...leg,
            unwind: {
              state: 'depositing',
              deposits: [{ depositId: 'deposit:0', amountRaw: '29000000' }]
            }
          }
        : { ...leg, unwind: { state: 'active', deposits: [] }, unwindAfter: 900_000 }
    )
  }
  const shown = buildTaskWalletTask({
    loop,
    task: undefined,
    holdings: new Map([[0, { lamports: '0', tokens: [] }]]),
    tokenInfo: new Map(),
    now
  })
  assert.equal(shown.toShieldRaw, '29000000')
  assert.equal(shown.legs[0].toShieldRaw, '29000000')
  assert.equal(shown.legs[0].state, 'returning')
  // The other leg has not started its return yet; the page shows when it will.
  assert.equal(shown.legs[0].returnAfter, null)
  assert.equal(shown.legs[1].returnAfter, 900_000)
  const value = taskWalletsUsd({ solUsdPrice: '100', tasks: [shown] })
  assert.ok(Math.abs(value.usd - 2.9) < 1e-9)
})

test('a stuck task address says why, and returning to Shield says how long and what to keep open', () => {
  const now = 50_000
  const funded = fundedLoop(task().legs, now)
  const loop = {
    ...funded,
    stage: 'unwinding',
    legs: funded.legs.map(leg => ({
      ...leg,
      unwind:
        leg.legIndex === 0
          ? { state: 'blocked', deposits: [], blockedReason: 'unswappable-token' }
          : { state: 'active', deposits: [] }
    }))
  }
  const shown = buildTaskWalletTask({
    loop,
    task: undefined,
    holdings: new Map(),
    tokenInfo: new Map(),
    now
  })
  assert.equal(shown.legs[0].state, 'blocked')
  assert.equal(shown.legs[0].blockedReason, 'unswappable-token')
  assert.equal('blockedReason' in shown.legs[1], false)
  assert.match(taskWalletBlockedReason(shown.legs[0]), /cannot be sold back/)
  assert.equal(taskWalletBlockedReason(shown.legs[1]), null)

  const several = returnToShieldConfirm('bsc', 3)
  assert.equal(several.confirmText, 'Return to Shield')
  assert.match(several.message, /sold back to BNB/)
  assert.match(
    several.message,
    /one at a time\. Each waits 1\.5 to 3 minutes after the one before lands, so this takes about 9 minutes and can take longer\./
  )
  assert.match(several.message, /Keep Noir Wallet unlocked/)
  assert.match(several.message, /cannot be undone/)
  const one = returnToShieldConfirm('solana', 1)
  assert.match(one.message, /token accounts close/)
  assert.doesNotMatch(one.message, /one at a time/)
  // A task found on chain sells no token the wallet does not know of, and says so.
  const found = returnToShieldConfirm('bsc', 2, true)
  assert.doesNotMatch(found.message, /Every token is sold back/)
  assert.match(
    found.message,
    /^Noir Wallet cannot see which tokens another device bought with this task, so it sells none here: any token stays on its address after it retires\. To sell them first, return the batch from the Noir workbench and name them\. All BNB goes to Shield\./
  )
})

test('a paused task says why it paused, and Continue says what it moves before it does', () => {
  const now = 50_000
  const funded = fundedLoop(task().legs, now)
  // Task address 2's funding was due at `now` and is still in Shield; the wallet paused 12 minutes on.
  const late = buildTaskWalletTask({
    loop: { ...funded, pause: { since: now + 12 * 60_000, missedAt: now } },
    task: undefined,
    holdings: new Map(),
    tokenInfo: new Map(),
    now
  })
  assert.equal(late.status, 'paused')
  assert.match(taskWalletPauseText(late), /^A scheduled step ran 12 minutes late/)
  assert.match(
    taskWalletPauseText(late),
    /Nothing moves until you continue it or return it to Shield\.$/
  )
  const resume = continueTaskConfirm(late)
  assert.equal(resume.confirmText, 'Continue')
  assert.match(resume.message, /funding still in Shield leaves for 1 task address/)

  const found = buildTaskWalletTask({
    loop: createRecoveredTaskFundingLoop({
      loopId: 'loop:found',
      scope: SCOPE,
      taskSequence: 7,
      evmChainId: 'eip155:56',
      principal: { ...SOL, assetId: 'eip155:56/slip44:714', symbol: 'BNB', decimals: 18 },
      slippageBps: 100,
      reviewFingerprint: 'd'.repeat(64),
      legs: [{ legIndex: 0, address: `0x${'cd'.repeat(20)}` }],
      now
    }),
    task: undefined,
    holdings: new Map(),
    tokenInfo: new Map(),
    now
  })
  assert.equal(found.status, 'paused')
  assert.equal(
    taskWalletPauseText(found),
    'Noir Wallet restored this task from your recovery phrase. Nothing moves until you continue it or return it to Shield.'
  )
  assert.match(continueTaskConfirm(found).message, /^Continuing moves nothing\./)
  assert.equal(taskWalletPauseText({ ...late, status: 'ready' }), null)
})

test('a task being funded shows what is still to leave Shield, and when the rest should land', () => {
  const now = 50_000
  const minute = 60_000
  // Task address 1 is funded; address 2's funding is planned for ten minutes on.
  const funded = fundedLoop(task().legs, now)
  const spread = {
    ...funded,
    release: { mode: 'spread', windowMs: 15 * minute },
    legs: funded.legs.map(leg => ({
      ...leg,
      deliveries: leg.deliveries.map(delivery =>
        delivery.state === 'planned' ? { ...delivery, releaseAt: now + 10 * minute } : delivery
      )
    }))
  }
  const shown = (loop, at = now) =>
    taskWalletFunding(
      buildTaskWalletTask({
        loop,
        task: undefined,
        holdings: new Map(),
        tokenInfo: new Map(),
        now: at
      })
    )
  const about = at => `Should finish about ${formatTimeOfDay(at)}`

  // It leaves in ten minutes, then takes about three to land.
  assert.deepEqual(shown(spread), {
    left: '0.031 of 0.062 SOL',
    end: about(now + 13 * minute)
  })
  // Spread funding lands one address at a time, however close their planned times are.
  const both = {
    ...spread,
    legs: spread.legs.map(leg => ({ ...leg, deliveries: spread.legs[1].deliveries }))
  }
  assert.deepEqual(shown(both, now + 10 * minute), {
    left: '0.062 of 0.062 SOL',
    end: about(now + 16 * minute)
  })
  assert.equal(
    shown({ ...both, release: funded.release }, now + 10 * minute).end,
    about(now + 13 * minute)
  )

  // Prepared but not sent, the money is still in Shield; once sent, it has left.
  const moved = change => updateTaskDelivery(spread, 1, 'principal', change, now)
  const prepared = moved(item => openTaskDeliveryAttempt(item, 'plan:1', now))
  assert.equal(shown(prepared).left, '0.031 of 0.062 SOL')
  const sent = moved(item =>
    markTaskDeliverySubmitted(openTaskDeliveryAttempt(item, 'plan:1', now), now)
  )
  assert.deepEqual(shown(sent), { left: '0 of 0.062 SOL', end: about(now + 3 * minute) })

  const paused = { ...spread, pause: { since: now + 6 * minute, missedAt: now } }
  assert.deepEqual(shown(paused), { left: '0.031 of 0.062 SOL', end: 'Paused' })
  // Ended by the user, or all landed: no funding is on its way.
  assert.equal(shown({ ...sent, endRequestedAt: now }), null)
  assert.equal(shown({ ...spread, legs: [spread.legs[0]] }), null)
})

test('a task opens its batch page on the workbench, and several open the overview', () => {
  const task = { chain: 'bsc', origin: 'https://app.zknoir.com', taskSequence: 17 }
  assert.equal(taskWorkbenchUrl(task, false), 'https://app.zknoir.com/#/wallets/17')
  // A task no workbench site trades with opens the hosted workbench, in every build.
  const hosted = 'https://noir-workbench.pages.dev/#/wallets/17'
  assert.equal(taskWorkbenchUrl({ ...task, origin: null }, false), hosted)
  assert.equal(taskWorkbenchUrl({ ...task, origin: 'https://evil.example' }, false), hosted)
  // A local workbench only by a development build.
  const local = { ...task, origin: 'http://localhost:5004' }
  assert.equal(taskWorkbenchUrl(local, true), 'http://localhost:5004/#/wallets/17')
  assert.equal(taskWorkbenchUrl(local, false), hosted)
  // The workbench does not show Solana tasks.
  assert.equal(taskWorkbenchUrl({ ...task, chain: 'solana' }, true), null)

  const url = 'https://app.zknoir.com/#/wallets/17'
  const wallets = urls =>
    taskWalletsWorkbenchUrl({ tasks: urls.map(workbenchUrl => ({ workbenchUrl })) })
  assert.equal(wallets([url]), url)
  assert.equal(wallets([null]), null)
  assert.equal(wallets([null, url]), 'https://app.zknoir.com/#/')
})
