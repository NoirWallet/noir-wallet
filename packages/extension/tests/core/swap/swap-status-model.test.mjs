import { test } from 'node:test'
import { expect } from '@playwright/test'

import { directSwapResultIsComplete } from '../../../src/popup/services/swap-status-model.ts'

test('a direct same-chain swap is complete only after the local activity is final', () => {
  const complete = status =>
    directSwapResultIsComplete({
      direct: true,
      activityStatus: 'final',
      intentsStatus: status
    })

  expect(complete(undefined)).toBe(true)
  expect(complete(null)).toBe(true)
  expect(complete('PENDING_DEPOSIT')).toBe(true)
  expect(complete('KNOWN_DEPOSIT_TX')).toBe(true)
  expect(complete('SUCCESS')).toBe(false)
  expect(complete('FAILED')).toBe(false)
  expect(complete('REFUNDED')).toBe(false)
  expect(
    directSwapResultIsComplete({
      direct: true,
      activityStatus: 'broadcast',
      intentsStatus: 'PENDING_DEPOSIT'
    })
  ).toBe(false)
  expect(
    directSwapResultIsComplete({
      direct: false,
      activityStatus: 'final',
      intentsStatus: 'PENDING_DEPOSIT'
    })
  ).toBe(false)
  expect(
    directSwapResultIsComplete({
      direct: true,
      activityStatus: undefined,
      intentsStatus: undefined
    })
  ).toBe(false)
})
