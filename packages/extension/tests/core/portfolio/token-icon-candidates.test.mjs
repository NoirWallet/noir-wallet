import { test } from 'node:test'
import { expect } from '@playwright/test'

import { getTokenIconCandidates } from '../../../src/services/tokens/token-icon-candidates.ts'
import {
  clearTokenIconUrlFailure,
  hasTokenIconUrlFailed,
  recordTokenIconUrlFailure
} from '../../../src/services/tokens/token-icon-failure-cache.ts'

test('leaves native assets without metadata images to the neutral placeholder', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        contractAddress: null,
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'avax',
        contractAddress: null,
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        icon: null
      }
    })
  ).toEqual([])
})

test('keeps provider and supplied CoinGecko metadata in order', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        contractAddress: null,
        icon: 'https://tokens.example/btc.png'
      }
    })
  ).toEqual(['https://tokens.example/btc.png'])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'eth',
        contractAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        icon: null,
        coingeckoIcon:
          'https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694'])
})

test('does not derive contract image URLs and accepts supplied CoinGecko metadata', () => {
  const retiredUrl = 'https://assets-cdn.trustwallet.com/blockchains/ethereum/info/logo.png'
  for (const icon of [
    retiredUrl,
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/info/logo.png',
    `https://history.example/token-icon?source=${encodeURIComponent(retiredUrl)}`
  ]) {
    expect(getTokenIconCandidates({ icon, token: { icon, blockchain: 'eth' } })).toEqual([])
  }
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'sol',
        contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'fogo',
        contractAddress: 'token-address',
        icon: null,
        coingeckoIcon:
          'https://coin-images.coingecko.com/coins/images/54725/large/fogo.png?1749218789'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/54725/large/fogo.png?1749218789'])
})

test('ignores stale bundled icon URLs in persisted token metadata', () => {
  const assetId = 'eip155:1/slip44:60'
  const [primaryIcon] = getTokenIconCandidates({ assetId })
  const bundledIcon = 'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png'
  expect(
    getTokenIconCandidates({
      assetId,
      icon: '/icons/chains/ethereum.svg',
      token: { blockchain: 'eth', contractAddress: null, icon: 'chrome-extension://old/eth.svg' }
    })
  ).toEqual([primaryIcon, bundledIcon])
})

test('uses trusted built-in native assets only for a branded fallback', () => {
  expect(
    getTokenIconCandidates({
      assetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
      blockchain: 'solana'
    })
  ).toHaveLength(1)

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/slip44:397',
      blockchain: 'near'
    })
  ).toHaveLength(1)

  expect(
    getTokenIconCandidates({
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      blockchain: 'sol'
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/nep141:token%5Fcontract.near',
      blockchain: 'near'
    })
  ).toEqual([])
})

test('prefers the bundled native NEAR icon over provider artwork', () => {
  const whiteNear = 'https://ref-new-1.s3.amazonaws.com/token/7ed44e2efd01104e008d40a3a2269240.jpg'
  const greenProvider =
    'https://ref-new-1.s3.amazonaws.com/token/30c6d25381569047197b438656d22c7b.jpg'
  const bundledNear =
    'https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367'
  const wrappedToken = {
    blockchain: 'near',
    contractAddress: 'wrap.near',
    icon: whiteNear,
    isNative: false
  }
  const nativeToken = {
    blockchain: 'near',
    contractAddress: null,
    icon: whiteNear,
    isNative: true
  }

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/slip44:397',
      icon: whiteNear,
      token: nativeToken
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: 'nep141:wrap.near',
      icon: greenProvider,
      token: { ...wrappedToken, icon: greenProvider }
    })[0]
  ).toBe(whiteNear)
  expect(
    getTokenIconCandidates({
      assetId: 'nep141:wrap.near',
      icon: whiteNear,
      token: wrappedToken
    }).filter(icon => icon === whiteNear)
  ).toEqual([whiteNear])
  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/nep141:wrap.near',
      icon: bundledNear
    })[0]
  ).toBe(whiteNear)
  expect(
    getTokenIconCandidates({
      assetId: 'nep141:wrap.near',
      icon: whiteNear
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: 'nep141:wrap.near',
      icon: whiteNear,
      token: wrappedToken,
      nativeReceipt: true
    })[0]
  ).toBe(bundledNear)

  const pancakeNear =
    'https://tokens.pancakeswap.finance/images/0x1Fa4a73a3F0133f0025378af00236f3aBDEE5D63.png'
  const bnbNearAssetId = 'eip155:56/erc20:0x1fa4a73a3f0133f0025378af00236f3abdee5d63'
  const bnbNearProtocolId = 'nep141:bnb-0x1fa4a73a3f0133f0025378af00236f3abdee5d63.omdep.near'
  expect(
    getTokenIconCandidates({
      assetId: bnbNearAssetId,
      symbol: 'NEAR',
      icon: pancakeNear
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: bnbNearProtocolId,
      icon: pancakeNear,
      token: {
        blockchain: 'bsc',
        contractAddress: '0x1Fa4a73a3F0133f0025378af00236f3aBDEE5D63',
        icon: pancakeNear
      }
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: 'eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
      icon: pancakeNear
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/6319/large/usdc.png', pancakeNear])
})

test('uses a cached CoinGecko metadata icon without deriving another image URL', () => {
  expect(
    getTokenIconCandidates({
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      blockchain: 'sol',
      icon: 'https://coin-images.coingecko.com/coins/images/6319/large/usdc.png'
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/6319/large/usdc.png'])
})

test('does not load token icons directly from public IPFS gateways', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'sol',
        contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
        icon: 'https://ipfs.io/ipfs/bafy-token/icon.png',
        coingeckoIcon: 'https://coin-images.coingecko.com/coins/images/1/large/token.png'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/1/large/token.png'])
})

test('shares failed icon URLs across component instances and retries them after expiry', () => {
  const url = 'https://tokens.example/missing.png'
  clearTokenIconUrlFailure(url)
  recordTokenIconUrlFailure(url, 1_000)
  expect(hasTokenIconUrlFailed(url, 1_001)).toBe(true)
  expect(hasTokenIconUrlFailed(url, 5 * 60 * 1000 + 1_001)).toBe(false)
})
