import { test } from 'node:test'
import { expect } from '@playwright/test'
import { encodeFunctionResult, parseAbi } from 'viem'

import { readEvmTokenAllowance } from '../../../../src/infrastructure/chains/evm/evm-token-allowance.ts'
import { requiredRheaEvmApproval } from '../../../../src/services/swap/rhea/rhea-evm-approval.ts'
import { createRheaSwapBinding } from '../../../../src/services/swap/quote-deposit-transfer-client.ts'
import {
  estimateRheaEvmReview,
  prepareRheaEvmReview
} from '../../../../src/services/swap/rhea/rhea-review.ts'
import {
  rheaEvmPreparationMatchesReview,
  rheaEvmPreparedMaximumFeeWei,
  rheaEvmPreparedReviewEstimate,
  rheaEvmReviewMaximumFeeWei
} from '../../../../src/services/swap/swap-network-fee.ts'

const token = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const owner = '0x1111111111111111111111111111111111111111'
const spender = '0x2222222222222222222222222222222222222222'
const allowanceAbi = parseAbi([
  'function allowance(address owner, address spender) view returns (uint256)'
])
const approval = Object.freeze({
  transaction: { chainId: 1, to: token, data: '0x', value: '0', from: owner },
  spender,
  amountRaw: '2000000'
})

test('reads the exact ERC-20 allowance from the attested EVM chain', async () => {
  const calls = []
  const rpc = {
    assertExpectedChain: async () => calls.push(['chain']),
    callContract: async (contract, data) => {
      calls.push(['call', contract, data])
      return encodeFunctionResult({
        abi: allowanceAbi,
        functionName: 'allowance',
        result: 2_000_000n
      })
    }
  }

  await expect(readEvmTokenAllowance(rpc, token, owner, spender)).resolves.toBe('2000000')
  expect(calls).toEqual([
    ['chain'],
    [
      'call',
      token,
      `0xdd62ed3e${owner.slice(2).padStart(64, '0')}${spender.slice(2).padStart(64, '0')}`
    ]
  ])
  await expect(readEvmTokenAllowance(rpc, 'not-an-address', owner, spender)).rejects.toThrow(
    /allowance address/
  )
  expect(calls).toHaveLength(2)
})

test('skips a repeated approval only when the current spender allowance covers the new quote', async () => {
  const reads = []
  const getTokenAllowance = async (...args) => {
    reads.push(args)
    return args[2] === spender ? '2000000' : '0'
  }
  const input = {
    approval,
    chainId: 'eip155:1',
    owner,
    executionMode: 'main',
    getTokenAllowance
  }

  await expect(requiredRheaEvmApproval(input)).resolves.toBeNull()
  await expect(
    requiredRheaEvmApproval({ ...input, approval: { ...approval, amountRaw: '2000001' } })
  ).resolves.toMatchObject({ amountRaw: '2000001' })
  await expect(
    requiredRheaEvmApproval({
      ...input,
      approval: { ...approval, spender: '0x3333333333333333333333333333333333333333' }
    })
  ).resolves.toMatchObject({ spender: '0x3333333333333333333333333333333333333333' })
  await expect(requiredRheaEvmApproval({ ...input, approval: null })).resolves.toBeNull()
  expect(reads).toEqual([
    ['eip155:1', token, spender, owner, 'main'],
    ['eip155:1', token, spender, owner, 'main'],
    ['eip155:1', token, '0x3333333333333333333333333333333333333333', owner, 'main']
  ])
  await expect(
    requiredRheaEvmApproval({
      ...input,
      getTokenAllowance: async () => {
        throw new Error('RPC unavailable')
      }
    })
  ).rejects.toThrow('RPC unavailable')
})

function approvalReviewFixture(estimatePlan, isCurrent = () => true) {
  const binding = { quoteHandle: 'rhea-quote:review', executionId: 'execution:review' }
  const source = {
    family: 'evm',
    asset: { asset: { id: `eip155:1/erc20:${token}`, kind: 'token' } },
    chain: { chain: { id: 'eip155:1' } },
    refundAddress: owner,
    networkFeeAsset: { balance: { availableRaw: '1000000' }, metadata: { symbol: 'ETH' } }
  }
  const plan = { approval, transaction: { ...approval.transaction, to: spender } }
  const review = {
    review: {
      summary: {
        schema: 'evm.transaction.v1',
        fields: { maximumFeeWei: '50000', maxFeePerGasWei: '2' }
      }
    }
  }
  const measure = (_stage, operation) => operation()
  const input = {
    source,
    execution: 'evm-transaction',
    binding,
    executionMode: 'private',
    capabilities: { transaction: true, typedData: true, approval: true, combinedApproval: true },
    allowCombinedApproval: true,
    feeTier: 'fast',
    feeEdit: { approval: true, selection: { kind: 'tier', tier: 'low' } },
    customFee: null,
    debugRequestId: 'swap-prepare-test',
    isCurrent,
    measure,
    measureRead: measure
  }
  const estimates = []
  const preparations = []
  const clients = {
    wallet: {
      getTokenAllowance: async () => '0',
      estimateContractCallFee: async () => review.review.summary.fields,
      prepareContractCall: async (...args) => {
        preparations.push(args)
        return review
      }
    },
    rhea: {
      getEvmTransactionPlan: async (quoteHandle, estimate) => {
        if (!estimate) return plan
        estimates.push({ quoteHandle, ...estimate })
        return estimatePlan(plan)
      }
    },
    reject: async () => {
      throw new Error('Unexpected rejection')
    }
  }
  return { input, review, estimates, preparations, clients }
}

