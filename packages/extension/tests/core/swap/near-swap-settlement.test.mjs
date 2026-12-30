import assert from 'node:assert/strict'
import { it } from 'node:test'
import { resolveNearSwapSettlement } from '../../../src/core/chains/near/near-swap-settlement.ts'
import { buildLiveSwapQuoteRequest } from '../../../src/popup/services/swap-page-model.ts'
import { serializeQuoteRequest } from '../../../src/core/services/rhea-swap/rhea-swap-protocol.ts'

const wrap = {
  chain: 'near',
  assetId: 'nep141:wrap.near',
  rheaAddress: 'wrap.near',
  decimals: 24
}

const nativeNear = {
  ...wrap,
  contractAddress: null,
  isNative: true,
  symbol: 'NEAR'
}

const wrappedNear = {
  ...wrap,
  contractAddress: 'wrap.near',
  isNative: false,
  symbol: 'wNEAR'
}

const usdc = {
  chain: '1',
  assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  rheaAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  contractAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  isNative: false,
  symbol: 'USDC',
  decimals: 6
}

it('settles NEAR and wNEAR directly and keeps other Rhea inputs distinct', () => {
  assert.deepEqual(resolveNearSwapSettlement(nativeNear, wrappedNear), { kind: 'direct-wrap' })
  assert.deepEqual(resolveNearSwapSettlement(wrappedNear, nativeNear), { kind: 'direct-unwrap' })
  assert.deepEqual(resolveNearSwapSettlement(nativeNear, usdc), {
    kind: 'rhea',
    input: 'full-native'
  })
  assert.deepEqual(resolveNearSwapSettlement(wrappedNear, usdc), {
    kind: 'rhea',
    input: 'spend-wrapped'
  })
  assert.deepEqual(resolveNearSwapSettlement(usdc, nativeNear), { kind: 'rhea', input: 'other' })
  assert.deepEqual(resolveNearSwapSettlement(usdc, wrappedNear), { kind: 'unavailable' })
})

it('keeps NEAR and wNEAR quote caches apart without sending isNative to Rhea', () => {
  const fields = {
    blockchain: 'near',
    rheaChainId: 'near',
    assetId: 'nep141:wrap.near',
    rheaAddress: 'wrap.near',
    decimals: 24,
    price: 1,
    priceUpdatedAt: '2026-08-22T00:00:00.000Z',
    sources: []
  }
  const input = {
    amountIn: '1',
    slippage: 1,
    refundAddress: 'alice.near',
    recipientAddress: 'alice.near',
    blocked: false
  }
  const nativeQuote = buildLiveSwapQuoteRequest({
    ...input,
    tokenIn: { ...fields, symbol: 'NEAR', contractAddress: null, isNative: true },
    tokenOut: usdcToken()
  })
  const wrappedQuote = buildLiveSwapQuoteRequest({
    ...input,
    tokenIn: { ...fields, symbol: 'wNEAR', contractAddress: 'wrap.near', isNative: false },
    tokenOut: usdcToken()
  })
  assert.notEqual(nativeQuote.scopeKey, wrappedQuote.scopeKey)
  assert.notEqual(nativeQuote.key, wrappedQuote.key)
  assert.deepEqual(
    serializeQuoteRequest(nativeQuote.request),
    serializeQuoteRequest(wrappedQuote.request)
  )
  assert.equal(JSON.stringify(serializeQuoteRequest(nativeQuote.request)).includes('isNative'), false)
})

function usdcToken() {
  return {
    blockchain: 'eth',
    rheaChainId: '1',
    assetId: usdc.assetId,
    rheaAddress: usdc.rheaAddress,
    contractAddress: usdc.contractAddress,
    decimals: 6,
    isNative: false,
    symbol: 'USDC',
    price: 1,
    priceUpdatedAt: '2026-08-22T00:00:00.000Z',
    sources: []
  }
}
