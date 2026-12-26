import assert from 'node:assert/strict'
import test from 'node:test'
import { getActivityApprovalDetails } from '../../../src/services/activity/activity-interaction-adapters.ts'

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
