import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import {
  authorizeTaskPeaTask,
  createTaskPeaTask,
  parseTaskPeaTask,
  revokeTaskPeaAuthorization,
  transitionTaskPeaLeg
} from '../../../src/core/accounts/task-pea.ts'
import {
  createTaskPeaAuthorization,
  evaluateSolanaTaskSigning,
  parseTaskPeaAuthorization,
  reserveTaskPeaSpend
} from '../../../src/core/accounts/task-pea-authorization.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'

const ORIGIN = 'https://app.zknoir.com'
const CHAIN_ID = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111'
const NOW = 10_000

function address(label) {
  return encodeSolanaBase58(createHash('sha256').update(label).digest())
}

const LEG_0 = address('leg-0')
const LEG_1 = address('leg-1')
const SHIELD = address('shield-deposit')
const STRANGER = address('stranger')
const MINT = address('mint')

// The gate only compares addresses, so a deterministic stand-in replaces PDA derivation here.
function ata(owner, mint, tokenProgram) {
  return address(`ata:${owner}:${mint}:${tokenProgram}`)
}

function baseTask() {
  return createTaskPeaTask({
    scope: {
      network: 'mainnet',
      keyDomainId: 'key-domain:gate',
      accountId: 'account:gate',
      accountIndex: 0
    },
    taskSequence: 3,
    scene: 'meme',
    legs: [
      { family: 'solana', address: LEG_0 },
      { family: 'solana', address: LEG_1 },
      { family: 'evm', address: `0x${'ab'.repeat(20)}` }
    ],
    now: 1_000
  })
}

function policy(overrides = {}) {
  return {
    chainId: CHAIN_ID,
    destinations: [SHIELD],
    lamportsCap: '1000000',
    tokenCaps: [{ mint: MINT, amountRaw: '500' }],
    maxPriorityFeeLamports: '10000',
    ...overrides
  }
}

function authorizedTask(policyOverrides = {}, durationMs = 60_000) {
  return authorizeTaskPeaTask(
    baseTask(),
    createTaskPeaAuthorization({
      origin: ORIGIN,
      now: 2_000,
      durationMs,
      solana: policy(policyOverrides)
    })
  )
}

function instruction(index, programId, interpretation) {
  return {
    index,
    programId,
    accounts: [],
    data: { encoding: 'base64', value: 'AA==', byteLength: 1, sha256: '00'.repeat(32) },
    interpretation
  }
}

function summary(interpretations, overrides = {}) {
  return {
    schema: 'solana.transaction.v1',
    chainId: CHAIN_ID,
    operation: 'transaction',
    review: { level: 'standard', issues: [] },
    fields: {
      messageVersion: 'legacy',
      feePayer: LEG_0,
      recentBlockhash: address('blockhash'),
      requiredSigners: [LEG_0],
      staticAccountKeys: [LEG_0],
      addressTableLookups: [],
      feeLamports: '5000',
      computeUnitLimit: null,
      computeUnitPriceMicroLamports: null,
      maximumPriorityFeeLamports: null,
      simulationStatus: 'succeeded',
      simulationUnitsConsumed: '300',
      instructions: interpretations.map(([programId, interpretation], index) =>
        instruction(index, programId, interpretation)
      ),
      ...overrides
    }
  }
}

function evaluate(task, transaction, options = {}) {
  return evaluateSolanaTaskSigning({
    task,
    legIndex: 0,
    origin: ORIGIN,
    now: NOW,
    summary: transaction,
    associatedTokenAccount: ata,
    ...options
  })
}

const sweepToShield = summary([
  [COMPUTE_BUDGET_PROGRAM, { kind: 'compute-unit-price', microLamports: '1' }],
  [
    TOKEN_PROGRAM,
    {
      kind: 'spl-token-close-account',
      account: ata(LEG_0, MINT, TOKEN_PROGRAM),
      destination: LEG_0,
      owner: LEG_0
    }
  ],
  [SYSTEM_PROGRAM, { kind: 'system-transfer', from: LEG_0, to: SHIELD, lamports: '40000' }]
])

