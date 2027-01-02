import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  broadcastRetryFamily,
  isDisplayTransactionHash
} from '../../../src/core/chains/registry/transactions.ts'
import {
  getActivityRecoveryAction,
  isActivityRecoveryTransition
} from '../../../src/services/activity/multichain-activity-presentation.ts'
import { readEvmActivityRecoveryReview } from '../../../src/services/activity/evm-activity-recovery.ts'

const chainId = 'eip155:11155111'
const bitcoinChainId = 'bip122:000000000933ea01ad0ee984209779ba'
const catalog = new Set([chainId, bitcoinChainId])

function activity(overrides = {}) {
  return {
    id: 'transaction:evm:recovery',
    source: 'wallet-v2',
    scope: { keyDomainId: 'wallet:1', accountId: 'account:1' },
    kind: 'transfer',
    status: 'signed',
    snapshot: {
      direction: 'outgoing',
      primaryAmount: { assetId: `${chainId}/slip44:60`, amountRaw: '1' }
    },
    segments: [
      {
        id: 'segment:evm:recovery',
        role: 'origin',
        target: { kind: 'onchain', chainId },
        status: 'signed',
        evidence: { transactionHash: `0x${'a'.repeat(64)}` }
      }
    ],
    completeness: 'complete',
    createdAt: 1,
    updatedAt: 2,
    ...overrides
  }
}

