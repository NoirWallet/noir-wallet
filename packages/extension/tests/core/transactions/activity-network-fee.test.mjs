import { test } from 'node:test'
import { expect } from '@playwright/test'

import { buildActivityTransactionView } from '../../../src/services/activity/activity-transaction-model.ts'

const nearAssetId = 'near:mainnet/slip44:397'
const ethAssetId = 'eip155:1/slip44:60'
const nearMetadata = { name: 'NEAR', symbol: 'NEAR', decimals: 24 }
const ethMetadata = { name: 'Ether', symbol: 'ETH', decimals: 18 }

function activityItem(snapshot) {
  return {
    id: 'tx:activity:fee',
    source: 'wallet-v2',
    scope: { keyDomainId: 'wallet:one', accountId: 'account:one' },
    kind: 'transfer',
    status: 'failed',
    completeness: 'partial',
    createdAt: 1,
    updatedAt: 1,
    segments: [],
    snapshot: { schemaVersion: 1, direction: 'outgoing', ...snapshot }
  }
}

function view(snapshot) {
  return buildActivityTransactionView({
    item: activityItem(snapshot),
    network: 'mainnet',
    assetMetadata: new Map(),
    chainMetadata: new Map()
  })
}

test('activity network fee shows the expected burn ahead of the prepaid maximum', () => {
  const both = view({
    networkFee: {
      assetId: nearAssetId,
      amountRaw: '627000000000000000000',
      metadata: nearMetadata
    },
    feeLimit: {
      assetId: nearAssetId,
      amountRaw: '130100000000000000000000',
      metadata: nearMetadata
    }
  })
  expect(both.fee).toEqual({ value: '0.000627', symbol: 'NEAR', label: 'Network fee' })

  const evmLimit = view({
    evm: {
      schemaVersion: 1,
      nonce: '1',
      maxFeePerGasWei: '1',
      maxPriorityFeePerGasWei: '1',
      gasLimit: '21000'
    },
    feeLimit: {
      assetId: ethAssetId,
      amountRaw: '1000000000000000',
      metadata: ethMetadata
    }
  })
  expect(evmLimit.fee).toEqual({ value: '0.001', symbol: 'ETH', label: 'Max network fee' })

  const nearLimit = view({
    feeLimit: {
      assetId: nearAssetId,
      amountRaw: '130100000000000000000000',
      metadata: nearMetadata
    }
  })
  expect(nearLimit.fee).toEqual({ value: '0.1301', symbol: 'NEAR', label: 'Network fee' })
})
