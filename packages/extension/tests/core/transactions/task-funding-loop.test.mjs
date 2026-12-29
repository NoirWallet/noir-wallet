import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import {
  approveTaskFundingLoop,
  assertTaskLegTransaction,
  cancelTaskWork,
  closeTaskFundingLoop,
  computeTaskFundingFriction,
  createTaskFundingLoop,
  deferTaskFunding,
  deferTaskUnwind,
  deferTaskWork,
  findUnsafeTaskFundingAmounts,
  isRoundTaskFundingAmount,
  markTaskDeliverySubmitted,
  openTaskDeliveryAttempt,
  parseTaskFundingLoop,
  pauseLateTaskFunding,
  planTaskUnwindAction,
  recordTaskPendingTransaction,
  requestTaskFundingEnd,
  requestTaskWork,
  resolveTaskPendingTransaction,
  resumeTaskFunding,
  settleTaskDeliveryAttempt,
  settleTaskSweepDeposit,
  splitTaskFundingAmount,
  spreadReleaseOffsets,
  startTaskFundingUnwind,
  summarizeTaskFundingLatency,
  taskFundingDueAt,
  taskFundingOpensAt,
  taskStep,
  taskStepOpensAt,
  transitionTaskUnwind,
  updateTaskDelivery,
  TASK_STEP_GAP_MAX_MS,
  TASK_STEP_GAP_MIN_MS
} from '../../../src/core/services/task-funding/index.ts'
import { taskStatus } from '../../../src/core/services/task-funding/task-wallets.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import {
  buildSolanaCloseAccountsTransaction,
  buildSolanaSweepTransaction,
  solanaSweepFee,
  solanaTaskTransactionFee,
  SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS
} from '../../../src/infrastructure/chains/solana/solana-task-transactions.ts'
import { TaskFundingLoopService } from '../../../src/background/task-funding-loop.ts'
import { taskPeaAppId } from '../../../src/infrastructure/keyring/multichain/raw-wallet-engine.ts'
import { SOLANA_USDC_MINT } from '../../../src/core/chains/solana/identifiers.ts'
import { interpretSolanaInstruction } from '../../../src/infrastructure/keyring/multichain/signing-adapter-solana.ts'
import { VersionedTransaction } from '@solana/web3.js'
import {
  buildTaskFundingRequest,
  DEFAULT_TASK_FUNDING_FORM
} from '../../../src/popup/services/task-funding-presentation.ts'

