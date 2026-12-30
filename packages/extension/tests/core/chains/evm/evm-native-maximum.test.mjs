import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createQuoteDepositTransferClient } from '../../../../src/popup/services/quote-deposit-transfer-client.ts'

test('native Max checks the candidate amount when a contract changes gas use', async () => {
  const balanceRaw = 4_455_892_546_887_770n
  const probeFeeRaw = 63_000_000_000_000n
  const contractFeeRaw = 82_800_000_000_000n
  const amounts = []
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async intent => {
        amounts.push(intent.amountRaw)
        return {
          maximumFeeWei: (intent.amountRaw === '1' ? probeFeeRaw : contractFeeRaw).toString(),
          amountIndependent: false
        }
      }
    }
  })
  const maximum = await transfer.estimateMaximum({
    source: {
      family: 'evm',
      chain: { chain: { id: 'eip155:1' } },
      asset: {
        asset: { id: 'eip155:1/slip44:60', kind: 'native' },
        metadata: { decimals: 18 },
        balance: { availableRaw: balanceRaw.toString() }
      },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    },
    depositAddress: '0x1111111111111111111111111111111111111111',
    feeTier: 'standard'
  })
  const expectedAmount = balanceRaw - contractFeeRaw - contractFeeRaw / 4n
  assert.equal(maximum.amountRaw, expectedAmount.toString())
  assert.equal(maximum.networkFeeRaw, contractFeeRaw.toString())
  assert.ok(amounts.includes(maximum.amountRaw))
})

test('native Max keeps a payable amount when gas depends on the transferred value', async () => {
  const balanceRaw = 1_000n
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async intent => ({
        maximumFeeWei: (BigInt(intent.amountRaw) > 800n ? 200n : 100n).toString(),
        amountIndependent: false
      })
    }
  })
  const maximum = await transfer.estimateMaximum({
    source: {
      family: 'evm',
      chain: { chain: { id: 'eip155:1' } },
      asset: {
        asset: { id: 'eip155:1/slip44:60', kind: 'native' },
        metadata: { decimals: 18 },
        balance: { availableRaw: balanceRaw.toString() }
      },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    },
    depositAddress: '0x1111111111111111111111111111111111111111',
    feeTier: 'standard'
  })
  assert.equal(maximum.amountRaw, '750')
  assert.equal(maximum.networkFeeRaw, '100')
  assert.ok(BigInt(maximum.amountRaw) + 100n + 25n <= balanceRaw)
})

test('native Max still fills when Arbitrum-style fee quotes drift between estimates', async () => {
  const balanceRaw = 1_000_000n
  let calls = 0
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async () => {
        calls += 1
        return {
          maximumFeeWei: (21_428n + BigInt(calls)).toString(),
          amountIndependent: false
        }
      }
    }
  })
  const maximum = await transfer.estimateMaximum({
    source: {
      family: 'evm',
      chain: { chain: { id: 'eip155:42161' } },
      asset: {
        asset: { id: 'eip155:42161/slip44:60', kind: 'native' },
        metadata: { decimals: 18 },
        balance: { availableRaw: balanceRaw.toString() }
      },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    },
    depositAddress: '0x1111111111111111111111111111111111111111',
    feeTier: 'standard'
  })
  const feeRaw = BigInt(maximum.networkFeeRaw)
  const headroomRaw = (feeRaw + 3n) / 4n
  assert.ok(BigInt(maximum.amountRaw) > balanceRaw / 2n)
  assert.ok(BigInt(maximum.amountRaw) + feeRaw + headroomRaw <= balanceRaw)
  assert.ok(calls <= 3)
})

test('native Max reserves the OP Stack L1 fee with the L2 gas cap', async () => {
  const balanceRaw = 1_000_000n
  const l2FeeRaw = 21_000n
  const l1FeeRaw = 7_000n
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async () => ({
        maximumFeeWei: l2FeeRaw.toString(),
        l1FeeWei: l1FeeRaw.toString(),
        amountIndependent: true
      })
    }
  })
  const maximum = await transfer.estimateMaximum({
    source: {
      family: 'evm',
      chain: { chain: { id: 'eip155:8453' } },
      asset: {
        asset: { id: 'eip155:8453/slip44:60', kind: 'native' },
        metadata: { decimals: 18 },
        balance: { availableRaw: balanceRaw.toString() }
      },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    },
    depositAddress: '0x1111111111111111111111111111111111111111',
    feeTier: 'standard'
  })
  const totalFeeRaw = l2FeeRaw + l1FeeRaw
  assert.equal(maximum.networkFeeRaw, totalFeeRaw.toString())
  assert.equal(maximum.amountRaw, (balanceRaw - totalFeeRaw - totalFeeRaw / 4n).toString())
})

test('native RHEA maximum estimation reserves fee headroom and attached value', async () => {
  const balanceRaw = 1_000_000_000_000_000_000n
  const initialFeeRaw = 100_000_000_000_000n
  const attachedValueRaw = 1_000_000_000_000n
  const source = {
    family: 'evm',
    chain: { chain: { id: 'eip155:1' } },
    asset: {
      asset: { id: 'eip155:1/slip44:60', kind: 'native' },
      metadata: { decimals: 18 },
      balance: { availableRaw: balanceRaw.toString() }
    },
    networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
  }
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateContractCallFee: async intent => {
        assert.ok(BigInt(intent.valueRaw) + initialFeeRaw <= balanceRaw)
        return { maximumFeeWei: initialFeeRaw.toString() }
      },
      rejectTransfer: async () => {}
    }
  })
  const firstQuoteRaw = balanceRaw / 2n
  const plan = amountRaw => ({
    chainId: 1,
    to: '0x2222222222222222222222222222222222222222',
    data: '0x1234',
    value: (amountRaw + attachedValueRaw).toString()
  })
  const maximum = await transfer.estimateMaximum({
    source,
    depositAddress: plan(firstQuoteRaw).to,
    evmTransaction: plan(firstQuoteRaw),
    quotedAmountRaw: firstQuoteRaw.toString(),
    feeTier: 'standard'
  })
  const expectedRaw = balanceRaw - initialFeeRaw - initialFeeRaw / 4n - attachedValueRaw
  assert.equal(maximum.amountRaw, expectedRaw.toString())
  assert.equal(maximum.networkFeeRaw, initialFeeRaw.toString())
})
