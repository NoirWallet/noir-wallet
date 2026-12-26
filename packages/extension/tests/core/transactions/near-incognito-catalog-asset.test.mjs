import { test } from 'node:test'
import { expect } from '@playwright/test'

import { nearFungibleAssetId } from '../../../src/core/chains/near/near-portfolio-assets.ts'
import { selectDefaultTransferAssetId } from '../../../src/services/confidential/private-balance-transfer.ts'
import { isNearIncognitoCatalogAsset } from '../../../src/services/confidential/shield-transfer.ts'

const NEAR_CHAIN_ID = 'near:mainnet'

function holding(contractId, decimals, symbol) {
  return {
    asset: {
      asset: {
        id: nearFungibleAssetId(NEAR_CHAIN_ID, contractId),
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: contractId,
        kind: 'token'
      },
      metadata: { name: symbol, symbol, decimals },
      balance: { mainRaw: '1000' }
    },
    chain: { chain: { id: NEAR_CHAIN_ID, family: 'near' } }
  }
}

function catalogToken(assetId, decimals, symbol) {
  return {
    assetId,
    blockchain: 'near',
    decimals,
    price: 0,
    priceUpdatedAt: '1970-01-01T00:00:00.000Z',
    symbol
  }
}

test('Deposit defaults skip a funded NEAR token that 1Click does not list', () => {
  const previous = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  try {
    const xrhea = holding('xtoken.rhealab.near', 18, 'XRHEA')
    const usdt = holding('usdt.tether-token.near', 6, 'USDT')
    const zec = holding('zec.omft.near', 8, 'ZEC')
    const tokens = [
      catalogToken('nep141:usdt.tether-token.near', 6, 'USDT'),
      catalogToken('1cs_v1:near:nep141:zec.omft.near', 8, 'ZEC'),
      catalogToken('nep141:zec.omft.near', 8, 'ZEC')
    ]
    const operable = [xrhea, usdt, zec].filter(item =>
      isNearIncognitoCatalogAsset(item.asset, [], tokens, 'mainnet')
    )
    expect(operable.map(item => item.asset.metadata.symbol)).toEqual(['USDT', 'ZEC'])
    expect(
      selectDefaultTransferAssetId({
        assets: operable,
        from: 'public',
        to: 'private',
        eligibleChainIds: [],
        nearChainIds: [NEAR_CHAIN_ID]
      })
    ).toBe(usdt.asset.asset.id)
    expect(isNearIncognitoCatalogAsset(zec.asset, [], [tokens[2]], 'mainnet')).toBe(false)
  } finally {
    if (previous === undefined) delete globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
    else globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previous
  }
})
