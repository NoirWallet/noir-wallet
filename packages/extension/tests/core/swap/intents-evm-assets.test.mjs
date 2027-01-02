import { test } from 'node:test'
import { expect } from '@playwright/test'
import { getEvmNetworkConfigs, getKnownEvmNetworkIdentities } from '../../../src/config/networks.ts'
import { resolveManagedIntentsAssets } from '../../../src/services/tokens/intents-managed-assets.ts'
import {
  buildManagedTokenRows,
  filterManagedTokenRows
} from '../../../src/services/tokens/managed-token-list.ts'
import { resolveIntentsEvmAssets } from '../../../src/services/tokens/intents-evm-assets.ts'
import { resolveIntentsEvmChainId } from '../../../src/core/chains/intents-assets.ts'

const updatedAt = '2026-08-25T00:00:00.000Z'

test('uses the registered BNB Chain USDC when the Intents catalog lists its contract', () => {
  const networks = getEvmNetworkConfigs('mainnet')
  const contractAddress = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const catalogAssets = resolveManagedIntentsAssets(
    [
      {
        assetId: `nep141:bnb-${contractAddress}.omdep.near`,
        blockchain: 'bnb',
        contractAddress,
        symbol: 'USDC',
        decimals: 18,
        price: 1,
        priceUpdatedAt: updatedAt
      }
    ],
    'mainnet',
    networks
  )
  const rows = buildManagedTokenRows({
    networks,
    userAssets: [],
    detectedAssets: [],
    catalogAssets,
    protocolAssetIds: new Set()
  })
  expect(rows.filter(row => row.reference === contractAddress)).toEqual([
    expect.objectContaining({
      assetId: `eip155:56/erc20:${contractAddress}`,
      source: 'bundled',
      registered: true,
      metadata: { name: 'USD Coin', symbol: 'USDC', decimals: 18 }
    })
  ])
})

test('resolves an EVM chain alias without requiring Token contract metadata', () => {
  const networks = getEvmNetworkConfigs('mainnet')
  expect(resolveIntentsEvmChainId(' BSC ', networks)).toBe('eip155:56')
  expect(resolveIntentsEvmChainId('near', networks)).toBeNull()
})

test('maps only canonical supported Intents ERC-20 assets to wallet AssetIds', () => {
  const assets = resolveIntentsEvmAssets(
    [
      {
        assetId: 'eth-usdt',
        blockchain: 'ethereum',
        contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        decimals: 6,
        icon: 'https://assets.example/usdt.png',
        price: 1,
        priceUpdatedAt: updatedAt,
        symbol: 'USDT'
      },
      {
        assetId: 'arb-usdc',
        blockchain: 'arb',
        contractAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
        decimals: 6,
        price: 1,
        priceUpdatedAt: updatedAt,
        symbol: 'USDC'
      },
      {
        assetId: 'near-usdt',
        blockchain: 'near',
        contractAddress: 'usdt.tether-token.near',
        decimals: 6,
        price: 1,
        priceUpdatedAt: updatedAt,
        symbol: 'USDT'
      }
    ],
    getEvmNetworkConfigs('mainnet')
  )

  expect(assets).toEqual([
    expect.objectContaining({
      assetId: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7',
      chainId: 'eip155:1',
      symbol: 'USDT'
    }),
    expect.objectContaining({
      assetId: 'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831',
      chainId: 'eip155:42161',
      symbol: 'USDC'
    })
  ])
})