test.describe('Multichain Activity recovery action', () => {
  test('accepts a paid nonce recovery review only for the selected signer and checked nonce', () => {
    const { scope } = activity()
    const address = '0x1111111111111111111111111111111111111111'
    const target = { scope, chainId, address, executionMode: 'private' }
    const fields = {
      nonce: '9',
      from: address,
      to: address,
      valueWei: '0',
      maximumFeeWei: '21000',
      calldata: { byteLength: 0 }
    }
    const preparedReview = (fieldOverrides = {}, rootOverrides = {}, selectedChain = chainId) => ({
      graph: { root: { scope, kind: 'cancel', status: 'prepared', ...rootOverrides } },
      review: {
        chainId: selectedChain,
        summary: { schema: 'evm.transaction.v1', fields: { ...fields, ...fieldOverrides } }
      }
    })
    expect(readEvmActivityRecoveryReview(preparedReview(), target, '9')).toEqual({
      nonce: '9',
      maximumFeeWei: '21000'
    })
    for (const review of [
      preparedReview({ nonce: '10' }),
      preparedReview({ from: '0x2222222222222222222222222222222222222222' }),
      preparedReview({ valueWei: '1' }),
      preparedReview({ calldata: { byteLength: 4 } }),
      preparedReview({}, { scope: { ...scope, accountId: 'account:2' } }),
      preparedReview({}, {}, 'eip155:1')
    ]) {
      expect(readEvmActivityRecoveryReview(review, target, '9')).toBeNull()
    }
  })

  test('offers an EVM broadcast retry only for the exact locally signed transaction', () => {
    expect(getActivityRecoveryAction(activity(), catalog)).toBe('evm')
    expect(getActivityRecoveryAction(activity(), new Set(['eip155:1']))).toBeNull()
  })

  test('offers a Bitcoin broadcast retry only for a canonical local txid', () => {
    const bitcoin = activity({
      id: 'transaction:bitcoin:recovery',
      snapshot: {
        direction: 'outgoing',
        primaryAmount: { assetId: `${bitcoinChainId}/slip44:0`, amountRaw: '1' }
      },
      segments: [
        {
          ...activity().segments[0],
          id: 'segment:bitcoin:recovery',
          target: { kind: 'onchain', chainId: bitcoinChainId },
          evidence: { transactionHash: 'a'.repeat(64) }
        }
      ]
    })
    expect(getActivityRecoveryAction(bitcoin, catalog)).toBe('bitcoin')
    expect(
      getActivityRecoveryAction(
        {
          ...bitcoin,
          segments: [
            { ...bitcoin.segments[0], evidence: { transactionHash: `0x${'a'.repeat(64)}` } }
          ]
        },
        catalog
      )
    ).toBeNull()
  })

  test('a valid hash on an automatic recovery chain does not authorize manual retry', () => {
    const network = 'near:mainnet'
    const signed = activity({
      snapshot: {
        direction: 'outgoing',
        primaryAmount: { assetId: `${network}/slip44:397`, amountRaw: '1' }
      },
      segments: [
        {
          ...activity().segments[0],
          target: { kind: 'onchain', chainId: network },
          evidence: { transactionHash: 'A'.repeat(44) }
        }
      ]
    })
    expect(getActivityRecoveryAction(signed, new Set([network]))).toBeNull()
  })

  test('uses decoded Base58 byte length for evidence display and result retry', () => {
    for (const { chain, family, valid, wrongWidth } of [
      {
        chain: 'near:mainnet',
        family: 'near',
        valid: '1'.repeat(32),
        wrongWidth: 'z'.repeat(44)
      },
      {
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        family: 'solana',
        valid: `${'1'.repeat(63)}2`,
        wrongWidth: 'z'.repeat(88)
      }
    ]) {
      expect(isDisplayTransactionHash(chain, valid)).toBe(true)
      expect(broadcastRetryFamily(chain, valid, 'result')).toBe(family)
      expect(broadcastRetryFamily(chain, valid, 'activity')).toBeUndefined()
      expect(isDisplayTransactionHash(chain, wrongWidth)).toBe(false)
      expect(broadcastRetryFamily(chain, wrongWidth, 'result')).toBeUndefined()
    }
  })

  test('does not offer a retry for terminal, external, or cross-chain history', () => {
    expect(getActivityRecoveryAction(activity({ status: 'final' }), catalog)).toBeNull()
    expect(getActivityRecoveryAction(activity({ source: 'rpc' }), catalog)).toBeNull()
    expect(
      getActivityRecoveryAction(
        activity({
          segments: [
            activity().segments[0],
            {
              ...activity().segments[0],
              id: 'segment:relay',
              role: 'relay'
            }
          ]
        }),
        catalog
      )
    ).toBeNull()
  })

  test('rejects a missing, malformed, or wrong-network signed transaction hash', () => {
    expect(
      getActivityRecoveryAction(
        activity({
          segments: [{ ...activity().segments[0], evidence: undefined }]
        }),
        catalog
      )
    ).toBeNull()
    expect(
      getActivityRecoveryAction(
        activity({
          segments: [
            { ...activity().segments[0], evidence: { transactionHash: `0x${'A'.repeat(64)}` } }
          ]
        }),
        catalog
      )
    ).toBeNull()
    expect(
      getActivityRecoveryAction(
        activity({
          snapshot: {
            direction: 'outgoing',
            primaryAmount: { assetId: 'eip155:1/slip44:60', amountRaw: '1' }
          }
        }),
        catalog
      )
    ).toBeNull()
    expect(getActivityRecoveryAction(activity({ failureCode: 'unknown' }), catalog)).toBeNull()
  })

  test('accepts only a monotonic recovery result bound to the original transaction', () => {
    const source = activity()
    const recovered = activity({
      status: 'broadcast',
      updatedAt: 3,
      segments: [{ ...source.segments[0], status: 'broadcast' }]
    })

    expect(isActivityRecoveryTransition(source, recovered, catalog)).toBe(true)
    expect(
      isActivityRecoveryTransition(
        source,
        { ...recovered, scope: { ...recovered.scope, accountId: 'account:2' } },
        catalog
      )
    ).toBe(false)
    expect(
      isActivityRecoveryTransition(
        source,
        {
          ...recovered,
          snapshot: {
            ...recovered.snapshot,
            primaryAmount: { ...recovered.snapshot.primaryAmount, amountRaw: '2' }
          }
        },
        catalog
      )
    ).toBe(false)
    expect(
      isActivityRecoveryTransition(
        source,
        {
          ...recovered,
          segments: [
            {
              ...recovered.segments[0],
              evidence: { transactionHash: `0x${'b'.repeat(64)}` }
            }
          ]
        },
        catalog
      )
    ).toBe(false)
    expect(isActivityRecoveryTransition(source, { ...recovered, updatedAt: 1 }, catalog)).toBe(
      false
    )
  })
})
