import test from 'node:test'
import assert from 'node:assert/strict'

import {
  normalizeTxHash,
  isMultiStepZcashSend,
  isTransparentReceive,
  localTxHashSet,
  isDuplicateWasmRow
} from '../../../src/lib/tx-history-dedup.ts'

function tx(overrides) {
  return {
    id: 'tx_1',
    txHash: 'ABC',
    status: 'pending',
    type: 'send',
    amount: '1',
    to: 't1',
    from: 't1',
    fromType: 'shielded',
    fee: '0',
    timestamp: 0,
    network: 'mainnet',
    ...overrides
  }
}

test('normalizeTxHash trims and lowercases, tolerates null/undefined', () => {
  assert.equal(normalizeTxHash('  ABc123  '), 'abc123')
  assert.equal(normalizeTxHash(null), '')
  assert.equal(normalizeTxHash(undefined), '')
  assert.equal(normalizeTxHash(''), '')
})

test('isTransparentReceive only matches transparent receives', () => {
  assert.equal(isTransparentReceive(tx({ type: 'receive', fromType: 'transparent' })), true)
  assert.equal(isTransparentReceive(tx({ type: 'receive', fromType: 'shielded' })), false)
  assert.equal(isTransparentReceive(tx({ type: 'send', fromType: 'transparent' })), false)
})

test('isMultiStepZcashSend requires an ordered Zcash funding and payment chain', () => {
  const multiStep = tx({
    txHash: 'PAYMENT_HASH',
    chainHashes: [
      { chain: 'Zcash', hash: 'FUNDING_HASH' },
      { chain: 'zcash', hash: 'payment_hash' }
    ]
  })

  assert.equal(isMultiStepZcashSend(multiStep), true)
  assert.equal(isMultiStepZcashSend({ ...multiStep, type: 'receive' }), false)
  assert.equal(
    isMultiStepZcashSend({
      ...multiStep,
      chainHashes: [...multiStep.chainHashes, { chain: 'Near', hash: 'near_hash' }]
    }),
    false
  )
  assert.equal(isMultiStepZcashSend({ ...multiStep, txHash: 'different_hash' }), false)
})

test('localTxHashSet collects lowercased hashes of local records only', () => {
  const set = localTxHashSet([
    tx({ id: 'tx_a', txHash: 'HASH1', type: 'swap' }),
    tx({ id: 'tx_b', txHash: '  hash2 ' }),
    tx({ id: 'wasm_only', txHash: 'wasm_only' }),
    tx({ id: 'tx_recv', txHash: 'credit_only', type: 'receive' }),
    tx({ id: 'tx_empty', txHash: '   ' })
  ])
  assert.deepEqual([...set].sort(), ['hash1', 'hash2'])
})

test('localTxHashSet includes Zcash multi-step hashes but ignores other chains', () => {
  const set = localTxHashSet([
    tx({
      id: 'tx_tex',
      txHash: 'PAYMENT_HASH',
      chainHashes: [
        { chain: ' Zcash ', hash: ' FUNDING_HASH ' },
        { chain: 'Zcash', hash: 'PAYMENT_HASH' },
        { chain: 'Near', hash: 'NEAR_HASH' }
      ]
    })
  ])

  assert.deepEqual([...set].sort(), ['funding_hash', 'payment_hash'])
})

test('a local swap replaces only its indexed send, not its receipt or unrelated sends', () => {
  const swap = tx({ id: 'tx_swap', txHash: 'HASH1', type: 'swap' })
  const send = tx({ id: 'wasm_hash1', txHash: ' hash1 ' })
  const receipt = tx({
    id: 'wasm_credit',
    txHash: 'hash1',
    type: 'receive',
    fromType: 'transparent'
  })
  const other = tx({ id: 'wasm_other', txHash: 'other' })
  const existing = [swap, send, receipt, other]
  const local = localTxHashSet(existing)
  assert.deepEqual(
    existing.filter(row => !isDuplicateWasmRow(row, local)),
    [swap, receipt, other]
  )
})