test('signs decodable task transactions that stay within destinations and caps', () => {
  const task = authorizedTask()
  expect(evaluate(task, sweepToShield)).toEqual({
    allowed: true,
    spend: { lamports: '45000', tokens: [] }
  })

  // Moving value between legs of the same task costs only the network fee.
  const betweenLegs = summary([
    [SYSTEM_PROGRAM, { kind: 'system-transfer', from: LEG_0, to: LEG_1, lamports: '999999999' }],
    [
      TOKEN_PROGRAM,
      {
        kind: 'spl-token-transfer',
        source: ata(LEG_0, MINT, TOKEN_PROGRAM),
        destination: ata(LEG_1, MINT, TOKEN_PROGRAM),
        authority: LEG_0,
        amountRaw: '999999',
        mint: MINT,
        decimals: 6
      }
    ]
  ])
  expect(evaluate(task, betweenLegs)).toEqual({
    allowed: true,
    spend: { lamports: '5000', tokens: [] }
  })

  const tokensToShield = summary([
    [
      'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
      {
        kind: 'associated-token-create-idempotent',
        payer: LEG_0,
        associatedAccount: ata(SHIELD, MINT, TOKEN_PROGRAM),
        owner: SHIELD,
        mint: MINT,
        tokenProgram: TOKEN_PROGRAM
      }
    ],
    [
      TOKEN_PROGRAM,
      {
        kind: 'spl-token-transfer',
        source: ata(LEG_0, MINT, TOKEN_PROGRAM),
        destination: ata(SHIELD, MINT, TOKEN_PROGRAM),
        authority: LEG_0,
        amountRaw: '500',
        mint: MINT,
        decimals: 6
      }
    ]
  ])
  // Rent for the destination's new token account leaves the task and counts toward the SOL cap.
  expect(evaluate(task, tokensToShield)).toEqual({ allowed: false, reason: 'cap-exceeded' })
  expect(evaluate(authorizedTask({ lamportsCap: '3000000' }), tokensToShield)).toEqual({
    allowed: true,
    spend: { lamports: '2079080', tokens: [{ mint: MINT, amountRaw: '500' }] }
  })
})

