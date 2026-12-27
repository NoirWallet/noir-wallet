import { test } from 'node:test'
import { expect } from '@playwright/test'
import { TimeoutError } from '../../../src/lib/async-utils.ts'
import { encodeWorkerRpcError, decodeWorkerRpcError } from '../../../src/core/worker/rpc-errors.ts'
import { toHardwarePcztError } from '../../../src/infrastructure/keyring/hardware-pczt.ts'
import {
  TransactionSubmissionUnknownError,
  ZCASH_FEE_QUOTE_EXPIRED,
  ZcashFeeQuoteExpiredError
} from '../../../src/core/zcash/transfer-result.ts'

test('preserves uncertain hardware submission outcomes across both JSON message hops', () => {
  for (const pending of [
    new TimeoutError('Broadcast outcome unknown'),
    new TransactionSubmissionUnknownError('payment-step', 'Submission outcome unknown', [
      'shield-step',
      'payment-step'
    ])
  ]) {
    const hardwareError = toHardwarePcztError('prove-send', pending)
    expect(hardwareError).toBe(pending)
    const offscreenResponse = JSON.parse(JSON.stringify(encodeWorkerRpcError(hardwareError)))
    const backgroundError = decodeWorkerRpcError(offscreenResponse)
    const popupResponse = JSON.parse(JSON.stringify(encodeWorkerRpcError(backgroundError)))
    const popupError = decodeWorkerRpcError(popupResponse)
    expect(popupError).toBeInstanceOf(pending.constructor)
    expect(popupError.message).toBe(pending.message)
    if (pending instanceof TransactionSubmissionUnknownError) {
      expect(popupError.txId).toBe(pending.txId)
      expect(popupError.txIds).toEqual(pending.txIds)
      expect(
        decodeWorkerRpcError({ ...offscreenResponse, txIds: ['x'.repeat(257)] }).txIds
      ).toEqual([pending.txId])
    }
  }
})

test('keeps definite errors separate from unknown timeout outcomes', () => {
  const error = decodeWorkerRpcError(
    JSON.parse(JSON.stringify(encodeWorkerRpcError(new Error('User rejected signing'))))
  )
  expect(error).not.toBeInstanceOf(TimeoutError)
  expect(error.message).toBe('User rejected signing')
})

test('preserves fee expiry as a definite pre-broadcast rejection across Worker RPC hops', () => {
  const expired = new ZcashFeeQuoteExpiredError()
  const roundTrip = error =>
    decodeWorkerRpcError(JSON.parse(JSON.stringify(encodeWorkerRpcError(error))))
  const decoded = roundTrip(roundTrip(expired))
  expect(decoded).toBeInstanceOf(ZcashFeeQuoteExpiredError)
  expect(decoded.code).toBe(ZCASH_FEE_QUOTE_EXPIRED)
  expect(roundTrip(new Error(expired.message)).code).toBeUndefined()
})
