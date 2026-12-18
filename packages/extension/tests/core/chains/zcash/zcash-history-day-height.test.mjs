import { test } from 'node:test'
import { expect } from '@playwright/test'

import { findHistoryDayHeight } from '../../../../src/core/zcash/history-day-height.ts'

test.describe('Zcash history UTC day boundaries', () => {
  test('keeps UTC day boundaries exact when block times move backwards', async () => {
    const midnight = 86_400
    const overrides = new Map([
      [110, midnight],
      [128, midnight - 10]
    ])
    const options = {
      utcSeconds: midnight,
      firstHeight: 100,
      latestHeight: 180,
      medianUpperBoundHeight: 100,
      readBlockTimes: async (start, end) =>
        Array.from({ length: end - start }, (_, index) => {
          const height = start + index
          return overrides.get(height) ?? 84_000 + 90 * (height - 100)
        })
    }
    expect(await findHistoryDayHeight(options)).toBe(110)
    expect(await findHistoryDayHeight({ ...options, boundary: 'end' })).toBe(129)
  })
})