test('falls back to a prompt for anything the gate cannot vouch for', () => {
  const task = authorizedTask()
  const cases = [
    [baseTask(), sweepToShield, {}, 'no-authorization'],
    [task, sweepToShield, { now: 62_000 }, 'expired'],
    [task, sweepToShield, { origin: 'https://evil.example' }, 'wrong-origin'],
    [
      task,
      { ...sweepToShield, chainId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' },
      {},
      'wrong-chain'
    ],
    [task, sweepToShield, { legIndex: 2 }, 'leg-not-signable'],
    [
      transitionTaskPeaLeg(transitionTaskPeaLeg(task, 0, 'sweeping', 3_000), 0, 'retired', 3_000),
      sweepToShield,
      {},
      'leg-not-signable'
    ],
    [task, summary([], { requiredSigners: [LEG_0, LEG_1] }), {}, 'extra-signers'],
    [
      task,
      summary([], { simulationStatus: 'not-run', simulationUnitsConsumed: null }),
      {},
      'simulation-not-succeeded'
    ],
    [task, summary([], { feeLamports: null }), {}, 'fee-unknown'],
    [task, summary([], { maximumPriorityFeeLamports: '10001' }), {}, 'priority-fee-too-high'],
    [
      task,
      summary([[address('jupiter'), { kind: 'unrecognized' }]]),
      {},
      'instruction-not-allowed'
    ],
    [
      task,
      summary([
        [
          TOKEN_PROGRAM,
          {
            kind: 'spl-token-approve',
            source: ata(LEG_0, MINT, TOKEN_PROGRAM),
            delegate: STRANGER,
            owner: LEG_0,
            amountRaw: '1',
            mint: null,
            decimals: null
          }
        ]
      ]),
      {},
      'instruction-not-allowed'
    ],
    [
      task,
      summary([
        [
          TOKEN_PROGRAM,
          {
            kind: 'spl-token-set-authority',
            target: ata(LEG_0, MINT, TOKEN_PROGRAM),
            currentAuthority: LEG_0,
            authorityType: 2,
            newAuthority: STRANGER
          }
        ]
      ]),
      {},
      'instruction-not-allowed'
    ],
    [
      task,
      summary([
        [SYSTEM_PROGRAM, { kind: 'system-transfer', from: LEG_0, to: STRANGER, lamports: '1' }]
      ]),
      {},
      'destination-not-allowed'
    ],
    [
      task,
      summary([
        [
          TOKEN_PROGRAM,
          {
            kind: 'spl-token-close-account',
            account: ata(LEG_0, MINT, TOKEN_PROGRAM),
            // Even an approved destination cannot receive a closed account's unsized balance.
            destination: SHIELD,
            owner: LEG_0
          }
        ]
      ]),
      {},
      'destination-not-allowed'
    ],
    [
      task,
      summary([
        [
          TOKEN_PROGRAM,
          {
            kind: 'spl-token-transfer',
            source: ata(LEG_0, MINT, TOKEN_PROGRAM),
            destination: ata(SHIELD, MINT, TOKEN_PROGRAM),
            authority: LEG_0,
            amountRaw: '1',
            mint: null,
            decimals: null
          }
        ]
      ]),
      {},
      'instruction-not-allowed'
    ],
    [
      task,
      summary([
        [
          TOKEN_PROGRAM,
          {
            kind: 'spl-token-transfer',
            source: ata(LEG_0, MINT, TOKEN_PROGRAM),
            destination: address('raw-token-account'),
            authority: LEG_0,
            amountRaw: '1',
            mint: MINT,
            decimals: 6
          }
        ]
      ]),
      {},
      'destination-not-allowed'
    ],
    [
      task,
      summary([
        [SYSTEM_PROGRAM, { kind: 'system-transfer', from: LEG_0, to: SHIELD, lamports: '995001' }]
      ]),
      {},
      'cap-exceeded'
    ]
  ]
  for (const [candidate, transaction, options, reason] of cases) {
    expect(evaluate(candidate, transaction, options)).toEqual({ allowed: false, reason })
  }
})

test('reserves spend against the remaining caps', () => {
  const task = authorizedTask()
  const decision = evaluate(task, sweepToShield)
  expect(decision.allowed).toBe(true)
  const reserved = reserveTaskPeaSpend(task.authorization, decision.spend)
  expect(reserved.spent).toEqual({ lamports: '45000', tokens: [] })

  const nearlySpent = reserveTaskPeaSpend(reserved, { lamports: '950000', tokens: [] })
  expect(() => reserveTaskPeaSpend(nearlySpent, { lamports: '5001', tokens: [] })).toThrow(
    'exceeds its caps'
  )
  const spentTask = parseTaskPeaTask({ ...task, authorization: nearlySpent })
  expect(evaluate(spentTask, sweepToShield)).toEqual({ allowed: false, reason: 'cap-exceeded' })
})

test('restores legacy task grants without extending the first hour or resetting spend', () => {
  const task = authorizedTask()
  const { authorizedAt } = task.authorization
  const spent = { lamports: '45000', tokens: [] }
  const restored = parseTaskPeaTask({
    ...task,
    authorization: { ...task.authorization, spent, expiresAt: authorizedAt + 7 * 24 * 3_600_000 }
  })
  expect(restored.authorization.spent).toEqual(spent)
  expect(evaluate(restored, sweepToShield, { now: authorizedAt + 3_599_999 }).allowed).toBe(true)
  expect(evaluate(restored, sweepToShield, { now: authorizedAt + 3_600_000 })).toEqual({
    allowed: false,
    reason: 'expired'
  })
})

test('stores at most one bounded authorization per task', () => {
  expect(() => authorizedTask({}, 3_600_001)).toThrow('durationMs')
  const task = authorizedTask()
  expect(parseTaskPeaTask(JSON.parse(JSON.stringify(task)))).toEqual(task)
  expect(revokeTaskPeaAuthorization(task, 5_000).authorization).toBeUndefined()

  const valid = JSON.parse(JSON.stringify(task.authorization))
  for (const invalid of [
    { ...valid, expiresAt: valid.authorizedAt + 7 * 24 * 60 * 60 * 1000 + 1 },
    { ...valid, origin: 'http://app.zknoir.com' },
    { ...valid, origin: 'https://app.zknoir.com/path' },
    { ...valid, solana: { ...valid.solana, destinations: [SHIELD, SHIELD] } },
    { ...valid, solana: { ...valid.solana, chainId: 'eip155:1' } },
    { ...valid, spent: { lamports: '1000001', tokens: [] } },
    { ...valid, spent: { lamports: '0', tokens: [{ mint: STRANGER, amountRaw: '1' }] } },
    { ...valid, extra: true }
  ]) {
    expect(() => parseTaskPeaAuthorization(invalid)).toThrow()
  }
  expect(() =>
    parseTaskPeaTask({ ...task, authorization: { ...valid, authorizedAt: 999, expiresAt: 2_000 } })
  ).toThrow('outside its task')
})
