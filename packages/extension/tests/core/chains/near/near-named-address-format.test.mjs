import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { formatSortAddress } from '../../../../src/lib/format.ts'

describe('formatSortAddress NEAR ids', () => {
  it('keeps a .near or .testnet suffix instead of the 12-character truncation', () => {
    for (const accountId of [
      'long-account.near',
      'sub.alice.near',
      'alice.testnet',
      'a.b.c.testnet',
      'jimmygu2.near'
    ]) {
      assert.equal(formatSortAddress(accountId), accountId)
    }
  })

  it('still truncates a 64-character implicit id', () => {
    const implicit = 'ab'.repeat(32)
    assert.equal(formatSortAddress(implicit), 'ababab...ababab')
    assert.equal(formatSortAddress('1234567890123'), '123456...890123')
  })
})
