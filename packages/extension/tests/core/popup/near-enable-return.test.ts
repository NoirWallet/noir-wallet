import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nearEnableFinishHistorySteps } from '@/popup/pages/near/near-enable-return'

const networks = '/account-networks?walletId=wallet-1&accountId=account-1'
const accountDetail = '/account-detail?walletId=wallet-1&accountId=account-1'

test('a saved NEAR enable opened from Account Details skips Networks', () => {
  assert.equal(
    nearEnableFinishHistorySteps({ previousPath: networks, earlierPath: accountDetail }),
    2
  )
})

test('a saved NEAR enable opened from another page also skips Networks', () => {
  assert.equal(nearEnableFinishHistorySteps({ previousPath: networks, earlierPath: '/swap' }), 2)
})

test('the v1 network guide stays on Networks after NEAR is saved', () => {
  assert.equal(
    nearEnableFinishHistorySteps({
      previousPath: `${networks}&guide=v1`,
      earlierPath: '/'
    }),
    1
  )
  assert.equal(
    nearEnableFinishHistorySteps({
      previousPath: '/account-networks?guide=v1&walletId=wallet-1&accountId=account-1',
      earlierPath: '/'
    }),
    1
  )
})

test('NEAR enable returns to Networks when that page has no opener behind it', () => {
  assert.equal(nearEnableFinishHistorySteps({ previousPath: networks, earlierPath: undefined }), 1)
  assert.equal(nearEnableFinishHistorySteps({ previousPath: networks, earlierPath: '' }), 1)
})

test('NEAR enable returns one step when Networks is not the previous page', () => {
  assert.equal(nearEnableFinishHistorySteps({ previousPath: accountDetail, earlierPath: '/' }), 1)
  assert.equal(
    nearEnableFinishHistorySteps({ previousPath: undefined, earlierPath: accountDetail }),
    1
  )
})
