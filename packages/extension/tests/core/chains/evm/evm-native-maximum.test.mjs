import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createQuoteDepositTransferClient } from '../../../../src/services/swap/quote-deposit-transfer-client.ts'

function maximumInput(balanceRaw, chainId = 'eip155:1') {
  return {
    source: {
      family: 'evm',
      chain: { chain: { id: chainId } },
      asset: {
        asset: { id: `${chainId}/slip44:60`, kind: 'native' },
        metadata: { decimals: 18 },
        balance: { availableRaw: balanceRaw.toString() }
      },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    },
    depositAddress: '0x1111111111111111111111111111111111111111',
    feeTier: 'standard'
  }
}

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
  const maximum = await transfer.estimateMaximum(maximumInput(balanceRaw))
  const expectedAmount = balanceRaw - contractFeeRaw - contractFeeRaw / 4n
  assert.equal(maximum.amountRaw, expectedAmount.toString())
  assert.equal(maximum.networkFeeRaw, contractFeeRaw.toString())
  assert.ok(amounts.includes(maximum.amountRaw))
})

test('native Max keeps the checked value when a smaller amount lowers the fee', async () => {
  const balanceRaw = 1_000n
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async intent => ({
        maximumFeeWei: (BigInt(intent.amountRaw) > 800n ? 200n : 100n).toString(),
        amountIndependent: false
      })
    }
  })
  const maximum = await transfer.estimateMaximum(maximumInput(balanceRaw))
  assert.equal(maximum.amountRaw, '750')
  assert.equal(maximum.networkFeeRaw, '100')
  assert.equal(maximum.evmFeeEstimate.maximumFeeWei, '100')
})

test('native Max tolerates small Arbitrum fee drift but rejects unchecked values', async () => {
  const amounts = []
  let increment = 1n
  const transfer = createQuoteDepositTransferClient({
    evm: {
      estimateTransferFee: async (intent, options) => {
        assert.equal(options.feeTier, 'standard')
        amounts.push(intent.amountRaw)
        return { maximumFeeWei: (21_428n + increment * BigInt(amounts.length)).toString() }
      }
    }
  })
  const balanceRaw = 1_000_000n
  const maximum = await transfer.estimateMaximum(maximumInput(balanceRaw, 'eip155:42161'))
  assert.equal(maximum.amountRaw, amounts.at(-1))
  assert.equal(maximum.networkFeeRaw, '21431')
  assert.ok(BigInt(maximum.amountRaw) > balanceRaw / 2n)
  assert.ok(BigInt(maximum.amountRaw) + 26_789n <= balanceRaw)
  assert.ok(amounts.length <= 3)
  increment = 10_000n
  await assert.rejects(
    transfer.estimateMaximum(maximumInput(balanceRaw)),
    /Unable to calculate a spendable EVM maximum/
  )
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
  const maximum = await transfer.estimateMaximum(maximumInput(balanceRaw, 'eip155:8453'))
  const totalFeeRaw = l2FeeRaw + l1FeeRaw
  assert.equal(maximum.networkFeeRaw, totalFeeRaw.toString())
  assert.equal(maximum.amountRaw, (balanceRaw - totalFeeRaw - totalFeeRaw / 4n).toString())
})