test('checks order signing, token approval and combined approval independently', async () => {
  const { input, clients, estimates, preparations } = approvalReviewFixture()
  const capabilities = {
    transaction: true,
    typedData: false,
    approval: false,
    combinedApproval: false
  }
  await expect(
    prepareRheaEvmReview({ ...input, execution: 'evm-signature', capabilities }, clients)
  ).resolves.toMatchObject({ kind: 'blocked' })
  await expect(prepareRheaEvmReview({ ...input, capabilities }, clients)).resolves.toMatchObject({
    kind: 'blocked'
  })
  expect(preparations).toEqual([])

  const result = await prepareRheaEvmReview(
    { ...input, capabilities: { ...input.capabilities, combinedApproval: false } },
    clients
  )
  expect(result.kind).toBe('prepared')
  expect(result.afterApproval).toEqual({
    approval: { token, spender, amountRaw: approval.amountRaw }
  })
  expect(estimates).toEqual([])
  expect(preparations).toHaveLength(1)
})

test('combined approval estimates preserve the reviewed action for the same cross-chain route', async () => {
  const { input, estimates, clients } = approvalReviewFixture(plan => ({
    ...plan,
    walletGasLimit: '100000'
  }))
  for (const purpose of ['public-cross-chain-send', 'wallet-swap']) {
    const binding = createRheaSwapBinding({
      source: input.source,
      portfolio: null,
      purpose,
      tokenIn: { rheaChainId: '1', assetId: input.source.asset.asset.id },
      tokenOut: {
        rheaChainId: '8453',
        assetId: 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
      },
      quote: {
        quoteHandle: input.binding.quoteHandle,
        recipient: owner,
        receivedAt: 1000,
        expiresAt: 5000
      },
      review: {
        executionId: input.binding.executionId,
        router: 'mayan_fast_mctp',
        amountIn: approval.amountRaw,
        estimatedOut: '1900000',
        minAmountOut: '1800000',
        isCrossChain: true,
        execution: { kind: input.execution, target: spender }
      }
    })
    const result = await estimateRheaEvmReview(
      { ...input, binding, executionMode: 'main' },
      clients
    )
    expect(result.kind).toBe('estimated')
    expect(result.estimate.afterApproval.combined.binding).toEqual(binding)
  }
  expect(estimates).toHaveLength(2)
  expect(estimates[0].binding.userAction).toBe('transfer')
  expect(estimates[1].binding.userAction).toBeUndefined()
})

test('only combines fees with a usable gas estimate for the bound swap plan', async () => {
  for (const walletGasLimit of [undefined, '100000']) {
    const { input, review, estimates, preparations, clients } = approvalReviewFixture(plan => ({
      ...plan,
      walletGasLimit
    }))
    // Without native gas the review must still open so Gas Station can be selected.
    input.source.networkFeeAsset.balance.availableRaw = '0'

    const result = await prepareRheaEvmReview(input, clients)

    expect(estimates).toEqual([
      {
        quoteHandle: input.binding.quoteHandle,
        binding: input.binding,
        executionMode: 'private'
      }
    ])
    expect(preparations).toEqual([
      [
        { chainId: 'eip155:1', contractAddress: token, valueRaw: '0', calldata: '0x' },
        expect.objectContaining({
          executionMode: 'private',
          feeSelection: { kind: 'tier', tier: 'low' }
        })
      ]
    ])
    expect(result).toEqual({
      kind: 'prepared',
      transfer: { family: 'evm', source: input.source, review },
      afterApproval: {
        approval: { token, spender, amountRaw: approval.amountRaw },
        ...(walletGasLimit && {
          combined: {
            binding: input.binding,
            feeSelection: { kind: 'tier', tier: 'fast' },
            limit: { approvalFeeWei: 50_000n, swapFeeWei: 200_000n, maxFeePerGasWei: 2n }
          }
        })
      }
    })
  }
})

