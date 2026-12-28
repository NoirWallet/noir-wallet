import assert from 'node:assert/strict'
import { it } from 'node:test'
import { formatSwapReceiveSymbol } from '../../../src/lib/swap-receive-symbol.ts'
import { getSwapDestinationTokens } from '../../../src/services/swap/swap-token-selection.ts'

const wrappedNear = {
  blockchain: 'near',
  rheaChainId: 'near',
  assetId: 'nep141:wrap.near',
  rheaAddress: 'wrap.near',
  contractAddress: 'wrap.near',
  symbol: 'wNEAR',
  isNative: false
}
const nativeNear = {
  ...wrappedNear,
  symbol: 'NEAR',
  contractAddress: null,
  isNative: true
}
const usdc = {
  blockchain: 'eth',
  rheaChainId: '1',
  assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  rheaAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  symbol: 'USDC (deprecated)',
  isNative: false
}

it('shows a NEAR-chain wrap.near receipt as NEAR and leaves the quote token unchanged', () => {
  assert.equal(formatSwapReceiveSymbol(wrappedNear), 'NEAR')
  assert.equal(formatSwapReceiveSymbol(nativeNear), 'NEAR')
  assert.equal(
    formatSwapReceiveSymbol({ ...wrappedNear, blockchain: 'eth', rheaChainId: '1' }),
    'wNEAR'
  )
  assert.equal(formatSwapReceiveSymbol({ symbol: 'wNEAR', assetId: 'nep141:wrap.near' }), 'NEAR')
  assert.equal(formatSwapReceiveSymbol(usdc), 'USDC')
  assert.equal(
    formatSwapReceiveSymbol({
      symbol: 'wNEAR',
      blockchain: 'near',
      assetId: 'nep141:other.near',
      rheaAddress: 'other.near'
    }),
    'wNEAR'
  )
  assert.equal(wrappedNear.symbol, 'wNEAR')
  assert.equal(wrappedNear.isNative, false)
  assert.equal(wrappedNear.rheaAddress, 'wrap.near')
})

it('keeps native NEAR and wNEAR as distinct quote destinations', () => {
  const nearSource = { ...usdc, blockchain: 'near', rheaChainId: 'near', symbol: 'USDC' }
  const destinations = getSwapDestinationTokens(
    nearSource,
    [nearSource, nativeNear, wrappedNear],
    []
  )
  assert.deepEqual(
    destinations.filter(token => token.assetId === 'nep141:wrap.near').map(token => token.isNative),
    [true, false]
  )
})
