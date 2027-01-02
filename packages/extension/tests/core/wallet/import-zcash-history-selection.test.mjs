import test from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { getImportZcashHistoryDefaults } from '../../../src/core/wallet/zcash-history-selection.ts'
import {
  resolveZcashHistorySelection,
  resolveZcashHistoryRecoveryDate
} from '../../../src/services/wallet/zcash-history-selection.ts'

function mockDateLookup(context, height) {
  const originalChrome = globalThis.chrome
  context.after(() => {
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  })
  const sendMessage = context.mock.fn(async () => ({ success: true, height }))
  globalThis.chrome = { runtime: { sendMessage } }
  return sendMessage
}

test('keeps the exact birthday when revisiting a recovered date', async context => {
  const saved = { mode: 'restore', date: '2026-10-01', height: 2_100_000 }
  const fields = getImportZcashHistoryDefaults(saved)
  const lookup = mockDateLookup(context, 2_099_000)
  const selection = await resolveZcashHistorySelection(
    { ...fields, syncDate: dayjs(fields.syncDate), exactHeight: saved.height },
    419_200
  )
  assert.deepEqual(selection, saved)
  assert.equal(lookup.mock.callCount(), 0)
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

test('resolves recovery date at UTC day start and rejects invalid network heights', async context => {
  const lookup = mockDateLookup(context, 419_199)
  const selection = await resolveZcashHistorySelection(
    { ...getImportZcashHistoryDefaults(null), syncDate: dayjs('2026-10-01') },
    419_200
  )
  assert.deepEqual(
    lookup.mock.calls.map(call => call.arguments[0]),
    [{ type: 'GET_ZCASH_BLOCK_BY_TIME', timestamp: Date.UTC(2026, 9, 1) / 1_000 }]
  )
  assert.deepEqual(selection, { mode: 'restore', date: '2026-10-01', height: 419_200 })
  lookup.mock.mockImplementationOnce(async () => ({ success: true, height: 0 }))
  await assert.rejects(
    resolveZcashHistoryRecoveryDate(dayjs('2026-10-01'), 419_200),
    /invalid block height/
  )
})