test('combined approval reservation includes the swap fee for the selected tier', () => {
  const estimate = {
    maximumNetworkFee: '250000',
    feeSelection: { kind: 'tier', tier: 'standard' },
    afterApproval: {
      approval: { token, spender, amountRaw: approval.amountRaw },
      combined: {
        binding: { quoteHandle: 'quote' },
        feeSelection: { kind: 'tier', tier: 'standard' },
        limit: { approvalFeeWei: 50_000n, swapFeeWei: 200_000n, maxFeePerGasWei: 2n }
      }
    },
    feeEstimate: {
      gasLimit: '25000',
      maximumFeeWei: '50000',
      maxFeePerGasWei: '2',
      maxPriorityFeePerGasWei: '1',
      transactionType: 'eip1559',
      tierMaximumFeeWei: { low: '25000', standard: '50000', fast: '75000' }
    }
  }

  expect(rheaEvmReviewMaximumFeeWei(estimate, { kind: 'tier', tier: 'standard' })).toBe('250000')
  expect(rheaEvmReviewMaximumFeeWei(estimate, { kind: 'tier', tier: 'fast' })).toBe('375000')
  expect(
    rheaEvmReviewMaximumFeeWei(
      { ...estimate, afterApproval: { approval: estimate.afterApproval.approval } },
      { kind: 'tier', tier: 'standard' }
    )
  ).toBe('50000')
})

test('wallet-paid combined approval still reserves the swap fee after switching to Gas Station', () => {
  const prepared = rheaEvmPreparedReviewEstimate({
    stationEstimate: null,
    preparedFeeEstimate: {
      gasLimit: '25000',
      maximumFeeWei: '50000',
      maxFeePerGasWei: '2',
      maxPriorityFeePerGasWei: '1',
      transactionType: 'eip1559',
      tierMaximumFeeWei: { low: '25000', standard: '50000', fast: '75000' }
    },
    afterApproval: {
      approval: { token, spender, amountRaw: approval.amountRaw },
      combined: {
        binding: { quoteHandle: 'quote' },
        feeSelection: { kind: 'tier', tier: 'standard' },
        limit: { approvalFeeWei: 50_000n, swapFeeWei: 200_000n, maxFeePerGasWei: 2n }
      }
    },
    selection: { kind: 'tier', tier: 'standard' }
  })

  expect(prepared?.maximumNetworkFee).toBe('250000')
  expect(prepared).not.toBe(null)
  if (!prepared) return
  expect(rheaEvmReviewMaximumFeeWei(prepared, { kind: 'tier', tier: 'standard' })).toBe('250000')
  expect(rheaEvmReviewMaximumFeeWei(prepared, { kind: 'tier', tier: 'fast' })).toBe('375000')
})

test('keeps a reviewed combined approval unless its fees or approval steps exceed the review', () => {
  const afterApproval = (approvalFeeWei, swapFeeWei) => ({
    approval: { token, spender, amountRaw: approval.amountRaw },
    combined: {
      binding: { quoteHandle: 'quote' },
      feeSelection: { kind: 'tier', tier: 'standard' },
      limit: { approvalFeeWei, swapFeeWei, maxFeePerGasWei: 2n }
    }
  })
  const reviewedApproval = afterApproval(50_000n, 200_000n)
  const reviewed = { maximumFeeWei: '250000', afterApproval: reviewedApproval }
  const matches = (maximumFeeWei, next) =>
    rheaEvmPreparationMatchesReview({ maximumFeeWei, afterApproval: next }, reviewed)

  expect(rheaEvmPreparedMaximumFeeWei('50000', reviewedApproval)).toBe('250000')
  expect(rheaEvmPreparedMaximumFeeWei('50000', null)).toBe('50000')
  // The approval alone costs less than the reviewed total, which also covers the swap.
  expect(matches('50000', reviewedApproval)).toBe(true)
  expect(matches('40000', afterApproval(40_000n, 160_000n))).toBe(true)
  expect(matches('50001', afterApproval(50_001n, 200_000n))).toBe(false)
  expect(matches('50000', null)).toBe(false)
  expect(matches('50000', { approval: reviewedApproval.approval })).toBe(false)
  expect(
    matches('50000', {
      ...reviewedApproval,
      approval: { ...reviewedApproval.approval, amountRaw: '2000001' }
    })
  ).toBe(false)

  const direct = { maximumFeeWei: '50000', afterApproval: null }
  expect(rheaEvmPreparationMatchesReview(direct, direct)).toBe(true)
  expect(rheaEvmPreparationMatchesReview({ ...direct, maximumFeeWei: '50001' }, direct)).toBe(false)
})

test('does not prepare an approval when the quote changes during the combined gas estimate', async () => {
  let isCurrent = true
  const { input, preparations, clients } = approvalReviewFixture(
    plan => {
      isCurrent = false
      return plan
    },
    () => isCurrent
  )

  await expect(prepareRheaEvmReview(input, clients)).resolves.toEqual({ kind: 'cancelled' })
  expect(preparations).toEqual([])
})
