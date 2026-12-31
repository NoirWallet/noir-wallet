import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  classifyError,
  isRpcEndpointError,
  isUnmappedError,
  isWalletLockedError
} from '../../../src/lib/errors.ts'
import { request } from '../../../src/lib/fetch/index.ts'

test.describe('Error classification', () => {
  test('shows actionable backup failures and hides unmapped details', () => {
    expect(
      classifyError(
        new Error('Backup words do not match this wallet. View your secret phrase and try again.')
      )
    ).toMatchObject({
      userMessage: 'Backup words do not match this wallet. View your secret phrase and try again.',
      retryable: false
    })
    expect(
      classifyError(
        new Error('Unable to verify this wallet backup. Unlock and view your secret phrase.')
      )
    ).toMatchObject({
      userMessage: "Unlock and view this wallet's secret phrase before verifying its backup.",
      retryable: false
    })
    expect(classifyError(new Error('Wallet changed or locked. Please try again.'))).toMatchObject({
      userMessage: 'Check your selected wallet and try again.',
      retryable: true
    })
    expect(
      classifyError(
        new Error(
          'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'
        )
      ).userMessage
    ).toBe(
      'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'
    )
    expect(isUnmappedError(new Error('Unknown private backend details'))).toBe(true)
    expect(isUnmappedError(new Error('InsufficientFunds'))).toBe(false)
    for (const error of [
      new Error('Unexpected failure: password=example'),
      '{"message":"private details"}',
      { error: 'opaque' }
    ]) {
      expect(classifyError(error).userMessage).toBe('This request could not be completed.')
    }
  })
  test('identifies locked wallet failures for an unlock redirect', () => {
    expect(isWalletLockedError(new Error('Wallet is locked. Please unlock and try again.'))).toBe(
      true
    )
    expect(isWalletLockedError(new Error('Wallet is syncing. Please wait.'))).toBe(false)
  })

  test('maps the Zcash InsufficientFunds payload to an actionable balance error', () => {
    const incompatible = classifyError(
      'Failed to propose transfer. Possibly insufficient permitted funds: Proposal(IncompatibleTxVersion(Nu7))'
    )
    expect(incompatible.balanceAsset).toBeUndefined()
    expect(incompatible.userMessage).toMatch(/transaction version/i)
    expect(
      classifyError(
        new Error(
          'Failed to propose transfer. Possibly insufficient permitted funds: InsufficientFunds { available: Zatoshis(0), required: Zatoshis(110000) }'
        )
      )
    ).toEqual({
      userMessage: 'Insufficient balance for this transaction.',
      balanceAsset: 'source',
      technicalMessage:
        'Failed to propose transfer. Possibly insufficient permitted funds: InsufficientFunds { available: Zatoshis(0), required: Zatoshis(110000) }',
      retryable: false
    })
  })

  test('keeps Swap retry decisions separate from the route notice', () => {
    expect(classifyError(new Error('RHEA Swap quote expired'))).toMatchObject({
      userMessage: 'Quote expired. Get a new quote.',
      retryable: false
    })
    expect(classifyError(new Error('Minimum swap amount is $1,000'))).toMatchObject({
      userMessage: 'Try a larger amount.',
      retryable: false
    })
    for (const message of ['Token ABC not found on chain 1', 'No liquidity for this route']) {
      expect(classifyError(new Error(message))).toMatchObject({
        userMessage: 'No route found. Try a different amount or token.',
        retryable: false
      })
    }
    expect(classifyError(new Error('pre-swap 1Click upstream error'))).toMatchObject({
      userMessage: 'Could not reach the quote provider.',
      retryable: true
    })
  })

  test('classifies upstream HTTP failures without exposing an HTML error page', async () => {
    for (const status of [429, 503]) {
      const fetcher = async () =>
        new Response('<html><body>proxy diagnostic</body></html>', {
          status,
          headers: { 'content-type': 'text/html' }
        })
      const error = await request('https://rpc.example', { fetcher }).catch(cause => cause)
      expect(error.message).toBe(`HTTP ${status}: Request failed`)
      expect(isRpcEndpointError(error)).toBe(true)
      expect(classifyError(error)).toEqual({
        userMessage: 'Could not reach the network.',
        technicalMessage: error.message,
        retryable: true
      })
    }
  })
})