const SOL = Object.freeze({
  assetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
  protocolAssetId: 'nep141:sol.omft.near',
  chainName: 'sol',
  symbol: 'SOL',
  decimals: 9,
  mint: null
})
const USDC = Object.freeze({
  assetId: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${SOLANA_USDC_MINT}`,
  protocolAssetId: 'nep141:sol-usdc.omft.near',
  chainName: 'sol',
  symbol: 'USDC',
  decimals: 6,
  mint: SOLANA_USDC_MINT
})
const SCOPE = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'key-domain:task-funding-test',
  accountId: 'account:task-funding-test',
  accountIndex: 0
})

function address(label) {
  return encodeSolanaBase58(createHash('sha256').update(label).digest())
}

function signature(label) {
  return encodeSolanaBase58(
    Buffer.concat([
      createHash('sha256').update(`${label}:a`).digest(),
      createHash('sha256').update(`${label}:b`).digest()
    ])
  )
}

function seededBytes(seed) {
  let counter = 0
  return length => {
    const bytes = new Uint8Array(length)
    for (let offset = 0; offset < length; offset += 32) {
      const block = createHash('sha256').update(`${seed}:${counter++}`).digest()
      bytes.set(block.subarray(0, Math.min(32, length - offset)), offset)
    }
    return bytes
  }
}

function reviewLoop(amounts = ['137000001', '149999999']) {
  return createTaskFundingLoop({
    loopId: 'loop:test',
    scope: SCOPE,
    taskSequence: 7,
    solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    principal: SOL,
    gas: null,
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 50,
    reviewFingerprint: 'a'.repeat(64),
    reviewExpiresAt: 2_000,
    legs: amounts.map((amountRaw, legIndex) => ({
      legIndex,
      address: address(`leg:${legIndex}`),
      deliveries: [
        {
          kind: 'principal',
          amountRaw,
          expectedOutputRaw: (BigInt(amountRaw) - 1_000n).toString(),
          minimumOutputRaw: (BigInt(amountRaw) - 2_000n).toString()
        }
      ]
    })),
    now: 1_000
  })
}

function fundedLoop(amounts) {
  let loop = approveTaskFundingLoop(reviewLoop(amounts), () => 1_100, 1_100)
  for (const leg of loop.legs) {
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      delivery => openTaskDeliveryAttempt(delivery, `plan:${leg.legIndex}`, 1_100),
      1_100
    )
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      delivery => markTaskDeliverySubmitted(delivery, 1_200),
      1_200
    )
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      delivery =>
        settleTaskDeliveryAttempt(
          delivery,
          {
            outcome: 'arrived',
            transactionHash: signature(`arrival:${leg.legIndex}`),
            receivedRaw: delivery.expectedOutputRaw,
            arrivedAt: 1_200 + 10_000 * (leg.legIndex + 1)
          },
          40_000
        ),
      40_000
    )
  }
  return loop
}

test('a task moves between statuses only through what its loop stores', () => {
  const PAUSE = 5 * 60_000
  const trade = (label, sentAt) => ({
    kind: 'trade',
    signature: signature(label),
    signedTransaction: 'AQ==',
    lastValidBlockHeight: 100,
    sentAt,
    feeLamports: '5000'
  })
  expect(taskStatus(null)).toBe('created')
  expect(taskStatus(reviewLoop())).toBe('created')
  const loop = approveTaskFundingLoop(reviewLoop(), () => 1_500, 1_500)
  expect(taskStatus(loop)).toBe('funding')
  expect(taskFundingDueAt(loop)).toBe(1_500)

  // Funding to paused: a step late by exactly the threshold pauses the task, 1 ms less does not.
  expect(pauseLateTaskFunding(loop, 1_500 + PAUSE - 1, PAUSE)).toBe(loop)
  const paused = pauseLateTaskFunding(loop, 1_500 + PAUSE, PAUSE)
  expect(paused.pause).toEqual({ since: 1_500 + PAUSE, missedAt: 1_500 })
  expect(taskStatus(paused)).toBe('paused')
  expect(parseTaskFundingLoop(structuredClone(paused))).toEqual(paused)
  // A later threshold never lifts a pause; only the user's choice does.
  expect(pauseLateTaskFunding(paused, 1_500 + 2 * PAUSE, 60 * 60_000)).toBe(paused)
  // A paused task sends no swap.
  expect(() => recordTaskPendingTransaction(paused, 0, trade('paused', 400_000), 400_000)).toThrow(
    'cannot send'
  )
  // Funding the wallet holds back for the gap between task addresses is not late.
  const held = deferTaskFunding(deferTaskFunding(loop, 0, 200_000, 2_000), 1, 200_000, 2_000)
  expect(taskFundingDueAt(held)).toBe(200_000)
  expect(pauseLateTaskFunding(held, 200_000 + PAUSE - 1, PAUSE)).toBe(held)

  // Paused to funding: Continue gives each planned delivery a time from now and clears the pause.
  expect(() => resumeTaskFunding(paused, () => 399_999, 400_000)).toThrow('window')
  const resumed = resumeTaskFunding(paused, () => 400_000, 400_000)
  expect(resumed.pause).toBeUndefined()
  expect(resumed.legs.map(leg => leg.deliveries[0].releaseAt)).toEqual([400_000, 400_000])
  expect(taskStatus(resumed)).toBe('funding')
  expect(() => resumeTaskFunding(resumed, () => 400_000, 400_000)).toThrow('not paused')
  expect(
    recordTaskPendingTransaction(resumed, 0, trade('resumed', 400_000), 400_000).legs[0].pending
  ).toMatchObject({ kind: 'trade' })

  // Ready: every delivery arrived or stayed in Shield, so nothing is scheduled to run late.
  const funded = fundedLoop()
  expect(taskStatus(funded)).toBe('ready')
  expect(taskFundingDueAt(funded)).toBeNull()

  // Funding, ready or paused to ending: funding still in Shield is cancelled, funding in flight
  // is kept, and the task sends no swap.
  const sending = updateTaskDelivery(
    resumed,
    0,
    'principal',
    delivery => openTaskDeliveryAttempt(delivery, 'plan:0', 400_000),
    400_000
  )
  const ending = requestTaskFundingEnd(sending, 410_000)
  expect(ending.endRequestedAt).toBe(410_000)
  expect(ending.legs.map(leg => leg.deliveries[0].state)).toEqual(['submitted', 'cancelled'])
  expect(taskStatus(ending)).toBe('ending')
  expect(taskFundingDueAt(ending)).toBeNull()
  expect(requestTaskFundingEnd(ending, 420_000)).toBe(ending)
  expect(() => recordTaskPendingTransaction(ending, 1, trade('ending', 420_000), 420_000)).toThrow(
    'cannot send'
  )
  const endedPaused = requestTaskFundingEnd(paused, 410_000)
  expect([taskStatus(endedPaused), endedPaused.pause]).toEqual(['ending', undefined])
  expect(taskStatus(requestTaskFundingEnd(funded, 50_000))).toBe('ending')
  // Funding that fails while the task ends falls back to planned; ending again cancels it.
  let settled = updateTaskDelivery(
    ending,
    0,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(delivery, { outcome: 'failed', failureStatus: 'EXPIRED' }, 430_000),
    430_000
  )
  expect(settled.legs[0].deliveries[0].state).toBe('planned')
  settled = requestTaskFundingEnd(settled, 440_000)
  expect(settled.legs[0].deliveries[0]).toMatchObject({ state: 'cancelled', attempts: [{}] })
  expect(settled.endRequestedAt).toBe(410_000)
  expect(parseTaskFundingLoop(structuredClone(settled))).toEqual(settled)

  // Ending to returning, once nothing is in flight.
  expect(() => startTaskFundingUnwind(ending, 450_000)).toThrow('in flight')
  const returning = startTaskFundingUnwind(settled, 450_000)
  expect(taskStatus(returning)).toBe('returning')
  // A return never pauses, however late a task address starts it.
  const lateReturn = deferTaskUnwind(returning, 0, 460_000, 450_000)
  expect(pauseLateTaskFunding(lateReturn, 460_000 + 10 * PAUSE, PAUSE)).toBe(lateReturn)

  // Returning to blocked and back, then done.
  const blocked = transitionTaskUnwind(returning, 0, 'blocked', 460_000, 'dust')
  expect(taskStatus(blocked)).toBe('blocked')
  expect(taskStatus(transitionTaskUnwind(blocked, 0, 'active', 470_000))).toBe('returning')
  let closing = startTaskFundingUnwind(funded, 50_000)
  for (const leg of closing.legs) {
    closing = transitionTaskUnwind(closing, leg.legIndex, 'swept', 60_000)
    closing = transitionTaskUnwind(closing, leg.legIndex, 'retired', 60_000)
  }
  expect(taskStatus(closeTaskFundingLoop(closing, 70_000))).toBe('done')

  // Stored facts that contradict each other do not load.
  const contradictions = [
    { ...structuredClone(paused), endRequestedAt: 410_000 },
    { ...structuredClone(returning), pause: { since: 1, missedAt: 1 } },
    { ...structuredClone(reviewLoop()), endRequestedAt: 1_000 }
  ]
  for (const stored of contradictions) {
    expect(() => parseTaskFundingLoop(stored)).toThrow('pause or end')
  }
  // A delivery that failed twice came back to Shield; it is refunded, not cancelled.
  const twice = structuredClone(settled)
  twice.legs[0].deliveries[0].attempts.push({ ...twice.legs[0].deliveries[0].attempts[0] })
  expect(() => parseTaskFundingLoop(twice)).toThrow('state does not match')
})

test('one task address returns to Shield while the others keep trading', () => {
  const trade = label => ({
    kind: 'trade',
    signature: signature(label),
    signedTransaction: 'AQ==',
    lastValidBlockHeight: 100,
    sentAt: 60_000,
    feeLamports: '5000'
  })
  const confirmed = (kind, label, at) => ({
    kind,
    signature: signature(label),
    outcome: 'confirmed',
    feeLamports: '5000',
    at
  })
  const funded = fundedLoop(['137000001', '149999999', '121000003'])
  let loop = startTaskFundingUnwind(funded, 50_000, new Map(), [1])
  expect(loop.stage).toBe('funding')
  expect(loop.legs.map(leg => leg.unwind.state)).toEqual(['idle', 'active', 'idle'])
  expect(taskStatus(loop)).toBe('ready')
  expect(parseTaskFundingLoop(structuredClone(loop))).toEqual(loop)
  // The returning address trades no more; the others still do.
  expect(() => recordTaskPendingTransaction(loop, 1, trade('t1'), 60_000)).toThrow('cannot send')
  loop = recordTaskPendingTransaction(loop, 0, trade('t0'), 60_000)
  expect(() => startTaskFundingUnwind(loop, 61_000, new Map(), [0])).toThrow('in flight')
  expect(() => startTaskFundingUnwind(loop, 61_000, new Map(), [1])).toThrow('already returning')
  loop = resolveTaskPendingTransaction(loop, 0, confirmed('trade', 't0', 62_000), 62_000)

  // Address 1 sweeps to Shield and retires while the task is still trading.
  loop = recordTaskPendingTransaction(
    loop,
    1,
    {
      kind: 'sweep',
      signature: signature('sweep:1'),
      signedTransaction: 'AQ==',
      lastValidBlockHeight: 100,
      sentAt: 63_000,
      feeLamports: '5000',
      amountRaw: '148990000',
      depositId: 'deposit:1'
    },
    63_000
  )
  loop = resolveTaskPendingTransaction(loop, 1, confirmed('sweep', 'sweep:1', 64_000), 64_000)
  loop = settleTaskSweepDeposit(
    loop,
    1,
    { depositId: 'deposit:1', outcome: 'settled', settledOutputRaw: '148960000' },
    65_000
  )
  loop = transitionTaskUnwind(loop, 1, 'retired', 66_000)
  expect(loop.stage).toBe('funding')

  // Returning the rest keeps address 1's return as it was, and the task returns as a whole.
  const rest = startTaskFundingUnwind(loop, 70_000)
  expect(rest.stage).toBe('unwinding')
  expect(rest.unwindStartedAt).toBe(70_000)
  expect(rest.legs[1]).toEqual(loop.legs[1])
  expect(rest.legs.map(leg => leg.unwind.state)).toEqual(['active', 'retired', 'active'])
  let closing = rest
  for (const legIndex of [0, 2]) {
    closing = transitionTaskUnwind(closing, legIndex, 'swept', 80_000)
    closing = transitionTaskUnwind(closing, legIndex, 'retired', 80_000)
  }
  expect(closeTaskFundingLoop(closing, 90_000).stage).toBe('closed')

  // An address whose funding has not left Shield is dropped: the funding is cancelled and the
  // address returns empty, while the others are still funded.
  const approved = approveTaskFundingLoop(reviewLoop(), () => 1_500, 1_500)
  const dropped = startTaskFundingUnwind(approved, 2_000, new Map(), [1])
  expect(dropped.legs.map(leg => [leg.deliveries[0].state, leg.unwind.state])).toEqual([
    ['planned', 'idle'],
    ['cancelled', 'active']
  ])
  expect(taskStatus(dropped)).toBe('funding')
  // Funding on its way keeps an address from returning.
  const sending = updateTaskDelivery(
    approved,
    0,
    'principal',
    delivery => openTaskDeliveryAttempt(delivery, 'plan:sending', 2_000),
    2_000
  )
  expect(() => startTaskFundingUnwind(sending, 2_100, new Map(), [0])).toThrow('in flight')
  // Returning the last address left moves even a paused task to returning.
  const paused = pauseLateTaskFunding(dropped, 2_000 + 10 * 60_000, 5 * 60_000)
  expect(taskStatus(paused)).toBe('paused')
  const all = startTaskFundingUnwind(paused, 700_000, new Map(), [0])
  expect([all.stage, all.pause]).toEqual(['unwinding', undefined])

  // A stored address returning before its funding settled, or a returning task with an address
  // left out, does not load.
  const early = structuredClone(sending)
  early.legs[0].unwind = { state: 'active', deposits: [] }
  const leftOut = structuredClone(rest)
  leftOut.legs[0].unwind = { state: 'idle', deposits: [] }
  for (const stored of [early, leftOut]) {
    expect(() => parseTaskFundingLoop(stored)).toThrow('unwind early')
  }
})

test('task funding requires an explicit decimal slippage before creating a review', () => {
  const form = { ...DEFAULT_TASK_FUNDING_FORM, total: '1' }
  const translate = key => key
  for (const slippagePercent of ['', '0x1', '1e-2']) {
    assert.deepEqual(buildTaskFundingRequest({ ...form, slippagePercent }, translate), {
      error: 'tasks.slippageRange'
    })
  }
  const zero = buildTaskFundingRequest({ ...form, slippagePercent: '0' }, translate)
  assert.equal(zero.request?.slippageBps, 0)
  const fractional = buildTaskFundingRequest({ ...form, slippagePercent: '0.125' }, translate)
  assert.equal(fractional.request?.slippageBps, 13)
})

test('task funding splits stay within the spread, distinct and never round', () => {
  for (const [totalRaw, count, decimals] of [
    ['1500000000', 10, 9],
    ['1000000000', 2, 9],
    ['250000000', 1, 9],
    ['25000000', 5, 6]
  ]) {
    for (let seed = 0; seed < 40; seed += 1) {
      const split = splitTaskFundingAmount({
        totalRaw,
        count,
        decimals,
        randomBytes: seededBytes(`${totalRaw}:${count}:${seed}`)
      })
      const amounts = split.amounts.map(BigInt)
      const total = BigInt(totalRaw)
      const unit = 10n ** BigInt(Math.max(1, decimals - 4))
      expect(amounts).toHaveLength(count)
      expect(new Set(split.amounts).size).toBe(count)
      expect(findUnsafeTaskFundingAmounts(split.amounts, decimals)).toEqual([])
      expect(amounts.reduce((sum, amount) => sum + amount, 0n).toString()).toBe(split.totalRaw)
      // Removing round tails only ever lowers the total, by less than one unit per leg.
      expect(BigInt(split.totalRaw) <= total).toBe(true)
      expect(total - BigInt(split.totalRaw) < unit * BigInt(count)).toBe(true)
      const mean = total / BigInt(count)
      for (const amount of amounts) {
        expect(amount * 100n >= mean * 85n - 100n * unit).toBe(true)
        expect(amount * 100n <= mean * 115n + 100n).toBe(true)
      }
    }
  }
  // A single leg funded with a hand-typed total still loses its round tail.
  expect(isRoundTaskFundingAmount('250000000', 9)).toBe(true)
  expect(findUnsafeTaskFundingAmounts(['2500000001', '2500000001', '1200000000'], 9)).toEqual([
    1, 2
  ])
  expect(() => splitTaskFundingAmount({ totalRaw: '900000', count: 10, decimals: 9 })).toThrow(
    'too small'
  )
  expect(() => splitTaskFundingAmount({ totalRaw: '1000', count: 11, decimals: 9 })).toThrow()
})

test('spread deliveries stay inside the window and leave at least the step gap apart', () => {
  let seed = 7
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
  const closest = offsets => {
    const sorted = [...offsets].sort((a, b) => a - b)
    return Math.min(...sorted.slice(1).map((value, index) => value - sorted[index]))
  }
  for (let run = 0; run < 200; run += 1) {
    const two = spreadReleaseOffsets(2, 10 * 60_000, random)
    expect(two).toHaveLength(2)
    expect(Math.min(...two)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...two)).toBeLessThanOrEqual(10 * 60_000)
    expect(closest(two)).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
    // Ten deliveries in a 5 minute window cannot be that far apart; they spread evenly instead.
    const crowded = spreadReleaseOffsets(10, 5 * 60_000, random)
    expect(Math.max(...crowded)).toBeLessThanOrEqual(5 * 60_000)
    expect(closest(crowded)).toBeGreaterThanOrEqual(Math.floor((5 * 60_000) / 9))
  }
  expect(spreadReleaseOffsets(1, 60_000, () => 0.5)).toEqual([30_000])
  expect(spreadReleaseOffsets(0, 60_000, random)).toEqual([])
})

test('a delivery retries only after its attempt settles as failed and never regresses', () => {
  let loop = reviewLoop()
  // Nothing leaves Shield before the user approves the review.
  expect(() =>
    updateTaskDelivery(
      loop,
      0,
      'principal',
      delivery => openTaskDeliveryAttempt(delivery, 'plan:early', 1_000),
      1_000
    )
  ).toThrow('sent funds before approval')
  expect(() => approveTaskFundingLoop(loop, () => 2_000, 2_000)).toThrow('expired')
  expect(() => approveTaskFundingLoop(loop, () => 1_600, 1_500)).toThrow('window')
  loop = approveTaskFundingLoop(loop, () => 1_500, 1_500)

  const open = delivery => openTaskDeliveryAttempt(delivery, 'plan:first', 1_500)
  loop = updateTaskDelivery(loop, 0, 'principal', open, 1_500)
  // A second attempt cannot start while the first may still settle.
  expect(() =>
    updateTaskDelivery(
      loop,
      0,
      'principal',
      delivery => openTaskDeliveryAttempt(delivery, 'plan:second', 1_600),
      1_600
    )
  ).toThrow('in flight')

  loop = updateTaskDelivery(
    loop,
    0,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(delivery, { outcome: 'failed', failureStatus: 'EXPIRED' }, 1_700),
    1_700
  )
  expect(loop.legs[0].deliveries[0].state).toBe('planned')
  loop = updateTaskDelivery(
    loop,
    0,
    'principal',
    delivery => openTaskDeliveryAttempt(delivery, 'plan:second', 1_800),
    1_800
  )
  loop = updateTaskDelivery(
    loop,
    0,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(delivery, { outcome: 'failed', failureStatus: 'REFUNDED' }, 1_900),
    1_900
  )
  // Out of attempts: the funds stay in Shield and the delivery is terminal.
  expect(loop.legs[0].deliveries[0].state).toBe('refunded')
  expect(() =>
    updateTaskDelivery(
      loop,
      0,
      'principal',
      delivery => openTaskDeliveryAttempt(delivery, 'plan:third', 2_000),
      2_000
    )
  ).toThrow()

  loop = updateTaskDelivery(
    loop,
    1,
    'principal',
    delivery => openTaskDeliveryAttempt(delivery, 'plan:other', 1_500),
    1_500
  )
  loop = updateTaskDelivery(
    loop,
    1,
    'principal',
    delivery => markTaskDeliverySubmitted(delivery, 1_550),
    1_550
  )
  loop = updateTaskDelivery(
    loop,
    1,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(
        delivery,
        {
          outcome: 'arrived',
          transactionHash: signature('arrival'),
          receivedRaw: '149997999',
          arrivedAt: 31_550
        },
        40_000
      ),
    40_000
  )
  expect(loop.legs[1].deliveries[0].state).toBe('arrived')
  expect(() =>
    updateTaskDelivery(
      loop,
      1,
      'principal',
      delivery =>
        settleTaskDeliveryAttempt(delivery, { outcome: 'failed', failureStatus: 'FAILED' }, 41_000),
      41_000
    )
  ).toThrow('no attempt to settle')

  // Stored state that claims a terminal outcome without its evidence does not load.
  const stored = structuredClone(loop)
  stored.legs[1].deliveries[0].attempts[0].outcome = undefined
  expect(() => parseTaskFundingLoop(stored)).toThrow()
  expect(summarizeTaskFundingLatency(loop)).toEqual({
    arrivals: 1,
    p50Ms: 30_000,
    p95Ms: 30_000,
    maxMs: 30_000
  })
})

test('unwinding closes every token account before the sweep empties the leg', () => {
  const tokenAccount = (label, overrides = {}) => ({
    address: address(label),
    mint: address(`${label}:mint`),
    program: 'legacy',
    amountRaw: '0',
    decimals: 6,
    isNative: false,
    state: 'initialized',
    ...overrides
  })
  const funded = tokenAccount('usdc', { amountRaw: '1500000' })
  expect(
    planTaskUnwindAction({
      lamports: '90000000',
      tokenAccounts: [tokenAccount('empty'), funded],
      sweepFeeLamports: '5050'
    })
  ).toEqual({ kind: 'swap-back', account: funded })
  // Wrapped SOL unwraps on close, so it closes with the empty accounts instead of being swapped.
  const wrapped = tokenAccount('wsol', { amountRaw: '2000000', isNative: true })
  const closing = planTaskUnwindAction({
    lamports: '90000000',
    tokenAccounts: [wrapped, tokenAccount('empty')],
    sweepFeeLamports: '5050'
  })
  expect(closing.kind).toBe('close')
  expect(closing.accounts).toHaveLength(2)
  expect(
    planTaskUnwindAction({
      lamports: '90000000',
      tokenAccounts: [tokenAccount('frozen', { state: 'frozen' })],
      sweepFeeLamports: '5050'
    })
  ).toEqual({ kind: 'blocked', reason: 'token-account-locked' })
  // The sweep sends the balance minus the exact fee, so the leg ends at zero lamports.
  expect(
    planTaskUnwindAction({ lamports: '90000000', tokenAccounts: [], sweepFeeLamports: '5050' })
  ).toEqual({ kind: 'sweep', lamports: '89994950' })
  expect(
    planTaskUnwindAction({ lamports: '5050', tokenAccounts: [], sweepFeeLamports: '5050' })
  ).toEqual({ kind: 'blocked', reason: 'dust' })
  expect(
    planTaskUnwindAction({ lamports: '0', tokenAccounts: [], sweepFeeLamports: '5050' })
  ).toEqual({ kind: 'empty' })
})

test('a sweep settles before retirement and a refunded sweep goes out again within its cap', () => {
  let loop = fundedLoop()
  const pending = (label, overrides = {}) => ({
    kind: 'sweep',
    signature: signature(label),
    signedTransaction: 'AQ==',
    lastValidBlockHeight: 100,
    sentAt: 50_000,
    feeLamports: '5050',
    amountRaw: '136994950',
    depositId: `deposit:${label}`,
    ...overrides
  })
  // Sweeps only happen while unwinding, and unwinding waits for every delivery.
  expect(() => recordTaskPendingTransaction(loop, 0, pending('early'), 50_000)).toThrow(
    'cannot send'
  )
  loop = startTaskFundingUnwind(loop, 50_000)
  loop = recordTaskPendingTransaction(loop, 0, pending('first'), 50_000)
  expect(() => recordTaskPendingTransaction(loop, 0, pending('second'), 50_001)).toThrow(
    'in flight'
  )
  expect(() => transitionTaskUnwind(loop, 0, 'swept', 50_002)).toThrow()

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const label = `sweep:${attempt}`
    if (attempt > 0) loop = recordTaskPendingTransaction(loop, 0, pending(label), 60_000 + attempt)
    const sent = attempt === 0 ? pending('first') : pending(label)
    loop = resolveTaskPendingTransaction(
      loop,
      0,
      {
        kind: 'sweep',
        signature: sent.signature,
        outcome: 'confirmed',
        feeLamports: '5050',
        at: 61_000 + attempt
      },
      61_000 + attempt
    )
    expect(loop.legs[0].unwind.state).toBe('depositing')
    // A leg waiting on its deposit cannot be retired or swept again.
    expect(() => transitionTaskUnwind(loop, 0, 'swept', 61_500)).toThrow()
    loop = settleTaskSweepDeposit(
      loop,
      0,
      { depositId: sent.depositId, outcome: 'refunded' },
      62_000 + attempt
    )
  }
  expect(loop.legs[0].unwind).toMatchObject({
    state: 'blocked',
    blockedReason: 'refunded-repeatedly'
  })
  expect(() => transitionTaskUnwind(loop, 0, 'active', 70_000)).toThrow()

  // A leg whose last deposit was refunded is still owed funds and cannot be marked swept.
  loop = recordTaskPendingTransaction(loop, 1, pending('other'), 63_000)
  loop = resolveTaskPendingTransaction(
    loop,
    1,
    {
      kind: 'sweep',
      signature: pending('other').signature,
      outcome: 'failed',
      feeLamports: '5050',
      at: 63_100
    },
    63_100
  )
  expect(loop.legs[1].unwind.state).toBe('active')
  loop = recordTaskPendingTransaction(
    loop,
    1,
    pending('settles', { amountRaw: '148990000' }),
    63_200
  )
  loop = resolveTaskPendingTransaction(
    loop,
    1,
    {
      kind: 'sweep',
      signature: pending('settles').signature,
      outcome: 'confirmed',
      feeLamports: '5050',
      at: 63_300
    },
    63_300
  )
  loop = settleTaskSweepDeposit(
    loop,
    1,
    { depositId: 'deposit:settles', outcome: 'settled', settledOutputRaw: '148960000' },
    63_400
  )
  loop = transitionTaskUnwind(loop, 1, 'retired', 63_500)
  expect(loop.legs[1].unwind.state).toBe('retired')
  expect(() => closeTaskFundingLoop(loop, 63_600)).toThrow('live legs')
})

test('a return step goes out only a gap after the other task addresses landed the same step', () => {
  let loop = startTaskFundingUnwind(fundedLoop(['137000001', '149999999', '121000003']), 50_000)
  const sweep = (label, sentAt) => ({
    kind: 'sweep',
    signature: signature(label),
    signedTransaction: 'AQ==',
    lastValidBlockHeight: 100,
    sentAt,
    feeLamports: '5000',
    amountRaw: '136990000',
    depositId: `deposit:${label}`
  })
  const settled = (label, outcome, at) => ({
    kind: 'sweep',
    signature: signature(label),
    outcome,
    feeLamports: outcome === 'expired' ? '0' : '5000',
    at
  })
  expect(taskStepOpensAt(loop, 0, 'send')).toBe(0)

  // Nobody knows when a sweep in flight lands, so the other legs wait; its own leg does not.
  loop = recordTaskPendingTransaction(loop, 1, sweep('gap:1', 60_000), 60_000)
  expect(taskStepOpensAt(loop, 0, 'send')).toBeNull()
  expect(taskStepOpensAt(loop, 2, 'send')).toBeNull()
  expect(taskStepOpensAt(loop, 1, 'send')).toBe(0)
  // A sweep in flight holds back no swap.
  expect(taskStepOpensAt(loop, 0, 'swap')).toBe(0)

  // A landed sweep counts from when the wallet saw it settle, which is after its block time.
  loop = resolveTaskPendingTransaction(loop, 1, settled('gap:1', 'confirmed', 75_000), 75_000)
  expect(taskStepOpensAt(loop, 0, 'send')).toBe(75_000 + TASK_STEP_GAP_MIN_MS)
  expect(TASK_STEP_GAP_MIN_MS).toBeGreaterThanOrEqual(90_000)
  expect(TASK_STEP_GAP_MAX_MS).toBeGreaterThan(TASK_STEP_GAP_MIN_MS)
  // An expired sweep never landed and a failed one moved nothing, so neither holds anyone back.
  loop = recordTaskPendingTransaction(loop, 2, sweep('gap:2', 80_000), 80_000)
  loop = resolveTaskPendingTransaction(loop, 2, settled('gap:2', 'expired', 300_000), 300_000)
  loop = recordTaskPendingTransaction(loop, 2, sweep('gap:3', 300_000), 300_000)
  loop = resolveTaskPendingTransaction(loop, 2, settled('gap:3', 'failed', 310_000), 310_000)
  expect(taskStepOpensAt(loop, 0, 'send')).toBe(75_000 + TASK_STEP_GAP_MIN_MS)

  expect(taskStep('solana', 'sweep')).toBe('send')
  expect(taskStep('evm', 'sweep')).toBe('send')
  for (const kind of ['approve', 'trade', 'swap-back']) {
    expect(taskStep('evm', kind)).toBe('swap')
  }
  // On Solana a funded leg's swaps compare whichever way they go; during the return a swap back
  // to SOL or a close sends no SOL out of the leg, so only sweeps compare.
  for (const kind of ['trade', 'work-swap']) {
    expect(taskStep('solana', kind)).toBe('swap')
  }
  for (const kind of ['swap-back', 'close']) {
    expect(taskStep('solana', kind)).toBeNull()
  }

  // A leg that comes too early waits like a late start; the wait is stored with the loop.
  const deferred = deferTaskUnwind(loop, 0, 400_000, 320_000)
  expect(deferred.legs[0].unwindAfter).toBe(400_000)
  expect(parseTaskFundingLoop(structuredClone(deferred))).toEqual(deferred)
  expect(() => deferTaskUnwind(loop, 0, 320_000, 320_000)).toThrow('later time')
  // Only an active leg with nothing in flight can wait.
  expect(loop.legs[1].unwind.state).toBe('depositing')
  expect(() => deferTaskUnwind(loop, 1, 400_000, 320_000)).toThrow('cannot wait')
  const busy = recordTaskPendingTransaction(loop, 2, sweep('gap:4', 320_000), 320_000)
  expect(() => deferTaskUnwind(busy, 2, 400_000, 320_000)).toThrow('cannot wait')
})

test("a leg's spread funding leaves only a gap after the other legs' funding landed", () => {
  let loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      loopId: 'loop:funding-gap',
      scope: SCOPE,
      taskSequence: 7,
      solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      principal: SOL,
      gas: null,
      release: { mode: 'spread', windowMs: 10 * 60_000 },
      slippageBps: 50,
      reviewFingerprint: 'a'.repeat(64),
      reviewExpiresAt: 2_000,
      legs: ['137000001', '149999999', '121000003'].map((amountRaw, legIndex) => ({
        legIndex,
        address: address(`leg:${legIndex}`),
        deliveries: [
          {
            kind: 'principal',
            amountRaw,
            expectedOutputRaw: (BigInt(amountRaw) - 1_000n).toString(),
            minimumOutputRaw: (BigInt(amountRaw) - 2_000n).toString()
          }
        ]
      })),
      now: 1_000
    }),
    () => 1_100,
    1_100
  )
  const send = (current, legIndex, at) =>
    updateTaskDelivery(
      current,
      legIndex,
      'principal',
      delivery =>
        markTaskDeliverySubmitted(
          openTaskDeliveryAttempt(delivery, `plan:${legIndex}:${delivery.attempts.length}`, at),
          at
        ),
      at
    )
  expect(taskFundingOpensAt(loop, 0)).toBe(0)

  // Nobody knows when funding in flight lands, so the other legs wait; its own leg does not.
  loop = send(loop, 1, 2_000)
  expect(taskFundingOpensAt(loop, 0)).toBeNull()
  expect(taskFundingOpensAt(loop, 2)).toBeNull()
  expect(taskFundingOpensAt(loop, 1)).toBe(0)

  // An arrival counts from when the wallet saw it, which is after its block time.
  loop = updateTaskDelivery(
    loop,
    1,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(
        delivery,
        {
          outcome: 'arrived',
          transactionHash: signature('funding-gap:1'),
          receivedRaw: delivery.expectedOutputRaw,
          arrivedAt: 25_000
        },
        30_000
      ),
    30_000
  )
  expect(taskFundingOpensAt(loop, 0)).toBe(30_000 + TASK_STEP_GAP_MIN_MS)
  // A failed delivery brought nothing, so once it settles it holds nobody back.
  loop = send(loop, 2, 130_000)
  loop = updateTaskDelivery(
    loop,
    2,
    'principal',
    delivery =>
      settleTaskDeliveryAttempt(
        delivery,
        { outcome: 'failed', failureStatus: 'REFUNDED' },
        200_000
      ),
    200_000
  )
  expect(loop.legs[2].deliveries[0].state).toBe('planned')
  expect(taskFundingOpensAt(loop, 0)).toBe(30_000 + TASK_STEP_GAP_MIN_MS)

  // A leg that comes too early holds its funding, never sooner than planned, and the hold is
  // stored with the loop.
  const held = deferTaskFunding(loop, 0, 250_000, 210_000)
  expect(held.legs[0].deliveries[0].releaseAt).toBe(250_000)
  expect(deferTaskFunding(held, 0, 240_000, 230_000).legs[0].deliveries[0].releaseAt).toBe(250_000)
  expect(parseTaskFundingLoop(structuredClone(held))).toEqual(held)
  expect(() => deferTaskFunding(loop, 0, 210_000, 210_000)).toThrow('later time')
  // Only funding still to send can wait.
  expect(() => deferTaskFunding(loop, 1, 250_000, 210_000)).toThrow('no funding left')
})

test('work swaps wait their turn, and are dropped once made or when the return starts', () => {
  let loop = requestTaskWork(fundedLoop(['137000001', '149999999', '121000003']), 5_000, 50_000)
  expect(loop.legs.map(leg => leg.work)).toEqual(
    loop.legs.map(() => ({ after: 50_000, shareBps: 5_000 }))
  )
  expect(parseTaskFundingLoop(structuredClone(loop))).toEqual(loop)
  expect(() => requestTaskWork(loop, 50, 50_000)).toThrow('share is invalid')
  // Asking again keeps the requests already waiting.
  expect(requestTaskWork(loop, 2_500, 60_000).legs[0].work).toEqual({
    after: 50_000,
    shareBps: 5_000
  })

  const swap = (label, kind) => ({
    kind,
    signature: signature(label),
    signedTransaction: 'AQ==',
    lastValidBlockHeight: 100,
    sentAt: 60_000,
    feeLamports: '5000',
    amountRaw: '68000000'
  })
  const confirmed = (label, kind, at) => ({
    kind,
    signature: signature(label),
    outcome: 'confirmed',
    feeLamports: '5000',
    at
  })
  // A swap that goes out stops waiting; while it is in flight the other legs' swaps wait.
  loop = recordTaskPendingTransaction(loop, 1, swap('work:1', 'work-swap'), 60_000)
  expect(loop.legs[1].work).toBeUndefined()
  expect(taskStepOpensAt(loop, 0, 'swap')).toBeNull()
  expect(taskStepOpensAt(loop, 0, 'send')).toBe(0)
  // Once it lands, they wait the gap from when the wallet saw it.
  loop = resolveTaskPendingTransaction(loop, 1, confirmed('work:1', 'work-swap', 65_000), 65_000)
  expect(loop.legs[1].worked).toBe(true)
  expect(taskStepOpensAt(loop, 0, 'swap')).toBe(65_000 + TASK_STEP_GAP_MIN_MS)
  // Asking again never asks a leg that already swapped.
  expect(requestTaskWork(cancelTaskWork(loop, 0, 70_000), 5_000, 70_000).legs[1].work).toBe(
    undefined
  )

  // A leg that comes too early waits, which only a leg with a swap to make can do.
  const deferred = deferTaskWork(loop, 0, 200_000, 70_000)
  expect(deferred.legs[0].work).toEqual({ after: 200_000, shareBps: 5_000 })
  expect(parseTaskFundingLoop(structuredClone(deferred))).toEqual(deferred)
  expect(() => deferTaskWork(loop, 0, 70_000, 70_000)).toThrow('later time')
  expect(() => deferTaskWork(loop, 1, 200_000, 70_000)).toThrow('cannot wait')

  // A trade the workbench made on a leg counts as its swap.
  let traded = recordTaskPendingTransaction(loop, 2, swap('trade:2', 'trade'), 70_000)
  expect(traded.legs[2].work).toEqual({ after: 50_000, shareBps: 5_000 })
  traded = resolveTaskPendingTransaction(traded, 2, confirmed('trade:2', 'trade', 80_000), 80_000)
  expect(traded.legs[2].work).toBeUndefined()

  // A swap that could not go out is dropped, and the return drops those still waiting.
  expect(cancelTaskWork(loop, 0, 70_000).legs[0].work).toBeUndefined()
  const returning = startTaskFundingUnwind(loop, 90_000)
  expect(returning.legs.every(leg => leg.work === undefined)).toBe(true)
  // A stored request outside funding, or for a swap already made, does not load.
  const request = { after: 1, shareBps: 5_000 }
  expect(() =>
    parseTaskFundingLoop({
      ...structuredClone(returning),
      legs: returning.legs.map(leg => (leg.worked ? leg : { ...leg, work: request }))
    })
  ).toThrow('outside funding')
  expect(() =>
    parseTaskFundingLoop({
      ...structuredClone(loop),
      legs: loop.legs.map(leg => ({ ...leg, work: request }))
    })
  ).toThrow('already made')
})

test('friction of a closed loop yields the smallest split that meets the target', () => {
  let loop = startTaskFundingUnwind(fundedLoop(), 50_000)
  const sweeps = [
    ['136990000', '136963000'],
    ['148990000', '148960000']
  ]
  for (const leg of loop.legs) {
    const [amountRaw, settledOutputRaw] = sweeps[leg.legIndex]
    const sent = signature(`final:${leg.legIndex}`)
    loop = recordTaskPendingTransaction(
      loop,
      leg.legIndex,
      {
        kind: 'sweep',
        signature: sent,
        signedTransaction: 'AQ==',
        lastValidBlockHeight: 100,
        sentAt: 60_000,
        feeLamports: '5050',
        amountRaw,
        depositId: `deposit:${leg.legIndex}`
      },
      60_000
    )
    loop = resolveTaskPendingTransaction(
      loop,
      leg.legIndex,
      { kind: 'sweep', signature: sent, outcome: 'confirmed', feeLamports: '5050', at: 61_000 },
      61_000
    )
    loop = settleTaskSweepDeposit(
      loop,
      leg.legIndex,
      { depositId: `deposit:${leg.legIndex}`, outcome: 'settled', settledOutputRaw },
      62_000
    )
    loop = transitionTaskUnwind(loop, leg.legIndex, 'retired', 62_500)
  }
  loop = closeTaskFundingLoop(loop, 63_000)
  const friction = computeTaskFundingFriction(loop)
  // 287000000 left Shield and 285923000 came back.
  expect(friction).toMatchObject({
    fundedRaw: '287000000',
    receivedRaw: '286998000',
    sweptRaw: '285980000',
    returnedRaw: '285923000',
    networkFeesRaw: '10100',
    roundTripLossRaw: '1077000',
    fixedPerLegRaw: '5050'
  })
  expect(friction.roundTripBps).toBeCloseTo(37.52, 2)
  expect(friction.oneWayBps).toBeCloseTo(18.76, 2)
  // (5050 + rate * A) / (2 * A) <= 0.60% with rate = (1077000 - 10100) / 287000000.
  const rate = (1_077_000 - 10_100) / 287_000_000
  const expected = 5_050 / (0.012 - rate)
  expect(Math.abs(Number(friction.minimumSplitRaw) - expected) <= 2).toBe(true)
})

function summarize(transactionBase64, feeLamports) {
  const transaction = VersionedTransaction.deserialize(Buffer.from(transactionBase64, 'base64'))
  const message = transaction.message
  const keys = message.staticAccountKeys.map(key => key.toBase58())
  const signers = message.header.numRequiredSignatures
  return {
    schema: 'solana.transaction.v1',
    fields: {
      feePayer: keys[0],
      requiredSigners: keys.slice(0, signers),
      simulationStatus: 'succeeded',
      feeLamports,
      instructions: message.compiledInstructions.map((instruction, index) => {
        const accounts = instruction.accountKeyIndexes.map(position => ({
          address: keys[position],
          signer: position < signers,
          writable: message.isAccountWritable(position),
          source: 'static'
        }))
        const programId = keys[instruction.programIdIndex]
        return {
          index,
          programId,
          accounts,
          interpretation: interpretSolanaInstruction(programId, accounts, instruction.data)
        }
      })
    }
  }
}

test('a leg key signs only the planned sweep or close and no swap that moves funds away', () => {
  const leg = address('leg:sign')
  const depositAddress = address('deposit')
  const blockhash = address('blockhash')
  const sweep = buildSolanaSweepTransaction({
    sender: leg,
    recipient: depositAddress,
    lamports: '89994980',
    recentBlockhash: blockhash
  })
  // The wallet's own decoding of the built sweep matches the plan, fee included.
  const expected = {
    kind: 'sweep',
    leg,
    recipient: depositAddress,
    lamports: '89994980',
    feeLamports: sweep.feeLamports
  }
  expect(sweep.feeLamports).toBe(solanaSweepFee())
  expect(() =>
    assertTaskLegTransaction(summarize(sweep.transactionBase64, sweep.feeLamports), expected)
  ).not.toThrow()
  for (const changed of [
    { ...expected, lamports: '89994979' },
    { ...expected, recipient: address('elsewhere') },
    { ...expected, feeLamports: '5000' }
  ]) {
    expect(() =>
      assertTaskLegTransaction(summarize(sweep.transactionBase64, sweep.feeLamports), changed)
    ).toThrow()
  }

  const accounts = [address('token:a'), address('token:b')]
  const close = buildSolanaCloseAccountsTransaction({
    owner: leg,
    accounts: accounts.map(account => ({ address: account, program: 'legacy' })),
    recentBlockhash: blockhash
  })
  const closeSummary = summarize(close.transactionBase64, close.feeLamports)
  expect(() =>
    assertTaskLegTransaction(closeSummary, { kind: 'close', leg, accounts })
  ).not.toThrow()
  expect(() =>
    assertTaskLegTransaction(closeSummary, { kind: 'close', leg, accounts: [accounts[0]] })
  ).toThrow()

  // A swap built elsewhere may not send SOL or token accounts away from the leg.
  const swap = buildSolanaSweepTransaction({
    sender: leg,
    recipient: address('fee-collector'),
    lamports: '1000',
    recentBlockhash: blockhash
  })
  expect(() =>
    assertTaskLegTransaction(summarize(swap.transactionBase64, swap.feeLamports), {
      kind: 'swap',
      leg,
      ownTokenAccounts: []
    })
  ).toThrow('moves funds')
  expect(() =>
    assertTaskLegTransaction(summarize(swap.transactionBase64, swap.feeLamports), {
      kind: 'swap',
      leg,
      ownTokenAccounts: [address('fee-collector')]
    })
  ).not.toThrow()
  // Another signer or a failed simulation stops every kind of transaction.
  const unsigned = summarize(close.transactionBase64, close.feeLamports)
  expect(() =>
    assertTaskLegTransaction(
      { ...unsigned, fields: { ...unsigned.fields, simulationStatus: 'failed' } },
      { kind: 'close', leg, accounts }
    )
  ).toThrow('simulation')
  expect(() =>
    assertTaskLegTransaction(
      { ...unsigned, fields: { ...unsigned.fields, requiredSigners: [leg, depositAddress] } },
      { kind: 'close', leg, accounts }
    )
  ).toThrow('alone')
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
      if (loops.has(loop.loopId)) throw new Error('exists')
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

function fakeTasks(legCount) {
  const task = {
    schemaVersion: 1,
    scope: SCOPE,
    taskSequence: 3,
    scene: 'generic',
    createdAt: 0,
    updatedAt: 0,
    legs: Array.from({ length: legCount }, (_, legIndex) => ({
      legIndex,
      family: 'solana',
      appId: taskPeaAppId(3, legIndex),
      address: address(`task-leg:${legIndex}`),
      state: 'active',
      stateChangedAt: 0
    }))
  }
  return {
    task,
    createTask: async () => task,
    listTasks: async () => [task],
    retireLegs: async (_scope, _sequence, legIndexes, isEmpty) => {
      for (const legIndex of legIndexes) {
        const leg = task.legs[legIndex]
        if (leg.state !== 'retired' && (await isEmpty(leg))) {
          task.legs[legIndex] = { ...leg, state: 'retired' }
        }
      }
      return task
    }
  }
}

function serviceHarness({
  shield = {},
  chain = {},
  signer,
  swap,
  now,
  scheduleTick,
  legCount = 2,
  // How late a step may run before its task pauses; the wallet's default.
  pauseAfterMs = 5 * 60_000
}) {
  const tasks = fakeTasks(legCount)
  const service = new TaskFundingLoopService({
    store: memoryLoopStore(),
    loadContext: async () => ({
      scope: SCOPE,
      solanaChainId: SOL.assetId.split('/')[0],
      families: ['solana']
    }),
    resolveAsset: kind => (kind === 'sol' ? SOL : kind === 'usdc' ? USDC : null),
    shield: {
      refreshBalances: async () => [{ tokenId: SOL.protocolAssetId, available: '1000000000000' }],
      ...shield
    },
    chain: {
      getBlockHeight: async () => 10,
      getLatestBlockhash: async () => ({
        blockhash: address('blockhash'),
        lastValidBlockHeight: 1_000
      }),
      broadcast: async () => '',
      ownTokenAccounts: () => [],
      ...chain
    },
    signer: signer ?? { sign: async () => assert.fail('nothing should be signed') },
    swap: swap ?? { quote: async () => assert.fail('no swap'), buildTransaction: async () => '' },
    tasks,
    scheduleTick: scheduleTick ?? (async () => {}),
    readPauseAfterMs: async () => pauseAfterMs,
    now: () => now.value,
    randomBytes: seededBytes('service')
  })
  return { service, tasks }
}

test('funding resumes an unconfirmed withdrawal and retries only after the first one failed', async () => {
  const now = { value: 1_000_000 }
  const plans = new Map()
  const prepared = []
  const blockedConfirms = new Set()
  const summaries = new Map()
  const plan = planId => [...plans.values()].find(item => item.planId === planId)
  const review = item => ({
    planId: item.planId,
    phase: item.phase,
    payloadFingerprint: item.approvalFingerprint,
    sourceAmountRaw: item.input.source.amountRaw,
    destinationAddress: item.input.externalRecipient,
    externalRecipient: item.input.externalRecipient,
    minimumOutputRaw: (BigInt(item.input.source.amountRaw) - 2_000n).toString()
  })
  const quotes = []
  const { service } = serviceHarness({
    now,
    shield: {
      preview: async input => ({
        amountOutRaw: (BigInt(input.source.amountRaw) - 1_000n).toString(),
        minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
        expiresAt: now.value + 600_000
      }),
      // Like the coordinator, a repeated key returns its live plan instead of a second one.
      prepare: async input => {
        prepared.push(input.dedupKey)
        const existing = plans.get(input.dedupKey)
        if (existing) return review(existing)
        const created = {
          planId: `plan:${input.dedupKey}`,
          phase: 'prepared',
          approvalFingerprint: 'f'.repeat(64),
          approvalExpiresAt: now.value + 600_000,
          source: input.source,
          destination: { ...input.destination, address: input.externalRecipient },
          externalRecipient: input.externalRecipient,
          minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
          input,
          withdraws: [{}]
        }
        plans.set(input.dedupKey, created)
        return review(created)
      },
      confirm: async planId => {
        if (blockedConfirms.delete(planId)) throw new Error('Wallet is locked')
        plan(planId).phase = 'processing'
        return plan(planId)
      },
      getPlan: async planId => plan(planId),
      cancel: async planId => {
        plan(planId).phase = 'cancelled'
      }
    },
    chain: {
      getTransactionSummary: async (signature, owner) =>
        summaries.get(`${signature}:${owner}`) ?? null
    },
    // Every swap build fails, so each work swap fails before signing.
    swap: {
      quote: async input => {
        quotes.push(input.sender)
        return { quoteHandle: `quote:${quotes.length}`, minAmountOut: '1', router: 'jupiter' }
      },
      buildTransaction: async () => {
        throw new Error('Jupiter returned no swap transaction')
      }
    }
  })

  const created = await service.createReview({
    legCount: 2,
    principal: 'sol',
    totalRaw: '300000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 50
  })
  const { loopId } = created.loop
  expect(prepared).toEqual([])
  blockedConfirms.add(`plan:${loopId}:1:principal:0`)
  await service.approve(loopId, created.loop.reviewFingerprint)
  await service.tick()
  // The interrupted confirmation resumes on the same Shield plan; nothing is prepared twice.
  await service.tick()
  expect(prepared).toEqual([`${loopId}:0:principal:0`, `${loopId}:1:principal:0`])
  let loop = (await service.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['submitted', 'submitted'])
  expect(loop.legs.every(leg => leg.deliveries[0].attempts[0].submittedAt !== undefined)).toBe(true)

  // A settled failure frees the delivery for exactly one more attempt under a new key.
  plan(`plan:${loopId}:0:principal:0`).phase = 'expired'
  now.value += 10_000
  await service.tick()
  await service.tick()
  expect(prepared.at(-1)).toBe(`${loopId}:0:principal:1`)
  expect(prepared.filter(key => key === `${loopId}:0:principal:0`)).toHaveLength(1)

  // A Shield success is not an arrival until the leg's own history shows the funds.
  const current = [`plan:${loopId}:0:principal:1`, `plan:${loopId}:1:principal:0`]
  current.forEach((planId, legIndex) => {
    plan(planId).phase = 'ready'
    plan(planId).withdraws = [{ transactionHash: signature(`delivery:${legIndex}`) }]
  })
  await service.tick()
  loop = (await service.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['submitted', 'submitted'])
  loop.legs.forEach(leg => {
    summaries.set(`${signature(`delivery:${leg.legIndex}`)}:${leg.address}`, {
      signature: signature(`delivery:${leg.legIndex}`),
      slot: 1,
      blockTime: Math.floor((now.value + 20_000) / 1_000),
      failed: false,
      feeRaw: '5000',
      nativeDeltaRaw: (BigInt(leg.deliveries[0].amountRaw) - 1_000n).toString(),
      tokenDeltas: []
    })
  })
  await service.tick()
  const view = await service.get(loopId)
  expect(view.loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['arrived', 'arrived'])
  expect(view.latency.arrivals).toBe(2)

  // Work swaps go out in the background. Each that fails before going out is named and stays on
  // screen across later passes; nothing reached the chain, so the next leg did not have to wait.
  const requested = await service.startWork(loopId, 5_000)
  expect(requested.loop.legs.map(leg => leg.work?.shareBps)).toEqual([5_000, 5_000])
  await service.tick()
  expect(quotes).toHaveLength(2)
  const failed = await service.get(loopId)
  expect(failed.notice).toMatch(/^Work swap failed\. Leg #\d: .*Leg #\d: /)
  expect(failed.notice).toContain('Leg #0: ')
  expect(failed.notice).toContain('Leg #1: ')
  // A swap that could not go out is not tried again until it is asked for again.
  expect(failed.loop.legs.every(leg => !leg.worked && leg.work === undefined)).toBe(true)
  await service.tick()
  expect(quotes).toHaveLength(2)
  expect((await service.get(loopId)).notice).toBe(failed.notice)
})

test('unwinding closes accounts, sweeps each leg to zero, resends a refunded sweep and retires', async () => {
  const now = { value: 2_000_000 }
  const balances = new Map()
  const tokens = new Map()
  const statuses = new Map()
  const summaries = new Map()
  const signed = []
  const deposits = new Map()
  const height = { value: 10 }
  let counter = 0
  const { service, tasks } = serviceHarness({
    now,
    shield: {
      createExternalDeposit: async input => {
        // SOL has no any-amount deposit address, so each sweep asks for its exact amount.
        assert.match(input.source.amountRaw, /^[1-9][0-9]*$/)
        const depositId = `deposit:${deposits.size}`
        const record = {
          depositId,
          depositAddress: address(depositId),
          amountRaw: input.source.amountRaw,
          quote: { quote: { minAmountIn: '1000000' } },
          refundAddress: input.refundAddress,
          phase: 'awaiting-payment'
        }
        deposits.set(depositId, record)
        return record
      },
      refreshExternalDeposit: async depositId => deposits.get(depositId)
    },
    chain: {
      getBalance: async owner => balances.get(owner) ?? '0',
      getTokenAccounts: async owner => tokens.get(owner) ?? [],
      getSignatureStatus: async sig => statuses.get(sig) ?? { status: 'unknown', contextSlot: 1 },
      getTransactionSummary: async (sig, owner) => summaries.get(`${sig}:${owner}`) ?? null,
      getBlockHeight: async () => height.value
    },
    // The real decoding of each built transaction must pass the pre-signing check.
    signer: {
      sign: async input => {
        const summary = summarize(input.transaction, feeOf(input.transaction))
        input.check(summary)
        const item = { ...input, summary, signature: signature(`signed:${counter++}`) }
        signed.push(item)
        return { signedTransaction: input.transaction, signature: item.signature }
      }
    }
  })
  // The network fee of a wallet-built transaction follows from its compute budget.
  function feeOf(transaction) {
    const units = summarize(transaction, '0').fields.instructions.find(
      item => item.interpretation.kind === 'compute-unit-limit'
    )
    return solanaTaskTransactionFee(
      Number(units.interpretation.units),
      SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS
    )
  }
  const land = (item, nativeDeltaRaw, { statusSeen = true } = {}) => {
    if (statusSeen) {
      statuses.set(item.signature, {
        status: 'confirmed',
        contextSlot: 2,
        slot: 2,
        confirmations: 1
      })
    }
    const fee = item.summary.fields.feeLamports
    summaries.set(`${item.signature}:${tasks.task.legs[0].address}`, {
      signature: item.signature,
      slot: 2,
      blockTime: 1,
      failed: false,
      feeRaw: fee,
      nativeDeltaRaw,
      tokenDeltas: []
    })
  }

  // Leg 0 holds SOL and one empty token account; leg 1 was never funded.
  const legAddress = tasks.task.legs[0].address
  const store = service.options.store
  let loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      loopId: 'loop:unwind',
      scope: SCOPE,
      taskSequence: 3,
      solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      principal: SOL,
      gas: null,
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 50,
      reviewFingerprint: 'b'.repeat(64),
      reviewExpiresAt: now.value + 60_000,
      legs: tasks.task.legs.map(leg => ({
        legIndex: leg.legIndex,
        address: leg.address,
        deliveries: [
          {
            kind: 'principal',
            amountRaw: '91000000',
            expectedOutputRaw: '90000000',
            minimumOutputRaw: '89000000'
          }
        ]
      })),
      now: now.value
    }),
    () => now.value,
    now.value
  )
  for (const leg of loop.legs) {
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      item => openTaskDeliveryAttempt(item, `plan:${leg.legIndex}`, now.value),
      now.value
    )
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      item =>
        leg.legIndex === 0
          ? settleTaskDeliveryAttempt(
              markTaskDeliverySubmitted(item, now.value),
              {
                outcome: 'arrived',
                transactionHash: signature('in'),
                receivedRaw: '90000000',
                arrivedAt: now.value
              },
              now.value
            )
          : settleTaskDeliveryAttempt(
              openTaskDeliveryAttempt(
                settleTaskDeliveryAttempt(
                  item,
                  { outcome: 'failed', failureStatus: 'EXPIRED' },
                  now.value
                ),
                'plan:retry',
                now.value
              ),
              { outcome: 'failed', failureStatus: 'EXPIRED' },
              now.value
            ),
      now.value
    )
  }
  await store.put(loop)
  balances.set(legAddress, '90000000')
  tokens.set(legAddress, [
    {
      address: address('ata'),
      mint: SOLANA_USDC_MINT,
      program: 'legacy',
      amountRaw: '0',
      decimals: 6,
      isNative: false,
      state: 'initialized'
    }
  ])

  await service.endTask('loop:unwind')
  expect(tasks.task.legs[1].state).toBe('retired')
  await service.tick()
  const close = signed.at(-1)
  expect(
    close.summary.fields.instructions.some(
      item => item.interpretation.kind === 'spl-token-close-account'
    )
  ).toBe(true)
  // Rent comes back on close; only then does the whole balance leave in one sweep.
  const closeFee = BigInt(close.summary.fields.feeLamports)
  balances.set(legAddress, (90_000_000n + 2_039_280n - closeFee).toString())
  tokens.set(legAddress, [])
  land(close, (2_039_280n - closeFee).toString())
  await service.tick()
  const sweep = signed.at(-1)
  const transfer = sweep.summary.fields.instructions.find(
    item => item.interpretation.kind === 'system-transfer'
  )
  expect(BigInt(transfer.interpretation.lamports) + BigInt(sweep.summary.fields.feeLamports)).toBe(
    BigInt(balances.get(legAddress))
  )
  expect(transfer.interpretation.to).toBe(deposits.get('deposit:0').depositAddress)

  // A lagging RPC node reports a block height past the sweep's window and no status for it, yet
  // the sweep landed. It must not expire early, and once the window has surely passed the
  // landed transaction counts as confirmed, so its Shield deposit is still followed.
  land(sweep, `-${balances.get(legAddress)}`, { statusSeen: false })
  balances.set(legAddress, '0')
  height.value = 5_000
  await service.tick()
  loop = await store.get('loop:unwind')
  expect(loop.legs[0].pending?.signature).toBe(sweep.signature)
  now.value += 2 * 60_000
  await service.tick()
  height.value = 10
  loop = await store.get('loop:unwind')
  expect(loop.legs[0].transactions.at(-1)).toMatchObject({
    kind: 'sweep',
    signature: sweep.signature,
    outcome: 'confirmed'
  })
  // The deposit service refunds the first sweep; the leg sweeps again once the SOL is back.
  expect(loop.legs[0].unwind.state).toBe('depositing')
  deposits.get('deposit:0').phase = 'refunded'
  await service.tick()
  balances.set(legAddress, '91990000')
  now.value += 6 * 60_000
  await service.tick()
  const resent = signed.at(-1)
  expect(resent).not.toBe(sweep)
  land(resent, '-91990000')
  balances.set(legAddress, '0')
  await service.tick()
  Object.assign(deposits.get('deposit:1'), { phase: 'ready', settledOutputRaw: '91900000' })
  await service.tick()
  await service.tick()
  await service.tick()
  loop = await store.get('loop:unwind')
  expect(loop.legs.map(leg => leg.unwind.state)).toEqual(['retired', 'retired'])
  expect(loop.stage).toBe('closed')
  expect(loop.legs[0].unwind.deposits.map(item => item.outcome)).toEqual(['refunded', 'settled'])
})

test('task addresses start their return one at a time, a few minutes apart', async () => {
  const now = { value: 5_000_000 }
  const read = []
  const wakes = []
  const { service, tasks } = serviceHarness({
    now,
    scheduleTick: async at => {
      wakes.push(at)
    },
    chain: {
      getBalance: async owner => {
        read.push(owner)
        return '0'
      },
      getTokenAccounts: async () => [],
      getSignatureStatuses: async () => new Map()
    }
  })
  let loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      loopId: 'loop:stagger',
      scope: SCOPE,
      taskSequence: 3,
      solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      principal: SOL,
      gas: null,
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 50,
      reviewFingerprint: 'c'.repeat(64),
      reviewExpiresAt: now.value + 60_000,
      legs: tasks.task.legs.map(leg => ({
        legIndex: leg.legIndex,
        address: leg.address,
        deliveries: [
          {
            kind: 'principal',
            amountRaw: '91000000',
            expectedOutputRaw: '90000000',
            minimumOutputRaw: '89000000'
          }
        ]
      })),
      now: now.value
    }),
    () => now.value,
    now.value
  )
  for (const leg of loop.legs) {
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      item =>
        settleTaskDeliveryAttempt(
          markTaskDeliverySubmitted(
            openTaskDeliveryAttempt(item, `plan:${leg.legIndex}`, now.value),
            now.value
          ),
          {
            outcome: 'arrived',
            transactionHash: signature(`in:${leg.legIndex}`),
            receivedRaw: '90000000',
            arrivedAt: now.value
          },
          now.value
        ),
      now.value
    )
  }
  await service.options.store.put(loop)

  const view = await service.endTask('loop:stagger')
  const started = view.loop ?? (await service.options.store.get('loop:stagger'))
  const after = started.legs.map(leg => leg.unwindAfter)
  // One leg starts now; the other waits between one and a half and three minutes.
  expect(after.filter(value => value === undefined)).toHaveLength(1)
  const later = after.find(value => value !== undefined)
  expect(later).toBeGreaterThanOrEqual(now.value + 90_000)
  expect(later).toBeLessThanOrEqual(now.value + 180_000)
  const first = tasks.task.legs[after.indexOf(undefined)].address
  const second = tasks.task.legs[after.indexOf(later)].address

  read.length = 0
  wakes.length = 0
  await service.tick()
  expect(read).toContain(first)
  expect(read).not.toContain(second)
  // The wallet wakes up again in time for the waiting leg.
  expect(Math.min(...wakes)).toBeLessThanOrEqual(later)

  read.length = 0
  now.value = later
  await service.tick()
  expect(read).toContain(second)
})

// A funding loop for the harness's task whose listed legs hold their funding; the others' funding is
// still on its way.
function fundedLoopFor(tasks, loopId, at, arrived = tasks.task.legs.map(leg => leg.legIndex)) {
  let loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      loopId,
      scope: SCOPE,
      taskSequence: 3,
      solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      principal: SOL,
      gas: null,
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 50,
      reviewFingerprint: 'd'.repeat(64),
      reviewExpiresAt: at + 60_000,
      legs: tasks.task.legs.map(leg => ({
        legIndex: leg.legIndex,
        address: leg.address,
        deliveries: [
          {
            kind: 'principal',
            amountRaw: '91000000',
            expectedOutputRaw: '90000000',
            minimumOutputRaw: '89000000'
          }
        ]
      })),
      now: at
    }),
    () => at,
    at
  )
  for (const leg of loop.legs) {
    loop = updateTaskDelivery(
      loop,
      leg.legIndex,
      'principal',
      item => {
        const sent = markTaskDeliverySubmitted(
          openTaskDeliveryAttempt(item, `plan:${leg.legIndex}`, at),
          at
        )
        return arrived.includes(leg.legIndex)
          ? settleTaskDeliveryAttempt(
              sent,
              {
                outcome: 'arrived',
                transactionHash: signature(`in:${loopId}:${leg.legIndex}`),
                receivedRaw: '90000000',
                arrivedAt: at
              },
              at
            )
          : sent
      },
      at
    )
  }
  return loop
}

// Every leg holds its funding and the return has begun with no start times, so every leg is due at
// once, as when the wallet stayed locked through all of their starts.
function unwindingLoopDueAtOnce(tasks, loopId, at) {
  return startTaskFundingUnwind(fundedLoopFor(tasks, loopId, at), at)
}

test('sweeps due together go out one at a time, each a random gap after the last one landed', async () => {
  const now = { value: 8_000_000 }
  const balances = new Map()
  const statuses = new Map()
  const summaries = new Map()
  const sweeps = []
  let deposits = 0
  const { service, tasks } = serviceHarness({
    now,
    legCount: 3,
    shield: {
      createExternalDeposit: async input => {
        const depositId = `deposit:${deposits++}`
        return {
          depositId,
          depositAddress: address(depositId),
          amountRaw: input.source.amountRaw,
          quote: { quote: { minAmountIn: '1000000' } },
          refundAddress: input.refundAddress,
          phase: 'awaiting-payment'
        }
      },
      refreshExternalDeposit: async depositId => ({ depositId, phase: 'awaiting-payment' })
    },
    chain: {
      getBalance: async owner => balances.get(owner) ?? '0',
      getTokenAccounts: async () => [],
      getSignatureStatus: async sig => statuses.get(sig) ?? { status: 'unknown', contextSlot: 1 },
      getTransactionSummary: async (sig, owner) => summaries.get(`${sig}:${owner}`) ?? null
    },
    signer: {
      sign: async input => {
        input.check(summarize(input.transaction, solanaSweepFee()))
        const leg = tasks.task.legs.find(item => item.appId === input.appId).address
        const sent = { leg, at: now.value, signature: signature(`gap-sweep:${sweeps.length}`) }
        sweeps.push(sent)
        return { signedTransaction: input.transaction, signature: sent.signature }
      }
    }
  })
  const store = service.options.store
  await store.put(unwindingLoopDueAtOnce(tasks, 'loop:gap', now.value))
  for (const leg of tasks.task.legs) balances.set(leg.address, '90000000')
  const inFlight = async () =>
    (await store.get('loop:gap')).legs.filter(leg => leg.pending?.kind === 'sweep').length
  // Lands a sweep and lets the loop see it, which is when it starts to count.
  const land = async sent => {
    statuses.set(sent.signature, { status: 'confirmed', contextSlot: 2, slot: 2, confirmations: 1 })
    summaries.set(`${sent.signature}:${sent.leg}`, {
      signature: sent.signature,
      slot: 2,
      blockTime: Math.floor(now.value / 1_000),
      failed: false,
      feeRaw: solanaSweepFee(),
      nativeDeltaRaw: '-90000000',
      tokenDeltas: []
    })
    balances.set(sent.leg, '0')
    await service.tick()
    sent.settledAt = now.value
  }

  // Every leg could sweep now; one does, and the others wait while it is in flight.
  await service.tick()
  expect(sweeps).toHaveLength(1)
  await service.tick()
  expect(sweeps).toHaveLength(1)
  expect(await inFlight()).toBe(1)

  // Once it lands, each other leg waits a random gap from it, shown as when it returns.
  now.value += 20_000
  await land(sweeps[0])
  const waiting = (await store.get('loop:gap')).legs.filter(leg => leg.address !== sweeps[0].leg)
  expect(waiting).toHaveLength(2)
  for (const leg of waiting) {
    expect(leg.unwindAfter).toBeGreaterThanOrEqual(sweeps[0].settledAt + TASK_STEP_GAP_MIN_MS)
    expect(leg.unwindAfter).toBeLessThan(sweeps[0].settledAt + TASK_STEP_GAP_MAX_MS)
  }

  for (let round = 0; sweeps.length < 3 && round < 10; round += 1) {
    const loop = await store.get('loop:gap')
    now.value = Math.min(
      ...loop.legs
        .filter(leg => leg.unwind.state === 'active' && !leg.pending)
        .map(leg => leg.unwindAfter)
    )
    const sent = sweeps.length
    await service.tick()
    expect(await inFlight()).toBeLessThanOrEqual(1)
    if (sweeps.length > sent) await land(sweeps.at(-1))
  }
  expect(sweeps).toHaveLength(3)
  expect(new Set(sweeps.map(item => item.leg)).size).toBe(3)
  // Each sweep left the gap, and less than the longest random gap, after the one before it landed,
  // so on chain they are more than a minute apart.
  for (let index = 1; index < sweeps.length; index += 1) {
    const gap = sweeps[index].at - sweeps[index - 1].settledAt
    expect(gap).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
    expect(gap).toBeLessThan(TASK_STEP_GAP_MAX_MS)
  }
})

test('a drilled delivery stays unsigned for the hold, then retries while Shield keeps its funds', async () => {
  const now = { value: 3_000_000 }
  const plans = new Map()
  const confirmed = []
  const cancelled = []
  let refuseCancel = false
  const { service } = serviceHarness({
    now,
    shield: {
      preview: async input => ({
        amountOutRaw: (BigInt(input.source.amountRaw) - 1_000n).toString(),
        minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
        expiresAt: now.value + 600_000
      }),
      prepare: async input => {
        const plan = plans.get(input.dedupKey) ?? {
          planId: `plan:${input.dedupKey}`,
          phase: 'prepared',
          approvalFingerprint: 'f'.repeat(64),
          approvalExpiresAt: now.value + 600_000,
          source: input.source,
          destination: { ...input.destination, address: input.externalRecipient },
          externalRecipient: input.externalRecipient,
          minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
          withdraws: [{}],
          input
        }
        plans.set(input.dedupKey, plan)
        return {
          planId: plan.planId,
          phase: plan.phase,
          payloadFingerprint: plan.approvalFingerprint,
          sourceAmountRaw: input.source.amountRaw,
          destinationAddress: input.externalRecipient,
          externalRecipient: input.externalRecipient,
          minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString()
        }
      },
      confirm: async planId => {
        confirmed.push(planId)
        const plan = [...plans.values()].find(item => item.planId === planId)
        plan.phase = 'processing'
        return plan
      },
      getPlan: async planId => [...plans.values()].find(item => item.planId === planId),
      cancel: async planId => {
        if (refuseCancel) {
          refuseCancel = false
          throw new Error('Confidential funding confirmation or cancellation is in progress')
        }
        cancelled.push(planId)
        ;[...plans.values()].find(item => item.planId === planId).phase = 'cancelled'
      }
    },
    chain: { getTransactionSummary: async () => null }
  })
  const { loop } = await service.createReview({
    legCount: 2,
    principal: 'sol',
    totalRaw: '300000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 50,
    drill: true
  })
  const drilled = `plan:${loop.loopId}:${loop.drill.legIndex}:principal:0`
  await service.approve(loop.loopId, loop.reviewFingerprint)
  await service.tick()
  now.value += 60_000
  await service.tick()
  // Held: prepared but never confirmed, so no signature exists while it waits.
  expect(confirmed).not.toContain(drilled)
  expect(confirmed).toHaveLength(1)
  // A plan Shield refuses to cancel may be mid-confirmation, so it is never replaced.
  now.value += 61_000
  refuseCancel = true
  await service.tick()
  expect(cancelled).toEqual([])
  expect(confirmed).toHaveLength(1)
  await service.tick()
  await service.tick()
  expect(cancelled).toEqual([drilled])
  expect(confirmed.at(-1)).toBe(`plan:${loop.loopId}:${loop.drill.legIndex}:principal:1`)
  const delivery = (await service.get(loop.loopId)).loop.legs[loop.drill.legIndex].deliveries[0]
  expect(
    delivery.attempts.map(attempt => attempt.failureStatus ?? attempt.outcome ?? 'open')
  ).toEqual(['DRILL_TIMEOUT', 'open'])
})

// A Shield that pays out like the deposit service: each confirmed withdrawal lands on its leg
// `takes(plan)` later, where the leg's own history shows it.
function fakeFundingShield(now, takes, summaries) {
  const plans = new Map()
  const find = planId => [...plans.values()].find(item => item.planId === planId)
  return {
    plans,
    shield: {
      preview: async input => ({
        amountOutRaw: (BigInt(input.source.amountRaw) - 1_000n).toString(),
        minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
        expiresAt: now.value + 600_000
      }),
      prepare: async input => {
        const plan = plans.get(input.dedupKey) ?? {
          planId: `plan:${input.dedupKey}`,
          phase: 'prepared',
          approvalFingerprint: 'f'.repeat(64),
          approvalExpiresAt: now.value + 600_000,
          source: input.source,
          destination: { ...input.destination, address: input.externalRecipient },
          externalRecipient: input.externalRecipient,
          minimumOutputRaw: (BigInt(input.source.amountRaw) - 2_000n).toString(),
          withdraws: [{}]
        }
        plans.set(input.dedupKey, plan)
        return {
          planId: plan.planId,
          phase: plan.phase,
          payloadFingerprint: plan.approvalFingerprint,
          sourceAmountRaw: plan.source.amountRaw,
          destinationAddress: plan.externalRecipient,
          externalRecipient: plan.externalRecipient,
          minimumOutputRaw: plan.minimumOutputRaw
        }
      },
      confirm: async planId => {
        const plan = find(planId)
        plan.phase = 'processing'
        plan.sentAt = now.value
        return plan
      },
      getPlan: async planId => {
        const plan = find(planId)
        const landedAt = plan.sentAt + takes(plan)
        if (plan.phase === 'processing' && now.value >= landedAt) {
          const hash = signature(`payout:${planId}`)
          plan.phase = 'ready'
          plan.withdraws = [{ transactionHash: hash }]
          summaries.set(`${hash}:${plan.externalRecipient}`, {
            signature: hash,
            slot: 1,
            blockTime: Math.floor(landedAt / 1_000),
            failed: false,
            feeRaw: '5000',
            nativeDeltaRaw: (BigInt(plan.source.amountRaw) - 1_000n).toString(),
            tokenDeltas: []
          })
        }
        return plan
      },
      cancel: async planId => {
        find(planId).phase = 'cancelled'
      }
    }
  }
}

test('spread funding due together leaves one task address at a time, each a gap after the last arrived', async () => {
  const now = { value: 6_000_000 }
  const wake = { at: 0 }
  const summaries = new Map()
  // The deposit service takes longer for some payouts than others, so release times alone would
  // not keep the arrivals apart.
  const { shield } = fakeFundingShield(
    now,
    plan => 20_000 + Number(BigInt(plan.source.amountRaw) % 4n) * 12_000,
    summaries
  )
  let locked = true
  const { service } = serviceHarness({
    now,
    legCount: 4,
    // Longer than the wallet stays locked, so the late funding runs instead of pausing the task.
    pauseAfterMs: 60 * 60_000,
    scheduleTick: async at => {
      wake.at = at
    },
    shield: {
      ...shield,
      // A locked wallet cannot sign, so every delivery that comes due meanwhile stays planned.
      prepare: async input => {
        if (locked) throw new Error('Unlock Noir Wallet to continue')
        return shield.prepare(input)
      }
    },
    chain: {
      getTransactionSummary: async (sig, owner) => summaries.get(`${sig}:${owner}`) ?? null
    }
  })
  const created = await service.createReview({
    legCount: 4,
    principal: 'sol',
    totalRaw: '400000000',
    release: { mode: 'spread', windowMs: 10 * 60_000 },
    slippageBps: 50
  })
  const { loopId } = created.loop
  const approved = await service.approve(loopId, created.loop.reviewFingerprint)
  // Each leg is planned inside the window, at least the gap from the others.
  const planned = approved.loop.legs
    .map(leg => leg.deliveries[0].releaseAt - approved.loop.approvedAt)
    .sort((left, right) => left - right)
  expect(planned.at(-1)).toBeLessThanOrEqual(10 * 60_000)
  for (let index = 1; index < planned.length; index += 1) {
    expect(planned[index] - planned[index - 1]).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
  }

  // The wallet stays locked through every release time, then opens with all four due at once.
  await service.tick()
  now.value += 11 * 60_000
  locked = false
  let loop = approved.loop
  for (let pass = 0; pass < 200; pass += 1) {
    await service.tick()
    loop = (await service.get(loopId)).loop
    // Never two task addresses' funding on its way at once.
    expect(
      loop.legs.filter(leg => leg.deliveries[0].state === 'submitted').length
    ).toBeLessThanOrEqual(1)
    if (loop.legs.every(leg => leg.deliveries[0].state === 'arrived')) break
    now.value = Math.max(wake.at, now.value + 1)
  }
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(Array(4).fill('arrived'))
  // The leg planned first goes first.
  const plannedFirst = approved.loop.legs.reduce((left, right) =>
    left.deliveries[0].releaseAt <= right.deliveries[0].releaseAt ? left : right
  )
  const attempts = loop.legs
    .map(leg => ({ legIndex: leg.legIndex, ...leg.deliveries[0].attempts[0] }))
    .sort((left, right) => left.submittedAt - right.submittedAt)
  expect(attempts[0].legIndex).toBe(plannedFirst.legIndex)
  for (let index = 1; index < attempts.length; index += 1) {
    // Each left Shield a random gap, within the range, after the wallet saw the one before arrive,
    const gap = attempts[index].submittedAt - attempts[index - 1].settledAt
    expect(gap).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
    expect(gap).toBeLessThan(TASK_STEP_GAP_MAX_MS)
    // so on chain each arrived well over a minute after the one before.
    expect(attempts[index].arrivedAt - attempts[index - 1].arrivedAt).toBeGreaterThanOrEqual(
      TASK_STEP_GAP_MIN_MS
    )
  }
})

test('a token principal and its fee SOL leave Shield together, each task address apart', async () => {
  const now = { value: 7_000_000 }
  const { shield } = fakeFundingShield(now, () => 20_000, new Map())
  const { service } = serviceHarness({
    now,
    legCount: 3,
    shield: {
      ...shield,
      refreshBalances: async () => [
        { tokenId: SOL.protocolAssetId, available: '1000000000000' },
        { tokenId: USDC.protocolAssetId, available: '1000000000000' }
      ]
    }
  })
  const created = await service.createReview({
    legCount: 3,
    principal: 'usdc',
    totalRaw: '30000000',
    gasLamportsPerLeg: '10000000',
    release: { mode: 'spread', windowMs: 20 * 60_000 },
    slippageBps: 50
  })
  const { loop } = await service.approve(created.loop.loopId, created.loop.reviewFingerprint)
  const times = loop.legs.map(leg => {
    expect(leg.deliveries.map(delivery => delivery.kind)).toEqual(['principal', 'gas'])
    expect(leg.deliveries[1].releaseAt).toBe(leg.deliveries[0].releaseAt)
    return leg.deliveries[0].releaseAt
  })
  times.sort((left, right) => left - right)
  for (let index = 1; index < times.length; index += 1) {
    expect(times[index] - times[index - 1]).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
  }
})

test('swap half on each swaps one task address at a time, each a gap after the last swap landed', async () => {
  const now = { value: 9_000_000 }
  const wake = { at: 0 }
  const statuses = new Map()
  const summaries = new Map()
  const quotes = []
  const swaps = []
  const { service, tasks } = serviceHarness({
    now,
    legCount: 3,
    scheduleTick: async at => {
      wake.at = at
    },
    // The funding still on its way stays in transit until the test lands it.
    shield: { getPlan: async planId => ({ planId, phase: 'processing', withdraws: [{}] }) },
    chain: {
      getSignatureStatus: async sig => statuses.get(sig) ?? { status: 'unknown', contextSlot: 1 },
      getTransactionSummary: async (sig, owner) => summaries.get(`${sig}:${owner}`) ?? null
    },
    swap: {
      quote: async input => {
        quotes.push({ ...input, at: now.value })
        return {
          quoteHandle: `quote:${quotes.length}`,
          outAmount: '7000000',
          minAmountOut: '6900000',
          router: 'jupiter'
        }
      },
      buildTransaction: async handle => `built:${handle}`
    },
    signer: {
      sign: async input => {
        const leg = tasks.task.legs.find(item => item.appId === input.appId).address
        const sent = { leg, at: now.value, signature: signature(`work:${swaps.length}`) }
        swaps.push(sent)
        return { signedTransaction: 'AQ==', signature: sent.signature }
      }
    }
  })
  const store = service.options.store
  // Two legs hold their funding; the third's is still on its way.
  await store.put(fundedLoopFor(tasks, 'loop:work', now.value, [0, 1]))
  const late = tasks.task.legs[2].address
  const land = async sent => {
    statuses.set(sent.signature, { status: 'confirmed', contextSlot: 2, slot: 2, confirmations: 1 })
    summaries.set(`${sent.signature}:${sent.leg}`, {
      signature: sent.signature,
      slot: 2,
      blockTime: Math.floor(now.value / 1_000),
      failed: false,
      feeRaw: '5000',
      nativeDeltaRaw: '-45005000',
      tokenDeltas: []
    })
    await service.tick()
    sent.settledAt = now.value
  }

  const requested = await service.startWork('loop:work', 5_000)
  // Every leg asks, the one still being funded included.
  expect(requested.loop.legs.every(leg => leg.work?.shareBps === 5_000)).toBe(true)
  await service.tick()
  // One funded leg swaps at once; the other waits while that swap is in flight.
  expect(swaps).toHaveLength(1)
  expect(swaps[0].leg).not.toBe(late)
  expect(quotes[0].amountIn).toBe('45000000')
  now.value += 10_000
  await service.tick()
  expect(swaps).toHaveLength(1)

  now.value += 5_000
  await land(swaps[0])
  // The late leg's funding arrives; it swaps only now, and only in its turn.
  await store.update('loop:work', loop =>
    updateTaskDelivery(
      loop,
      2,
      'principal',
      item =>
        settleTaskDeliveryAttempt(
          item,
          {
            outcome: 'arrived',
            transactionHash: signature('in:loop:work:2'),
            receivedRaw: '90000000',
            arrivedAt: now.value
          },
          now.value
        ),
      now.value
    )
  )
  for (let round = 0; swaps.length < 3 && round < 40; round += 1) {
    now.value = Math.max(wake.at, now.value + 1)
    const sent = swaps.length
    await service.tick()
    expect(
      (await store.get('loop:work')).legs.filter(leg => leg.pending?.kind === 'work-swap').length
    ).toBeLessThanOrEqual(1)
    if (swaps.length > sent) {
      now.value += 5_000
      await land(swaps.at(-1))
    }
  }
  expect(swaps).toHaveLength(3)
  expect(new Set(swaps.map(item => item.leg)).size).toBe(3)
  // Each swap went out a random gap, within the range, after the one before it landed, so on
  // chain they are more than a minute apart.
  for (let index = 1; index < swaps.length; index += 1) {
    const gap = swaps[index].at - swaps[index - 1].settledAt
    expect(gap).toBeGreaterThanOrEqual(TASK_STEP_GAP_MIN_MS)
    expect(gap).toBeLessThan(TASK_STEP_GAP_MAX_MS)
  }
  const finished = await store.get('loop:work')
  expect(finished.legs.every(leg => leg.worked && leg.work === undefined)).toBe(true)
})
