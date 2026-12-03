import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  evmGasPaymentReviewAction,
  isEvmGasPaymentSurfaceEnabled,
  resolveEvmGasPaymentCandidates,
  selectEvmGasPayment
} from '../../../../src/popup/services/evm-gas-payment.ts'

const CHAIN_ID = 'eip155:84532'
const USDC = '0x1111111111111111111111111111111111111111'
const USDT = '0x2222222222222222222222222222222222222222'

function token(address, symbol, priority, decimals = 6) {
  return { address, symbol, decimals, priority }
}

function portfolioAsset(address, { symbol, decimals = 6, balanceRaw = '1000000' } = {}) {
  return {
    id: `${CHAIN_ID}/erc20:${address}`,
    chainId: CHAIN_ID,
    namespace: 'erc20',
    reference: address,
    decimals,
    symbol,
    balanceRaw
  }
}

function candidatesFor(tokens, assets) {
  return resolveEvmGasPaymentCandidates(CHAIN_ID, tokens, assets)
}

function select(overrides) {
  return selectEvmGasPayment({
    manual: null,
    nativeBalanceRaw: '0',
    nativeEstimateInsufficient: false,
    transferAssetId: `${CHAIN_ID}/erc20:${USDC}`,
    transferAmountRaw: '100',
    candidates: [],
    quotes: {},
    quotesReady: true,
    degraded: false,
    ...overrides
  })
}

test.describe('selectEvmGasPayment', () => {
  const tokens = [token(USDC, 'USDC', 2), token(USDT, 'USDT', 1)]
  const assets = [
    portfolioAsset(USDC, { symbol: 'USDC', balanceRaw: '1000000' }),
    portfolioAsset(USDT, { symbol: 'USDT', balanceRaw: '1000000' })
  ]
  const candidates = candidatesFor(tokens, assets)
  const usdcId = candidates.find(candidate => candidate.symbol === 'USDC').assetId
  const usdtId = candidates.find(candidate => candidate.symbol === 'USDT').assetId

  test('keeps ETH when the native balance can pay the fee', () => {
    const result = select({
      nativeBalanceRaw: '1000000000000000',
      candidates,
      quotes: {
        [usdcId]: { feeRaw: '1' },
        [usdtId]: { feeRaw: '1' }
      }
    })
    expect(result).toEqual({ selection: { kind: 'native' }, manualInvalid: false })
  })

  test('preselects a funded token when the ETH balance is zero and quotes are pending', () => {
    const result = select({
      candidates,
      quotesReady: false,
      transferAssetId: 'eip155:84532/slip44:60'
    })
    expect(result.selection).toEqual({ kind: 'token', assetId: usdtId })
  })

  test('selects a token when native estimation failed for insufficient balance', () => {
    const result = select({
      nativeBalanceRaw: '1000',
      nativeEstimateInsufficient: true,
      candidates,
      quotes: {
        [usdcId]: { feeRaw: '500000' },
        [usdtId]: { feeRaw: '400000' }
      }
    })
    expect(result.selection).toEqual({ kind: 'token', assetId: usdcId })
  })

  test('keeps a manual token while ETH is still sufficient', () => {
    const result = select({
      manual: { kind: 'token', assetId: usdtId },
      nativeBalanceRaw: '1000000000000000',
      candidates,
      quotes: { [usdtId]: { feeRaw: '10' } }
    })
    expect(result).toEqual({
      selection: { kind: 'token', assetId: usdtId },
      manualInvalid: false
    })
  })

  test('keeps a manual choice and reports it when the token is no longer usable', () => {
    const missing = select({
      manual: { kind: 'token', assetId: usdcId },
      candidates: candidates.filter(candidate => candidate.assetId !== usdcId)
    })
    expect(missing).toEqual({
      selection: { kind: 'token', assetId: usdcId },
      manualInvalid: true
    })

    const uncovered = select({
      manual: { kind: 'token', assetId: usdtId },
      candidates,
      quotes: { [usdtId]: { feeRaw: '2000000' } }
    })
    expect(uncovered.manualInvalid).toBe(true)
    expect(uncovered.selection).toEqual({ kind: 'token', assetId: usdtId })
  })

  test('follows the lowest priority number when several tokens cover the fee', () => {
    const result = select({
      transferAssetId: 'eip155:84532/slip44:60',
      candidates,
      quotes: {
        [usdcId]: { feeRaw: '10' },
        [usdtId]: { feeRaw: '10' }
      }
    })
    expect(result.selection).toEqual({ kind: 'token', assetId: usdtId })
  })

  test('prefers the sent asset when its balance covers the amount plus the fee', () => {
    const preferred = select({
      transferAmountRaw: '100',
      candidates,
      quotes: {
        [usdcId]: { feeRaw: '50' },
        [usdtId]: { feeRaw: '10' }
      }
    })
    expect(preferred.selection).toEqual({ kind: 'token', assetId: usdcId })

    const insufficientForBoth = select({
      transferAmountRaw: '900000',
      candidates,
      quotes: {
        [usdcId]: { feeRaw: '200000' },
        [usdtId]: { feeRaw: '10' }
      }
    })
    expect(insufficientForBoth.selection).toEqual({ kind: 'token', assetId: usdtId })
  })

  test('excludes a configured token whose decimals do not match the portfolio asset', () => {
    const resolved = candidatesFor(
      [token(USDC, 'USDC', 0, 6)],
      [portfolioAsset(USDC, { symbol: 'USDC', decimals: 18, balanceRaw: '1000000' })]
    )
    expect(resolved).toEqual([])
    expect(
      select({
        nativeBalanceRaw: '0',
        candidates: resolved
      }).selection
    ).toEqual({ kind: 'native' })
  })
})

test.describe('evm gas payment surface', () => {
  const enabled = {
    originConfigured: true,
    chainEnabled: true,
    accountKind: 'software',
    sourceMode: 'main',
    sendPrivately: false,
    assetBlocked: false
  }

  test('stays on the public software send path', () => {
    expect(isEvmGasPaymentSurfaceEnabled(enabled)).toBe(true)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, accountKind: 'hardware' })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, accountKind: 'private-key' })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, sourceMode: 'private' })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, sendPrivately: true })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, assetBlocked: true })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, originConfigured: false })).toBe(false)
    expect(isEvmGasPaymentSurfaceEnabled({ ...enabled, chainEnabled: false })).toBe(false)
  })
})

test.describe('evm gas payment review action', () => {
  const noop = () => undefined

  test('maps expiry, prepare failure, and a higher fee to the review button', () => {
    expect(
      evmGasPaymentReviewAction({
        phase: 'expired',
        onConfirm: noop,
        onRefresh: noop,
        onAcceptFee: noop
      }).confirmLabel
    ).toBe('Get new quote')
    expect(
      evmGasPaymentReviewAction({
        phase: 'prepare-failed',
        onConfirm: noop,
        onRefresh: noop,
        onAcceptFee: noop
      }).confirmLabel
    ).toBe('Try again')
    const changed = evmGasPaymentReviewAction({
      phase: 'fee-changed',
      onConfirm: noop,
      onRefresh: noop,
      onAcceptFee: noop
    })
    expect(changed.confirmLabel).toBe('Accept new fee')
    expect(changed.confirmTone).toBe('warning')
    const ready = evmGasPaymentReviewAction({
      phase: 'ready',
      onConfirm: noop,
      onRefresh: noop,
      onAcceptFee: noop
    })
    expect(ready.confirmLabel).toBe('Confirm')
    expect(ready.confirmTone).toBe('default')
  })
})