test('prefers the current BSC representation when a deprecated row shares its contract', () => {
  const contractAddress = '0x55d398326f99059ff775485246999027b3197955'
  const legacy = {
    assetId: 'nep245:v2_1.omni.hot.tg:56_2CMMyVTGZkeyNZTSvS5sarzfir6g',
    blockchain: 'bsc',
    contractAddress,
    decimals: 18,
    price: 1,
    priceUpdatedAt: updatedAt,
    symbol: 'USDT(DEPRECATED)'
  }
  const current = {
    ...legacy,
    assetId: `nep141:bnb-${contractAddress}.omdep.near`,
    symbol: 'USDT'
  }
  expect(
    resolveIntentsEvmAssets([{ ...legacy, symbol: 'USDT' }], getEvmNetworkConfigs('mainnet'))
  ).toEqual([])
  expect(
    resolveIntentsEvmAssets(
      [
        {
          ...legacy,
          assetId: 'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ',
          blockchain: 'op',
          symbol: 'USDC'
        }
      ],
      getKnownEvmNetworkIdentities('mainnet')
    )
  ).toHaveLength(1)
  const assets = resolveIntentsEvmAssets([legacy, current], getEvmNetworkConfigs('mainnet'))
  expect(assets).toHaveLength(1)
  expect(assets[0]).toMatchObject({
    assetId: `eip155:56/erc20:${contractAddress}`,
    protocolAssetId: current.assetId,
    symbol: 'USDT'
  })
  expect(
    resolveManagedIntentsAssets([legacy, current], 'mainnet', getEvmNetworkConfigs('mainnet')).find(
      asset => asset.assetId === `eip155:56/erc20:${contractAddress}`
    )
  ).toMatchObject({ protocolAssetId: current.assetId, symbol: 'USDT' })
})

test('lists searchable NEAR catalog tokens and enables only bundled, held, or chosen rows', () => {
  const usdtId = 'near:mainnet/nep141:usdt.tether-token.near'
  const omftUsdtId = 'near:mainnet/nep141:usdt.omft.near'
  const wrappedId = 'near:mainnet/nep141:wrap.near'
  const nearCatalog = (assetId, reference, symbol) => ({
    protocolAssetId: `nep141:${reference}`,
    assetId,
    chainId: 'near:mainnet',
    namespace: assetId.includes('/slip44:') ? 'slip44' : 'nep141',
    reference,
    blockchain: 'near',
    symbol,
    decimals: symbol === 'USDT' ? 6 : 24,
    management: 'protocol'
  })
  const rows = buildManagedTokenRows({
    networks: [],
    userAssets: [],
    detectedAssets: [],
    catalogAssets: [
      nearCatalog(usdtId, 'usdt.tether-token.near', 'USDT'),
      nearCatalog(wrappedId, 'wrap.near', 'wNEAR'),
      nearCatalog('near:mainnet/slip44:397', '397', 'NEAR'),
      nearCatalog(omftUsdtId, 'usdt.omft.near', 'USDT')
    ],
    protocolAssetIds: new Set([usdtId, wrappedId]),
    enabledAssetIds: new Set([usdtId]),
    nearTokens: [
      {
        assetId: wrappedId,
        chainId: 'near:mainnet',
        contractId: 'wrap.near',
        metadata: { name: 'Wrapped NEAR', symbol: 'wNEAR', decimals: 24 },
        source: 'bundled'
      }
    ]
  })
  const symbols = rows.map(row => row.metadata.symbol)
  expect(symbols.filter(symbol => symbol === 'wNEAR')).toEqual(['wNEAR'])
  expect(rows.find(row => row.assetId === usdtId)).toMatchObject({
    reference: 'usdt.tether-token.near',
    registered: true,
    source: 'intents'
  })
  expect(rows.some(row => row.assetId.endsWith('/slip44:397'))).toBe(false)
  expect(rows.find(row => row.assetId === omftUsdtId)).toMatchObject({
    reference: 'usdt.omft.near',
    registered: false,
    source: 'intents'
  })
  expect(filterManagedTokenRows(rows, 'near:mainnet', 'usdt').map(row => row.assetId)).toEqual([
    usdtId,
    omftUsdtId
  ])
  const idle = buildManagedTokenRows({
    networks: [],
    userAssets: [],
    detectedAssets: [],
    catalogAssets: [nearCatalog(usdtId, 'usdt.tether-token.near', 'USDT')],
    protocolAssetIds: new Set([usdtId]),
    nearTokens: []
  })
  expect(idle.find(row => row.assetId === usdtId)?.registered).toBe(false)
})
