import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  detectZcashAddressType,
  getZcashMemoByteLength,
  MAX_ZCASH_MEMO_BYTES,
  sanitizeMemoForRecipient
} from '../../../src/lib/zcash-memo'

test.describe('ZIP-321 memo rules', () => {
  test('removes memos from mainnet and testnet transparent recipients', () => {
    expect(sanitizeMemoForRecipient('t1transparent', 'Lending Supply')).toBeUndefined()
    expect(sanitizeMemoForRecipient('t2transparent', 'Lending Supply')).toBeUndefined()
    expect(sanitizeMemoForRecipient('t3transparent', 'Swap ZEC → NEAR')).toBeUndefined()
    expect(sanitizeMemoForRecipient('tmtransparent', 'Lending Supply')).toBeUndefined()
    expect(sanitizeMemoForRecipient('tex1transparent', 'Private memo')).toBeUndefined()
    expect(sanitizeMemoForRecipient('textest1transparent', 'Private memo')).toBeUndefined()
  })

  test('preserves memos for shielded and unified recipients', () => {
    expect(sanitizeMemoForRecipient('u1shielded', 'Private memo')).toBe('Private memo')
    expect(sanitizeMemoForRecipient('utest1shielded', 'Private memo')).toBe('Private memo')
    expect(sanitizeMemoForRecipient('zs1shielded', 'Private memo')).toBe('Private memo')
    expect(sanitizeMemoForRecipient('ztestsaplingshielded', 'Private memo')).toBe('Private memo')
  })

  test('measures memos in UTF-8 bytes against the 512-byte limit', () => {
    expect(getZcashMemoByteLength('')).toBe(0)
    expect(getZcashMemoByteLength('a'.repeat(512))).toBe(MAX_ZCASH_MEMO_BYTES)
    expect(getZcashMemoByteLength('a'.repeat(513))).toBeGreaterThan(MAX_ZCASH_MEMO_BYTES)
    // 129 emoji are 129 visible characters but 516 bytes.
    expect(getZcashMemoByteLength('🛡'.repeat(129))).toBe(516)
  })

  test('classifies mainnet and testnet shielded address prefixes', () => {
    expect(detectZcashAddressType('u1shielded')).toBe('shielded')
    expect(detectZcashAddressType('utest1shielded')).toBe('shielded')
    expect(detectZcashAddressType('zs1shielded')).toBe('shielded')
    expect(detectZcashAddressType('ztestsaplingshielded')).toBe('shielded')
    expect(detectZcashAddressType('tmtransparent')).toBe('transparent')
    expect(detectZcashAddressType('tex1transparent')).toBe('transparent')
    expect(detectZcashAddressType('textest1transparent')).toBe('transparent')
  })
})
