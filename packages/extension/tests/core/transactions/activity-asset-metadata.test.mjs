import { test } from 'node:test'
import { expect } from '@playwright/test'

import { DEFAULT_CHAIN_ENDPOINT_SETTINGS } from '../../../src/core/chains/chain-endpoint-settings.ts'
import {
  buildActivityPresentationCatalog,
  mergeActivityAssetMetadata
} from '../../../src/services/activity/activity-presentation-catalog.ts'
import {
  getActivityDetailTitle,
  getActivityDisplayChanges,
  getActivityRowTextPresentation,
  resolveActivityDisplayAmount
} from '../../../src/services/activity/multichain-activity-presentation.ts'
import { getActivityInteractionPresentation } from '../../../src/services/activity/activity-interaction-adapters.ts'

const chainId = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const assetId = `${chainId}/token:${mint}`

test('uses Portfolio metadata for dynamically discovered Solana Activity assets', () => {
  const portfolioAsset = Object.freeze({
    asset: Object.freeze({
      id: assetId,
      chainId,
      namespace: 'token',
      reference: mint,
      kind: 'token'
    }),
    metadata: Object.freeze({ name: 'USD Coin', symbol: 'USDC', decimals: 6 }),
    source: 'protocol',
    balance: Object.freeze({
      totalRaw: '60876028',
      spendableRaw: '60876028',
      availableRaw: '60876028',
      pendingRaw: '0'
    }),
    chainAccountIds: Object.freeze([]),
    freshness: 'fresh',
    updatedAt: 1
  })
  const portfolio = Object.freeze({
    scope: Object.freeze({ keyDomainId: 'wallet-domain', accountId: 'account-1' }),
    status: 'ready',
    chains: Object.freeze([]),
    assets: Object.freeze([portfolioAsset]),
    ignoredAssetCount: 0
  })

  const metadata = mergeActivityAssetMetadata([], portfolio)

  expect(metadata.get(assetId)).toMatchObject({
    asset: { id: assetId },
    metadata: { symbol: 'USDC', decimals: 6 }
  })
})

test('formats an rNEAR send after its balance leaves Portfolio', () => {
  const rnearAssetId = 'near:mainnet/nep141:lst.rhealab.near'
  const amountRaw = '100000000000000000000000'
  const { assetMetadata } = buildActivityPresentationCatalog({
    network: 'mainnet',
    endpointSettings: DEFAULT_CHAIN_ENDPOINT_SETTINGS,
    userEvmAssets: [],
    catalogTokens: [],
    portfolio: null
  })
  const amount = { assetId: rnearAssetId, amountRaw }
  const display = resolveActivityDisplayAmount(amount, assetMetadata)
  const item = {
    id: 'transaction:near:rnear',
    source: 'wallet-v2',
    scope: { keyDomainId: 'wallet-domain', accountId: 'account-1' },
    kind: 'transfer',
    status: 'final',
    snapshot: {
      schemaVersion: 1,
      direction: 'outgoing',
      primaryAmount: amount,
      sender: { chainId: 'near:mainnet', address: 'yovavop2044.near' },
      recipient: { chainId: 'near:mainnet', address: 'dasepog1979.near' }
    },
    segments: [],
    completeness: 'complete',
    createdAt: 1,
    updatedAt: 1
  }

  expect(display).toMatchObject({
    symbol: 'rNEAR',
    formatted: '0.1'
  })
  expect(
    getActivityRowTextPresentation(item, display?.symbol, undefined, 'NEAR', 'near:mainnet', {
      viewedDomain: 'public'
    })
  ).toEqual({
    title: 'Send rNEAR',
    subtitle: 'To dasepog1979.near'
  })
})

test('formats a detected NEAR token transfer after its balance leaves Portfolio', () => {
  const tokenId = 'near:mainnet/nep141:token.example.near'
  const { assetMetadata } = buildActivityPresentationCatalog({
    network: 'mainnet',
    endpointSettings: DEFAULT_CHAIN_ENDPOINT_SETTINGS,
    userEvmAssets: [],
    catalogTokens: [],
    portfolio: null,
    detectedNearAssets: [
      {
        assetId: tokenId,
        chainId: 'near:mainnet',
        contractId: 'token.example.near',
        metadata: { name: 'Example', symbol: 'EXM', decimals: 18 }
      }
    ]
  })

  expect(
    resolveActivityDisplayAmount(
      { assetId: tokenId, amountRaw: '1500000000000000000' },
      assetMetadata
    )
  ).toMatchObject({
    symbol: 'EXM',
    formatted: '1.5'
  })
})

test('formats a detected ERC-20 transfer after its balance leaves Portfolio', () => {
  const chainId = 'eip155:80094'
  const contractAddress = `0x${'7'.repeat(40)}`
  const tokenId = `${chainId}/erc20:${contractAddress}`
  const metadata = mergeActivityAssetMetadata([], null, [
    {
      assetId: tokenId,
      chainId,
      contractAddress,
      metadata: { name: 'USD0', symbol: 'USD0', decimals: 6 },
      detectedAt: 1,
      lastSeenAt: 2
    }
  ])
  const amount = { assetId: tokenId, amountRaw: '550431' }
  expect(resolveActivityDisplayAmount(amount, metadata)).toMatchObject({
    symbol: 'USD0',
    formatted: '0.5504'
  })

  const call = {
    kind: 'contract-call',
    source: 'wallet-v2',
    status: 'final',
    snapshot: { direction: 'contract' },
    segments: [
      {
        role: 'origin',
        status: 'final',
        target: { kind: 'onchain', chainId },
        evidence: {
          transactionHash: `0x${'a'.repeat(64)}`,
          assetEffects: {
            source: 'receipt',
            completeness: 'partial',
            changes: [{ ...amount, direction: 'outgoing' }]
          }
        }
      }
    ]
  }
  expect(
    getActivityDetailTitle(call, getActivityInteractionPresentation(call, chainId)?.title)
  ).toBe('Contract interaction')
  expect(getActivityDisplayChanges(call, metadata)).toMatchObject([
    { symbol: 'USD0', value: '0.550431', direction: 'outgoing', isRaw: false }
  ])
})

test('formats a NEAR USDT receive from the swap catalog when Portfolio has no balance', () => {
  const assetId = 'near:mainnet/nep141:usdt.tether-token.near'
  const { assetMetadata } = buildActivityPresentationCatalog({
    network: 'mainnet',
    endpointSettings: DEFAULT_CHAIN_ENDPOINT_SETTINGS,
    userEvmAssets: [],
    portfolio: null,
    catalogTokens: [
      {
        assetId: 'nep141:usdt.tether-token.near',
        blockchain: 'near',
        contractAddress: 'usdt.tether-token.near',
        decimals: 6,
        price: 1,
        priceUpdatedAt: '2026-12-07T00:00:00.000Z',
        symbol: 'USDT'
      }
    ]
  })

  expect(
    resolveActivityDisplayAmount({ assetId, amountRaw: '10000' }, assetMetadata)
  ).toMatchObject({
    symbol: 'USDT',
    formatted: '0.01'
  })
})
