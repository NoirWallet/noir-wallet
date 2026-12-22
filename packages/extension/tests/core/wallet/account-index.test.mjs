import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  MAX_SELECTABLE_ACCOUNT_INDEX,
  planSoftwareAccountIndexes,
  selectNextZcashAccountIndex,
  softwareAccountPageForIndex,
  softwareAccountPageIndexes
} from '../../../src/core/wallet/account-index.ts'

const SIGNING_ACCOUNT_INDEX = 0x7fffffff

test.describe('Zcash account index selection', () => {
  test('starts at zero for a new wallet', () => {
    expect(selectNextZcashAccountIndex([], [])).toBe(0)
    expect(selectNextZcashAccountIndex([], [null])).toBe(0)
  })

  test('does not reuse an index retained only in the WASM snapshot', () => {
    expect(selectNextZcashAccountIndex([0, 1], [0, 1, 4])).toBe(5)
  })

  test('uses metadata when it is ahead of the persisted WASM snapshot', () => {
    expect(selectNextZcashAccountIndex([0, 3], [0, null])).toBe(4)
  })

  test('does not fill a hole below the highest usable index', () => {
    expect(selectNextZcashAccountIndex([0, 2], [])).toBe(3)
    expect(selectNextZcashAccountIndex([1, 1], [])).toBe(2)
  })

  test('ignores the reserved signing index', () => {
    expect(selectNextZcashAccountIndex([SIGNING_ACCOUNT_INDEX], [])).toBe(0)
    expect(selectNextZcashAccountIndex([0, 1, SIGNING_ACCOUNT_INDEX], [])).toBe(2)
  })

  test('uses the smallest missing index when the top selectable index is taken', () => {
    expect(selectNextZcashAccountIndex([MAX_SELECTABLE_ACCOUNT_INDEX], [])).toBe(0)
    expect(selectNextZcashAccountIndex([0, MAX_SELECTABLE_ACCOUNT_INDEX], [])).toBe(1)
    expect(
      selectNextZcashAccountIndex([0, 1, MAX_SELECTABLE_ACCOUNT_INDEX], [SIGNING_ACCOUNT_INDEX])
    ).toBe(2)
  })

  test('rejects malformed indexes', () => {
    expect(() => selectNextZcashAccountIndex([-1], [])).toThrow(/invalid/i)
    expect(() => selectNextZcashAccountIndex([], [1.5])).toThrow(/invalid/i)
    expect(() => selectNextZcashAccountIndex([SIGNING_ACCOUNT_INDEX + 1], [])).toThrow(/invalid/i)
    expect(() => selectNextZcashAccountIndex([Number.NaN], [])).toThrow(/invalid/i)
  })
})

test.describe('software account draft indexes', () => {
  test('lets a deleted index be chosen again while the next suggestion still skips it', () => {
    expect(
      planSoftwareAccountIndexes({
        liveIndexes: [1],
        reservedIndexes: [0],
        wasmIndexes: [1]
      })
    ).toEqual({ occupiedIndexes: [1], derivationIndex: 2 })
  })

  test('keeps a live index and a leftover WASM index occupied', () => {
    expect(
      planSoftwareAccountIndexes({
        liveIndexes: [1],
        reservedIndexes: [],
        wasmIndexes: [0, 1]
      })
    ).toEqual({ occupiedIndexes: [0, 1], derivationIndex: 2 })
  })
})

test.describe('software account pages', () => {
  test('clips the last page before the reserved signing index', () => {
    expect(MAX_SELECTABLE_ACCOUNT_INDEX).toBe(2147483646)
    expect(softwareAccountPageForIndex(0)).toBe(1)
    expect(softwareAccountPageIndexes(1)).toEqual([0, 1, 2, 3, 4])
    expect(softwareAccountPageForIndex(MAX_SELECTABLE_ACCOUNT_INDEX)).toBe(429496730)
    expect(softwareAccountPageIndexes(429496730)).toEqual([2147483645, 2147483646])
  })
})
