import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  isNearNamedAccountId,
  parseNearNamedAccountId,
  suggestNearAccountName
} from '../../../../src/core/chains/near/account-name.ts'

describe('NEAR named account ids', () => {
  it('accepts a 2 to 32 character mainnet prefix', () => {
    for (const accountId of [
      'ab.near',
      'a1.near',
      'a-b.near',
      'a_b.near',
      'a-b_c.near',
      `${'a'.repeat(2)}.near`,
      `${'a'.repeat(32)}.near`,
      'jimmygu2.near'
    ]) {
      assert.equal(isNearNamedAccountId(accountId), true)
      assert.equal(parseNearNamedAccountId(accountId), accountId)
    }
  })

  it('rejects short, long, separated, dotted, testnet, and implicit ids', () => {
    const implicit = 'a'.repeat(64)
    for (const accountId of [
      'a.near',
      `${'a'.repeat(33)}.near`,
      'Ab.near',
      'ab.NEAR',
      '-ab.near',
      'ab-.near',
      'a--b.near',
      'a__b.near',
      'a-_b.near',
      'a.b.near',
      'ab.testnet',
      'ab.near.testnet',
      'near',
      '.near',
      implicit,
      `${implicit}.near`,
      ''
    ]) {
      assert.equal(isNearNamedAccountId(accountId), false)
      assert.throws(() => parseNearNamedAccountId(accountId), /<prefix>\.near/)
    }
    assert.throws(() => parseNearNamedAccountId(undefined), /<prefix>\.near/)
  })

  it('suggests a readable name the account id rules accept', () => {
    const zeros = suggestNearAccountName(() => new Uint8Array(11))
    const high = suggestNearAccountName(() => new Uint8Array(11).fill(255))
    assert.equal(zeros, 'bababab0000')
    assert.equal(high, 'fafafaf5555')
    assert.equal(isNearNamedAccountId(`${zeros}.near`), true)
    assert.equal(isNearNamedAccountId(`${high}.near`), true)
    assert.notEqual(zeros, high)
    assert.throws(() => suggestNearAccountName(() => new Uint8Array(4)), /wrong length/)
  })
})
