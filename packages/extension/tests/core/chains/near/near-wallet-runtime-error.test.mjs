import { test } from 'node:test'
import { expect } from '@playwright/test'

import { mapNearWalletRuntimeError } from '../../../../src/background/chains/near/near-wallet-runtime-error.ts'
import { NearTransferError } from '../../../../src/infrastructure/chains/near/index.ts'

const FULL_ACCESS_KEY = {
  code: 'access-key-unavailable',
  message: 'The active Account has no usable full-access NEAR key'
}
const ACCOUNT = {
  code: 'account-unavailable',
  message: 'The active Account has no usable NEAR account'
}

test('missing full-access keys become an actionable runtime error', () => {
  expect(
    mapNearWalletRuntimeError(new NearTransferError('access-key-not-found', 'raw key detail'))
  ).toEqual(FULL_ACCESS_KEY)
  expect(
    mapNearWalletRuntimeError(
      new NearTransferError('access-key-not-full-access', 'raw permission detail')
    )
  ).toEqual(FULL_ACCESS_KEY)
})

test('a missing NEAR account stays account-unavailable', () => {
  expect(
    mapNearWalletRuntimeError(new NearTransferError('sender-not-found', 'raw sender detail'))
  ).toEqual(ACCOUNT)
  expect(mapNearWalletRuntimeError(new Error('no NEAR ChainAccount'))).toEqual(ACCOUNT)
  expect(mapNearWalletRuntimeError(new Error('no usable NEAR ChainAccount'))).toEqual(ACCOUNT)
})

test('a Ledger signing timeout keeps the Ledger expiry sentence', () => {
  expect(
    mapNearWalletRuntimeError(new Error('Ledger request expired. Review this action again.'))
  ).toEqual({
    code: 'expired',
    message: 'Ledger request expired. Review this action again.'
  })
})

test('a Ledger signature rejection stays user-rejected', () => {
  expect(mapNearWalletRuntimeError(new Error('Ledger request was cancelled'))).toEqual({
    code: 'user-rejected',
    message: 'The NEAR signing request was rejected'
  })
  expect(
    mapNearWalletRuntimeError(new Error('Ledger NEAR app rejected the request (0x6985)'))
  ).toEqual({
    code: 'user-rejected',
    message: 'The NEAR signing request was rejected'
  })
  expect(mapNearWalletRuntimeError(new Error('sensitive implementation detail'))).toEqual({
    code: 'request-failed',
    message: 'The NEAR wallet request failed'
  })
  expect(
    mapNearWalletRuntimeError(new Error('Wallet was locked. Review this action again.'))
  ).toEqual({
    code: 'request-failed',
    message: 'The NEAR wallet request failed'
  })
})
