import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nativeZecNearIntentsReviewChanged } from '../../../src/services/clients/near-intents/native-zec-swap.ts'
import { privateFundingMinimumShortfall } from '../../../src/popup/pages/swap/utils/private-funding-minimum.ts'

const now = 1_700_000_000_000
const destination = {
  chainId: 'near',
  assetId: 'nep141:wrap.near',
  protocolAssetId: 'wrap.near',
  recipient: 'receiver.near'
}
const quoteBinding = { provider: 'native-zec' }

function review(overrides = {}) {
  return {
    quoteId: 'quote-1',
    walletId: 'wallet-1',
    accountId: 'account-1',
    amountZats: '100000000',
    depositAddress: 'u1deposit',
    refundAddress: 'u1refund',
    destination,
    quoteBinding,
    expiresAt: now + 60_000,
    ...overrides
  }
}

test('a current native ZEC review matches until a checked field changes', () => {
  const reviewed = review()
  const input = { current: reviewed, reviewed, walletId: 'wallet-1', accountId: 'account-1', now }
  assert.equal(nativeZecNearIntentsReviewChanged(input), false)
  assert.equal(
    nativeZecNearIntentsReviewChanged({
      ...input,
      current: review({ refundAddress: 'u1other' })
    }),
    false
  )
  assert.equal(
    nativeZecNearIntentsReviewChanged({
      ...input,
      current: review({ refundAddress: 'u1other' }),
      checkRefundAddress: true
    }),
    true
  )
  assert.equal(
    nativeZecNearIntentsReviewChanged({
      ...input,
      current: review({ expiresAt: now + 5_000 })
    }),
    true
  )
  assert.equal(
    nativeZecNearIntentsReviewChanged({
      ...input,
      current: review({
        destination: { ...destination, recipient: 'other.near' }
      })
    }),
    true
  )
  assert.equal(
    nativeZecNearIntentsReviewChanged({
      ...input,
      current: review({ amountZats: '2' })
    }),
    true
  )
})

test('private funding reports a shortfall only below a decimal minimum', () => {
  assert.equal(
    privateFundingMinimumShortfall({
      minimumRaw: '100',
      amountOutRaw: '99',
      symbol: 'NEAR'
    }),
    'Increase the amount to receive enough NEAR'
  )
  assert.equal(
    privateFundingMinimumShortfall({
      minimumRaw: '100',
      amountOutRaw: '100',
      symbol: 'NEAR'
    }),
    null
  )
  assert.equal(
    privateFundingMinimumShortfall({
      minimumRaw: '10n',
      amountOutRaw: '1',
      symbol: 'Gas'
    }),
    null
  )
  assert.equal(
    privateFundingMinimumShortfall({
      minimumRaw: null,
      amountOutRaw: '1',
      symbol: 'Gas'
    }),
    null
  )
})
