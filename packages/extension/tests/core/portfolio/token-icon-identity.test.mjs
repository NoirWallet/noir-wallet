import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getTokenIconCandidates,
  isBundledEthIconIdentity
} from '../../../src/services/tokens/token-icon-candidates.ts'

const providerIcon = 'https://tokens.example/provider-eth.png'
const ethIcon = 'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png'
const candidates = (assetId, blockchain = 'arb', contractAddress = null) =>
  getTokenIconCandidates({
    assetId,
    token: { blockchain, contractAddress, icon: providerIcon },
    icon: 'https://tokens.example/cached-eth.png'
  })

test('wallet and Swap ETH identities share custom artwork with supplied fallbacks across networks', () => {
  const expected = candidates('eip155:1/slip44:60', 'eth')
  const [primaryIcon, ...fallbacks] = expected
  assert.ok(primaryIcon)
  assert.notEqual(primaryIcon, providerIcon)
  assert.deepEqual(fallbacks, [ethIcon, providerIcon, 'https://tokens.example/cached-eth.png'])
  for (const assetId of [
    'eip155:42161/slip44:60',
    'eip155:8453/slip44:60',
    'eip155:11155111/slip44:60',
    'nep141:eth.omft.near',
    'nep141:arb.omft.near',
    'nep141:base.omft.near',
    'nep245:v2_1.omni.hot.tg:10_11111111111111111111'
  ]) {
    assert.deepEqual(candidates(assetId), expected, assetId)
  }
  assert.deepEqual(
    getTokenIconCandidates({
      assetId: 'nep141:arb.omft.near',
      token: { blockchain: 'arb', contractAddress: null, icon: 'https://tokens.example/to.png' }
    }),
    [primaryIcon, ethIcon, 'https://tokens.example/to.png']
  )
})

test('USDT artwork follows registered wallet and protocol identities, not the symbol', () => {
  const contract = '0x55d398326f99059ff775485246999027b3197955'
  const tether = 'https://coin-images.coingecko.com/coins/images/325/large/Tether.png'
  const catalogIcon = 'https://tokens.example/catalog.png'
  const icon = 'https://tokens.example/metadata.png'
  for (const assetId of [
    `eip155:56/erc20:${contract}`,
    `nep141:bnb-${contract}.omdep.near`,
    'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7',
    'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near'
  ]) {
    assert.deepEqual(getTokenIconCandidates({ assetId, catalogIcon, icon }), [
      tether,
      catalogIcon,
      icon
    ])
  }
  for (const assetId of [
    `eip155:1/erc20:${contract}`,
    'eip155:56/erc20:0x3333333333333333333333333333333333333333'
  ]) {
    assert.deepEqual(getTokenIconCandidates({ assetId, symbol: 'USDT' }), [])
  }
})

test('unknown native identities never use chain badge artwork', () => {
  for (const blockchain of ['eth', 'arb', 'base', 'op', 'btc', 'sol', 'near', 'avax']) {
    const icons = getTokenIconCandidates({ token: { blockchain, contractAddress: null } })
    assert.deepEqual(icons, [], blockchain)
  }
})

test('does not give unrelated native coins or custom contracts the ETH identity', () => {
  for (const [assetId, chain, contract] of [
    ['eip155:196/slip44:60', 'xlayer', null],
    ['eip155:56/slip44:714', 'bsc', null],
    [
      'eip155:42161/erc20:0x3333333333333333333333333333333333333333',
      'arb',
      '0x3333333333333333333333333333333333333333'
    ],
    ['nep141:eth.bridge.near', 'near', 'eth.bridge.near'],
    ['nep141:fake-eth.omft.near', 'eth', null]
  ]) {
    assert.equal(candidates(assetId, chain, contract)[0], providerIcon, assetId)
  }
})

test('a custom EVM native ETH uses ETH artwork only for its exact asset identity', () => {
  assert.equal(isBundledEthIconIdentity('eip155:46630/slip44:60', undefined, 'ETH'), true)
  assert.equal(isBundledEthIconIdentity('eip155:46630/slip44:60', undefined, 'OKB'), false)
  assert.equal(
    isBundledEthIconIdentity(
      'eip155:46630/erc20:0x3333333333333333333333333333333333333333',
      undefined,
      'ETH'
    ),
    false
  )
})
