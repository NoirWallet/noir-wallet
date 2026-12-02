import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hasSignedTransactionExpired,
  isSignedTransactionAbsent,
  signedExpiryWitnessHeight,
  SIGNED_EXPIRY_WAIT_MS
} from '../../../src/core/multisig/signed-expiry'
import { MAX_PCZT_EXPIRY_DELTA } from '../../../src/core/multisig/pczt-review'

const SIGNED_AT = 1_800_000_000_000
const TIP = 4_686_300

function chain(blockTimeMs: number, tip = TIP) {
  const asked: number[] = []
  return {
    asked,
    tipHeight: async () => tip,
    blockTime: async (height: number) => {
      asked.push(height)
      return Math.floor(blockTimeMs / 1000)
    }
  }
}

test('the witness block leaves the largest reviewed expiry behind the tip', () => {
  // Any tip the review verified lies below a block mined after signing, so the expiry it
  // accepted is at most that block's height - 1 + MAX_PCZT_EXPIRY_DELTA + 1.
  const witness = signedExpiryWitnessHeight(TIP)
  assert.ok(witness - 1 + MAX_PCZT_EXPIRY_DELTA + 1 < TIP)
})

test('a signed transaction is expired only when a deep enough block was mined well after signing', async () => {
  const late = SIGNED_AT + SIGNED_EXPIRY_WAIT_MS
  const proven = chain(late)
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late, proven), true)
  assert.deepEqual(proven.asked, [signedExpiryWitnessHeight(TIP)])

  // A header may run ahead of real time, so a block stamped shortly after signing proves nothing.
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late, chain(late - 1000)), false)
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late, chain(SIGNED_AT + 60_000)), false)

  // Too soon after signing: no chain query is made at all.
  const early = chain(late)
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late - 1, early), false)
  assert.deepEqual(early.asked, [])
})

test('an unanswered or malformed chain query never proves expiry', async () => {
  const late = SIGNED_AT + SIGNED_EXPIRY_WAIT_MS
  assert.equal(
    await hasSignedTransactionExpired(SIGNED_AT, late, {
      tipHeight: async () => {
        throw new Error('unreachable')
      },
      blockTime: async () => late / 1000
    }),
    false
  )
  assert.equal(
    await hasSignedTransactionExpired(SIGNED_AT, late, {
      tipHeight: async () => TIP,
      blockTime: async () => {
        throw new Error('unreachable')
      }
    }),
    false
  )
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late, chain(late, 100)), false)
  assert.equal(await hasSignedTransactionExpired(SIGNED_AT, late, chain(Number.NaN)), false)
  assert.equal(await hasSignedTransactionExpired(0, late, chain(late)), false)
})

const TX = '13'.repeat(32)
const CONTROL = '57'.repeat(32)

function absenceChain(
  lookups: Record<string, string>,
  options: { blockTimeMs?: number; controlAt?: number | null } = {}
) {
  const lookedUp: string[] = []
  const controlAt = options.controlAt === undefined ? TIP - 10 : options.controlAt
  return {
    ...chain(options.blockTimeMs ?? SIGNED_AT + SIGNED_EXPIRY_WAIT_MS),
    lookedUp,
    transactionIdAt: async (height: number) => (height === controlAt ? CONTROL : null),
    lookup: async (txId: string) => {
      lookedUp.push(txId)
      const status = lookups[txId] ?? 'error'
      return status === 'confirmed'
        ? { status: 'confirmed' as const, confirmations: 11 }
        : { status: status as 'mempool' | 'notfound' | 'error' }
    }
  }
}

test('a submitted transaction is absent only after expiry and a lookup that finds a later mined transaction', async () => {
  const late = SIGNED_AT + SIGNED_EXPIRY_WAIT_MS
  const proven = absenceChain({ [CONTROL]: 'confirmed', [TX]: 'notfound' })
  assert.equal(await isSignedTransactionAbsent(SIGNED_AT, late, TX, proven), true)
  // The control is asked first, so the index is known to reach past the expiry before the answer
  // about the transaction is trusted.
  assert.deepEqual(proven.lookedUp, [CONTROL, TX])

  // A control found in a later block is as good; one below the allowance is never used.
  assert.equal(
    await isSignedTransactionAbsent(
      SIGNED_AT,
      late,
      TX,
      absenceChain({ [CONTROL]: 'confirmed', [TX]: 'notfound' }, { controlAt: TIP - 3 })
    ),
    true
  )
  assert.equal(
    await isSignedTransactionAbsent(
      SIGNED_AT,
      late,
      TX,
      absenceChain({ [CONTROL]: 'confirmed', [TX]: 'notfound' }, { controlAt: TIP - 11 })
    ),
    false
  )
})

test('a mined, pending or unverifiable transaction is never reported absent', async () => {
  const late = SIGNED_AT + SIGNED_EXPIRY_WAIT_MS
  for (const status of ['confirmed', 'mempool', 'error'])
    assert.equal(
      await isSignedTransactionAbsent(
        SIGNED_AT,
        late,
        TX,
        absenceChain({ [CONTROL]: 'confirmed', [TX]: status })
      ),
      false
    )
  // The lookup cannot find a transaction known to be mined, so its "not found" means nothing.
  for (const control of ['notfound', 'mempool', 'error']) {
    const unindexed = absenceChain({ [CONTROL]: control, [TX]: 'notfound' })
    assert.equal(await isSignedTransactionAbsent(SIGNED_AT, late, TX, unindexed), false)
    assert.deepEqual(unindexed.lookedUp, [CONTROL])
  }
  assert.equal(
    await isSignedTransactionAbsent(
      SIGNED_AT,
      late,
      TX,
      absenceChain({ [CONTROL]: 'confirmed', [TX]: 'notfound' }, { controlAt: null })
    ),
    false
  )
  // Not yet expired: nothing is looked up.
  const early = absenceChain(
    { [CONTROL]: 'confirmed', [TX]: 'notfound' },
    { blockTimeMs: late - 1000 }
  )
  assert.equal(await isSignedTransactionAbsent(SIGNED_AT, late, TX, early), false)
  assert.deepEqual(early.lookedUp, [])
  assert.equal(
    await isSignedTransactionAbsent(
      SIGNED_AT,
      late,
      'not-a-txid',
      absenceChain({ [CONTROL]: 'confirmed' })
    ),
    false
  )
})
