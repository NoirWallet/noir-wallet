import assert from 'node:assert/strict'
import test from 'node:test'
import { getActivityApprovalDetails } from '../../../src/services/activity/activity-interaction-adapters.ts'
import { getActivityApprovalPresentation } from '../../../src/services/hardware/activity-approval-presentation.ts'
import { parseTransactionIntentSnapshot } from '../../../src/core/transactions/domain/parsing.ts'
import { unlimitedSpendingCapRaw } from '../../../src/infrastructure/chains/evm/erc20-approve-amount.ts'
import { formatSortAddress } from '../../../src/lib/format.ts'

test('approval details match the token contract and network and preserve unknown methods', () => {
  const address = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
  const item = {
    kind: 'approve',
    snapshot: {
      recipient: { chainId: 'eip155:1', address: address.toUpperCase().replace('0X', '0x') },
      evm: { methodSelector: '0x095ea7b3' }
    }
  }
  const asset = chainId => ({
    asset: { kind: 'token', chainId, namespace: 'erc20', reference: address },
    metadata: { symbol: chainId === 'eip155:1' ? 'USDC' : 'Wrong network' }
  })
  const assets = new Map([
    ['other-network', asset('eip155:42161')],
    ['matching', asset('eip155:1')]
  ])
  assert.deepEqual(getActivityApprovalDetails(item, assets), {
    tokenSymbol: 'USDC',
    methodLabel: 'Approve'
  })
  assert.equal(getActivityApprovalDetails({ ...item, kind: 'contract-call' }, assets), null)
  assert.deepEqual(
    getActivityApprovalDetails(item, new Map([['other-network', asset('eip155:42161')]])),
    {
      methodLabel: 'Approve'
    }
  )
  assert.deepEqual(
    getActivityApprovalDetails(
      {
        ...item,
        snapshot: { ...item.snapshot, evm: { methodSelector: '0x12345678' } }
      },
      new Map()
    ),
    {}
  )
})

test('approval presentation shows finite, unlimited, and revoke amounts from snapshot or calldata', () => {
  const token = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
  const spender = '0x1111111111111111111111111111111111111111'
  const assets = new Map([
    [
      'usdc',
      {
        asset: { kind: 'token', chainId: 'eip155:1', namespace: 'erc20', reference: token },
        metadata: { name: 'USD Coin', symbol: 'USDC', decimals: 6 }
      }
    ]
  ])
  const approveInput = amountHex =>
    `0x095ea7b3${spender.slice(2).padStart(64, '0')}${amountHex.padStart(64, '0')}`
  const item = (overrides = {}) => ({
    kind: 'approve',
    snapshot: {
      recipient: { chainId: 'eip155:1', address: token },
      ...overrides
    }
  })

  assert.deepEqual(
    getActivityApprovalPresentation(
      item({
        evmApproval: { schemaVersion: 1, spender, amountRaw: '1500000' }
      }),
      assets
    ),
    {
      tokenAddress: token,
      tokenSymbol: 'USDC',
      decimals: 6,
      spender,
      amountRaw: '1500000',
      unlimited: false,
      formattedAmount: '1.5'
    }
  )
  assert.deepEqual(
    getActivityApprovalPresentation(
      item({
        evmApproval: { schemaVersion: 1, spender, amountRaw: unlimitedSpendingCapRaw() }
      }),
      assets
    ),
    {
      tokenAddress: token,
      tokenSymbol: 'USDC',
      decimals: 6,
      spender,
      amountRaw: unlimitedSpendingCapRaw(),
      unlimited: true,
      formattedAmount: 'Unlimited'
    }
  )
  assert.equal(
    getActivityApprovalPresentation(
      item({
        evmApproval: { schemaVersion: 1, spender, amountRaw: '0' }
      }),
      assets
    ).formattedAmount,
    '0'
  )
  assert.deepEqual(
    getActivityApprovalPresentation(
      item({
        evm: { unsignedTransaction: { input: approveInput('2') } }
      }),
      assets
    ),
    {
      tokenAddress: token,
      tokenSymbol: 'USDC',
      decimals: 6,
      spender,
      amountRaw: '2',
      unlimited: false,
      formattedAmount: '0.000002'
    }
  )
  assert.equal(
    getActivityApprovalPresentation(
      item({
        evmApproval: { schemaVersion: 1, spender, amountRaw: '3' },
        evm: { unsignedTransaction: { input: approveInput('9') } }
      }),
      assets
    ).amountRaw,
    '3'
  )
  assert.deepEqual(
    getActivityApprovalPresentation(
      item({
        evmApproval: { schemaVersion: 1, spender, amountRaw: '7' }
      }),
      new Map()
    ),
    {
      tokenAddress: token,
      tokenSymbol: formatSortAddress(token),
      spender,
      amountRaw: '7',
      unlimited: false,
      formattedAmount: '7'
    }
  )
  assert.equal(getActivityApprovalPresentation({ ...item(), kind: 'contract-call' }, assets), null)
  assert.equal(
    getActivityApprovalPresentation(
      item({
        evm: { unsignedTransaction: { input: '0x12345678' } }
      }),
      assets
    ).spender,
    undefined
  )
})

test('snapshot parser accepts exact evmApproval keys and rejects invalid spender or amount', () => {
  const snapshot = {
    schemaVersion: 1,
    direction: 'contract',
    evmApproval: {
      schemaVersion: 1,
      spender: '0x1111111111111111111111111111111111111111',
      amountRaw: '0'
    }
  }
  assert.deepEqual(parseTransactionIntentSnapshot(snapshot).evmApproval, snapshot.evmApproval)
  assert.throws(
    () =>
      parseTransactionIntentSnapshot({
        ...snapshot,
        evmApproval: { ...snapshot.evmApproval, spender: '0x1234' }
      }),
    /Invalid EVM approval intent/
  )
  assert.throws(
    () =>
      parseTransactionIntentSnapshot({
        ...snapshot,
        evmApproval: { ...snapshot.evmApproval, amountRaw: '01' }
      }),
    /Invalid EVM approval intent/
  )
  assert.throws(
    () =>
      parseTransactionIntentSnapshot({
        ...snapshot,
        evmApproval: { ...snapshot.evmApproval, extra: true }
      }),
    /Invalid EVM approval intent/
  )
})
