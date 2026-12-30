import { test } from 'node:test'
import { expect } from '@playwright/test'
import { parsePendingApprovalResponse } from '../../../src/popup/services/dapp-approval-request.ts'
import { presentDAppSite } from '../../../src/popup/services/dapp-site.ts'
import {
  parseEvmGasFundingDetails,
  resolveEvmGasFundingPreview
} from '../../../src/popup/services/evm-gas-funding.ts'

const requestId = 'approval-1'

function response(overrides = {}) {
  return {
    request: {
      id: requestId,
      origin: 'https://dapp.example',
      action: 'evmMessage',
      data: { review: { summary: {} } },
      ...overrides
    }
  }
}

test.describe('dApp approval request boundary', () => {
  test('accepts a supported request bound to the expected ID and web origin', () => {
    expect(parsePendingApprovalResponse(response(), requestId)).toEqual({
      status: 'ready',
      request: {
        id: requestId,
        origin: 'https://dapp.example',
        action: 'evmMessage',
        data: { review: { summary: {} } }
      }
    })
  })

  test('accepts the unified CAIP-25 multichain approval action', () => {
    expect(
      parsePendingApprovalResponse(
        response({ action: 'multichainConnect', data: { scopes: [] } }),
        requestId
      )
    ).toEqual({
      status: 'ready',
      request: {
        id: requestId,
        origin: 'https://dapp.example',
        action: 'multichainConnect',
        data: { scopes: [] }
      }
    })
  })

  test("loads the window that exports a task's keys in every build", () => {
    const exportKeys = response({ action: 'taskKeyExport', data: { taskSequence: 4 } })
    for (const channel of ['development', 'beta', 'production']) {
      globalThis.__BUILD_CHANNEL__ = channel
      try {
        expect(parsePendingApprovalResponse(exportKeys, requestId)).toMatchObject({
          status: 'ready',
          request: { action: 'taskKeyExport', data: { taskSequence: 4 } }
        })
      } finally {
        delete globalThis.__BUILD_CHANNEL__
      }
    }
  })

  test('accepts the Private Gas funding approval action', () => {
    expect(
      parsePendingApprovalResponse(
        response({ action: 'evmGasFunding', data: { shortfallRaw: '1' } }),
        requestId
      )
    ).toMatchObject({ status: 'ready', request: { action: 'evmGasFunding' } })
  })

  test('checks fresh Public funds without spending Confidential or another account balance', () => {
    const details = parseEvmGasFundingDetails({
      chainId: 1,
      nativeCurrency: { symbol: 'ETH', decimals: 18, slip44Reference: '60' },
      privateAddress: '0x2222222222222222222222222222222222222222',
      requiredNativeBalanceRaw: '1',
      availableNativeBalanceRaw: '0',
      shortfallRaw: '1',
      maximumGasCostRaw: '0'
    })
    expect(details).not.toBeNull()
    const portfolio = {
      scope: { keyDomainId: 'wallet-1', accountId: 'account-1' },
      assets: [
        {
          asset: { id: details.nativeAssetId },
          freshness: 'fresh',
          balance: {
            availableRaw: '1000000000000000000',
            mainRaw: '0',
            privateRaw: '1000000000000000000'
          }
        }
      ]
    }
    const input = {
      details,
      walletId: 'wallet-1',
      accountId: 'account-1',
      portfolio,
      nativePriceUsd: '2000'
    }
    const unavailable = resolveEvmGasFundingPreview(input)
    expect(unavailable.publicBalanceRaw).toBe('0')
    expect(unavailable.error).toBe('Insufficient ETH balance')
    expect(unavailable.suggestedOutputRaw).toBe('2500000000000000')
    const publicAsset = { ...portfolio.assets[0], balance: { mainRaw: '1000000000000000000' } }
    expect(
      resolveEvmGasFundingPreview({ ...input, portfolio: { ...portfolio, assets: [publicAsset] } })
        .error
    ).toBeNull()
    for (const invalidPortfolio of [
      { ...portfolio, scope: { ...portfolio.scope, accountId: 'account-2' } },
      { ...portfolio, assets: [{ ...publicAsset, freshness: 'stale' }] },
      {
        ...portfolio,
        assets: [{ ...publicAsset, balance: { availableRaw: '1000000000000000000' } }]
      }
    ]) {
      expect(
        resolveEvmGasFundingPreview({ ...input, portfolio: invalidPortfolio }).publicBalanceRaw
      ).toBeNull()
    }
  })

  test('preserves an explicit expired-request error', () => {
    expect(
      parsePendingApprovalResponse({ error: 'Request not found or expired' }, requestId)
    ).toEqual({ status: 'error', error: 'Request not found or expired' })
    expect(parsePendingApprovalResponse({ error: '' }, requestId)).toEqual({
      status: 'error',
      error: 'Unable to load this approval request.'
    })
  })

  test('fails closed for mismatched IDs, non-web origins, unknown actions, or invalid data', () => {
    for (const value of [
      response({ id: 'approval-2' }),
      response({ origin: 'chrome-extension://wallet' }),
      response({ action: 'futureSign' }),
      response({ data: null })
    ]) {
      expect(parsePendingApprovalResponse(value, requestId)).toEqual({
        status: 'error',
        error: 'Invalid or unsupported approval request.'
      })
    }
  })

  test('fails closed for malformed runtime responses', () => {
    for (const value of [undefined, null, [], {}, { request: null }]) {
      expect(parsePendingApprovalResponse(value, requestId).status).toBe('error')
    }
  })

  test('keeps a valid approval favicon and drops an invalid one', () => {
    expect(
      presentDAppSite('https://dapp.example', { favicon: 'https://dapp.example/icon.png' })
    ).toMatchObject({
      origin: 'https://dapp.example',
      favicon: 'https://dapp.example/icon.png'
    })
    expect(
      presentDAppSite('https://dapp.example', {
        favicon: 'data:image/png;base64,abc'
      })
    ).toMatchObject({ favicon: 'data:image/png;base64,abc' })
    expect(
      presentDAppSite('https://dapp.example', { favicon: 'javascript:alert(1)' })?.favicon
    ).toBeUndefined()
    expect(
      presentDAppSite('https://dapp.example', { favicon: 'data:text/html,hi' })?.favicon
    ).toBeUndefined()
  })
})
