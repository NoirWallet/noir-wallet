import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../../src/core/chains/registry/index.ts'
import { createIntentsWalletAssetCatalog } from '../../../../src/services/tokens/intents-wallet-assets.ts'
import { createNearTransferGraph } from '../../../../src/infrastructure/chains/near/index.ts'

const chains = createInitialProductChainRegistry('testnet')
const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))

test('creates a NEAR transfer graph with the protocol maximum fee', () => {
  const prepared = {
    chainId: 'near:testnet',
    accountIndex: 0,
    signerId: '00'.repeat(32),
    publicKey: `ed25519:${'1'.repeat(32)}`,
    receiverId: 'alice.testnet',
    depositYocto: '2000000000000000000000000',
    estimatedFeeYocto: '44636512500000000000',
    expectedFeeYocto: '44636512500000000000',
    maximumFeeYocto: '446365125000000000000',
    storageReserveYocto: '1000000000000000000000',
    totalRequiredYocto: '2001446365125000000000000',
    transaction: {
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId: '00'.repeat(32),
      receiverId: 'alice.testnet',
      nonce: '42',
      blockHash: '11111111111111111111111111111111',
      actions: [{ type: 'transfer', depositYocto: '2000000000000000000000000' }]
    }
  }
  const graph = createNearTransferGraph({
    prepared,
    scope: { keyDomainId: 'key-domain:test', accountId: 'account:test' },
    transactionId: 'transaction:near:test',
    segmentId: 'segment:near:test',
    assets,
    createdAt: 1000
  })
  expect(graph.root.intent).toEqual({
    schemaVersion: 1,
    direction: 'outgoing',
    primaryAmount: {
      assetId: 'near:testnet/slip44:397',
      amountRaw: prepared.depositYocto,
      metadata: { name: 'NEAR', symbol: 'NEAR', decimals: 24 }
    },
    feeLimit: {
      assetId: 'near:testnet/slip44:397',
      amountRaw: prepared.maximumFeeYocto
    },
    networkFee: {
      assetId: 'near:testnet/slip44:397',
      amountRaw: prepared.expectedFeeYocto
    },
    sender: { chainId: 'near:testnet', address: prepared.signerId },
    recipient: { chainId: 'near:testnet', address: prepared.receiverId }
  })
  expect(graph.segments[0]).toMatchObject({
    status: 'prepared',
    target: { kind: 'onchain', chainId: 'near:testnet' },
    evidence: { requiredConfirmations: 1 }
  })
})

test('stores rNEAR display metadata on a NEAR token transfer graph', () => {
  const catalog = createIntentsWalletAssetCatalog([], 'mainnet')
  const mainnetChains = createInitialProductChainRegistry('mainnet')
  const mainnetAssets = createAssetRegistry(mainnetChains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    ...catalog.definitions
  ])
  const prepared = {
    kind: 'token',
    chainId: 'near:mainnet',
    accountIndex: 0,
    assetId: 'near:mainnet/nep141:lst.rhealab.near',
    signerId: 'yovavop2044.near',
    publicKey: `ed25519:${'1'.repeat(32)}`,
    recipientId: 'dasepog1979.near',
    contractId: 'lst.rhealab.near',
    amountRaw: '100000000000000000000000',
    estimatedFeeYocto: '44636512500000000000',
    expectedFeeYocto: '44636512500000000000',
    maximumFeeYocto: '446365125000000000000',
    storageReserveYocto: '0',
    totalRequiredYocto: '100044636512500000000000',
    transaction: {
      chainId: 'near:mainnet',
      accountIndex: 0,
      signerId: 'yovavop2044.near',
      receiverId: 'lst.rhealab.near',
      nonce: '42',
      blockHash: '11111111111111111111111111111111',
      actions: [
        {
          type: 'functionCall',
          methodName: 'ft_transfer',
          gas: '30000000000000',
          depositYocto: '1'
        }
      ]
    }
  }
  const graph = createNearTransferGraph({
    prepared,
    scope: { keyDomainId: 'key-domain:test', accountId: 'account:test' },
    transactionId: 'transaction:near:rnear',
    segmentId: 'segment:near:rnear',
    assets: mainnetAssets,
    createdAt: 1000
  })

  expect(graph.root.intent.primaryAmount).toEqual({
    assetId: prepared.assetId,
    amountRaw: prepared.amountRaw,
    metadata: { name: 'rNEAR', symbol: 'rNEAR', decimals: 24 }
  })
})
