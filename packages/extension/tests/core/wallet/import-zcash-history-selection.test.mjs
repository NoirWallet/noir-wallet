import test from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import {
  getImportZcashHistoryDefaults,
  resolveZcashHistorySelection,
  resolveZcashHistoryRecoveryDate
} from '../../../src/core/wallet/zcash-history-selection.ts'

test('keeps the exact birthday when revisiting a recovered date', async () => {
  const saved = { mode: 'restore', date: '2026-10-01', height: 2_100_000 }
  const fields = getImportZcashHistoryDefaults(saved)
  const selection = await resolveZcashHistorySelection(
    { ...fields, syncDate: dayjs(fields.syncDate), exactHeight: saved.height },
    419_200,
    async () => 2_099_000
  )
  assert.deepEqual(selection, saved)
})

test('restores manually entered heights only from the network activation onward', async () => {
  const fields = getImportZcashHistoryDefaults(null)
  assert.equal(fields.historyMode, 'restore')
  assert.equal(fields.restoreMethod, 'date')
  const resolve = syncHeight =>
    resolveZcashHistorySelection({ ...fields, restoreMethod: 'height', syncHeight }, 419_200)
  const saved = await resolve('419,200')
  assert.equal(saved.height, 419_200)
  assert.equal(getImportZcashHistoryDefaults(saved).restoreMethod, 'height')
  await assert.rejects(resolve('419199'), { key: 'heightTooLow' })
  await assert.rejects(resolve('abc'), { key: 'invalidHeight' })
})

test('resolves recovery date at UTC day start and rejects invalid network heights', async () => {
  let requestedTimestamp
  const height = await resolveZcashHistoryRecoveryDate(
    dayjs('2026-10-01'),
    419_200,
    async timestamp => {
      requestedTimestamp = timestamp
      return 419_199
    }
  )
  assert.equal(requestedTimestamp, Date.UTC(2026, 9, 1) / 1_000)
  assert.equal(height, 419_200)
  await assert.rejects(
    resolveZcashHistoryRecoveryDate(dayjs('2026-10-01'), 419_200, async () => 0),
    /invalid block height/
  )
})
