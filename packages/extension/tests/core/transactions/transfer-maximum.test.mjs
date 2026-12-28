import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  estimateNearMoveMaximum,
  estimateNearNativeSwapMaximum,
  estimateRheaRouteMaximum
} from '../../../src/popup/services/transfer-maximum.ts'
import {
  createMaximumSelection,
  fallbackTransferMaximum,
  resolveMaximumSelection,
  resolveReserveDisplayAmount,
  resolveTransferSpendableRaw,
  selectNativeMaximumRaw,
  isTransferAmountSpendable,
  spendableNativeMaximumRaw
} from '../../../src/core/transactions/transfer-maximum.ts'
import { EvmWalletClientError } from '../../../src/popup/services/evm-wallet-client.ts'
import { TransferMaximumEstimateCache } from '../../../src/popup/services/transfer-maximum-cache.ts'
import { quickShieldSpendableRaw } from '../../../src/popup/services/quick-shield.ts'
test('quick Shield uses spendable public funds and rejects incomplete domain balances', () => {
  const asset = {
    asset: { chainId: 'eip155:1' },
    balance: { totalRaw: '1000', mainRaw: '800', privateRaw: '200', availableRaw: '600' }
  }
  expect(quickShieldSpendableRaw(asset)).toBe('600')
  expect(
    quickShieldSpendableRaw({ ...asset, balance: { ...asset.balance, availableRaw: '900' } })
  ).toBe('800')
  expect(
    quickShieldSpendableRaw({ ...asset, balance: { ...asset.balance, mainRaw: undefined } })
  ).toBeNull()
  expect(
    quickShieldSpendableRaw({ ...asset, balance: { ...asset.balance, availableRaw: null } })
  ).toBeNull()
})

const maximum = amountRaw => ({
  amountRaw,
  networkFeeRaw: '100',
  networkFeeSymbol: 'ETH',
  networkFeeDecimals: 18
})

test('Max reuse is scoped to the current recipient, balance and account context', async () => {
  const cache = new TransferMaximumEstimateCache()
  const original = 'account-a:recipient-a:balance-1000'
  const changed = 'account-b:recipient-b:balance-500'
  cache.setScope(original)
  let completeOld
  const old = cache.request(
    original,
    () =>
      new Promise(resolve => {
        completeOld = resolve
      })
  )
  cache.setScope(changed)
  expect(cache.read(changed)).toBeNull()
  cache.setScope(original)
  const fresh = await cache.request(original, async () => maximum('800'))
  completeOld(maximum('900'))
  await old
  expect(cache.read(original)).toEqual(fresh)
  expect(cache.read(changed)).toBeNull()
})

test('Max shares a fresh estimate, expires it and retries a failed calculation', async () => {
  let now = 1_000
  const cache = new TransferMaximumEstimateCache(() => now)
  cache.setScope('transfer')
  let complete
  const pending = cache.request(
    'transfer',
    () =>
      new Promise(resolve => {
        complete = resolve
      })
  )
  const joined = cache.request('transfer', async () => {
    throw new Error('must share pending')
  })
  complete({ ...maximum('900'), expiresAt: 2_000 })
  expect(await joined).toEqual(await pending)
  expect(cache.read('transfer')?.amountRaw).toBe('900')
  now = 2_000
  expect(cache.read('transfer')).toBeNull()
  await expect(
    cache.request('transfer', async () => {
      throw new Error('fee unavailable')
    })
  ).rejects.toThrow('fee unavailable')
  expect(cache.read('transfer')).toBeNull()
  await expect(cache.request('transfer', async () => maximum('850'))).resolves.toMatchObject({
    amountRaw: '850',
    expiresAt: 32_000
  })
})

test('an exact review adjustment supersedes an older in-flight Max estimate', async () => {
  const cache = new TransferMaximumEstimateCache()
  cache.setScope('transfer')
  let complete
  const pending = cache.request(
    'transfer',
    () =>
      new Promise(resolve => {
        complete = resolve
      })
  )
  const adjusted = cache.update('transfer', maximum('700'))
  complete(maximum('900'))
  await pending
  expect(cache.read('transfer')).toEqual(adjusted)
})

test('native Max subtracts the quoted fee and the same headroom as exact-send estimates', () => {
  expect(spendableNativeMaximumRaw('995500000000000', '10000000000000')).toBe('983000000000000')
  expect(spendableNativeMaximumRaw('1000', '1000')).toBe('0')
})

test('uses one fee-adjusted amount for display, Max and validation without deducting token gas', () => {
  expect(resolveTransferSpendableRaw('1000', null, true)).toBe('1000')
  expect(isTransferAmountSpendable('1000', null)).toBe(false)
  const available = resolveTransferSpendableRaw('1000', '900', true)
  expect(isTransferAmountSpendable('900', available)).toBe(true)
  expect(isTransferAmountSpendable('901', available)).toBe(false)
  expect(resolveTransferSpendableRaw('1000', null, false)).toBe('1000')
  expect(() => resolveTransferSpendableRaw('1000', '1001', true)).toThrow('Invalid')
})

test('buffered Max requires a usable positive USD price', () => {
  const input = {
    family: 'evm',
    decimals: 18,
    availableRaw: '1000000000000000000'
  }
  for (const priceUsd of [undefined, null, '', '0', '0.000', '-1', 'NaN', 'Infinity', '0x10']) {
    expect(resolveReserveDisplayAmount(input, priceUsd)).toBeNull()
  }
})

test('routed ZEC Max reserves at least one dollar rounded up to a zatoshi', () => {
  const zcash = { family: 'zcash', decimals: 8, availableRaw: '250000' }
  expect(resolveReserveDisplayAmount(zcash, '900')).toBe('0.00138888')
  expect(resolveReserveDisplayAmount({ ...zcash, availableRaw: '111111' }, '900')).toBeNull()
})

test('buffered Max rounds up even just past a base unit and handles prices below 10⁻¹⁸', () => {
  const input = { family: 'evm', decimals: 0 }
  const barelyBelowOne = `0.${'9'.repeat(42)}`
  expect(resolveReserveDisplayAmount({ ...input, availableRaw: '3' }, barelyBelowOne)).toBe('1')
  for (const priceUsd of ['0.0000000000000000001', '1e-19']) {
    expect(
      resolveReserveDisplayAmount({ ...input, availableRaw: '10000000000000000001' }, priceUsd)
    ).toBe('1')
    expect(
      resolveReserveDisplayAmount({ ...input, availableRaw: '10000000000000000000' }, priceUsd)
    ).toBeNull()
  }
})

test('routed Max reserves $1.50 for native BTC and leaves the whole wrapped balance', () => {
  const bitcoin = { family: 'bitcoin', decimals: 8 }
  for (const [availableRaw, amount] of [
    ['2500', null],
    ['2501', null],
    ['2502', '0.00000001']
  ]) {
    expect(resolveReserveDisplayAmount({ ...bitcoin, availableRaw }, '59999')).toBe(amount)
  }
  const wrapped = { availableRaw: '2502', decimals: 8, payFeeFromAsset: false }
  expect(resolveReserveDisplayAmount(wrapped, null)).toBe('0.00002502')
  expect(resolveReserveDisplayAmount({ ...bitcoin, availableRaw: '2502' }, null)).toBeNull()
})

test('selected Max keeps its reserve on price ticks and reconciles drafts to balance and scope', () => {
  const scope = 'mainnet:wallet-a:account-a:zec'
  const restored = createMaximumSelection(
    { scope, priceUsd: '1000' },
    { amount: '1.999', availableRaw: null }
  )
  const ticker = { scope, priceUsd: '500', availableRaw: '200000000' }
  const balanceLoaded = resolveMaximumSelection(restored, ticker)
  expect(balanceLoaded.selection?.draft?.amount).toBe('1.999')
  expect(balanceLoaded.reservePriceUsd).toBe('1000')

  const priceUpdated = resolveMaximumSelection(balanceLoaded.selection, {
    ...ticker,
    priceUsd: '250'
  })
  expect(priceUpdated.selection?.draft?.amount).toBe('1.999')
  expect(priceUpdated.reservePriceUsd).toBe('1000')

  const balanceChanged = resolveMaximumSelection(priceUpdated.selection, {
    ...ticker,
    availableRaw: '100000000'
  })
  expect(balanceChanged.selection?.draft).toBeUndefined()
  expect(balanceChanged.reservePriceUsd).toBe('1000')

  const anotherScope = resolveMaximumSelection(balanceChanged.selection, {
    ...ticker,
    scope: 'mainnet:wallet-a:account-b:zec'
  })
  expect(anotherScope.selection).toBeNull()
  expect(anotherScope.reservePriceUsd).toBe('500')
})

test('fee-estimate fallback uses the same USD reserve and requires a quote for native assets', () => {
  for (const [family, decimals, availableRaw, symbol, priceUsd, amountRaw, networkFeeRaw] of [
    ['evm', 18, '1000000000000000000', 'ETH', '2500', '999600000000000000', '400000000000000'],
    ['bitcoin', 8, '100000', 'BTC', '59999', '97499', '2501'],
    ['solana', 9, '2500000000', 'SOL', '125', '2492000000', '8000000'],
    [
      'near',
      24,
      '2500000000000000000000000',
      'NEAR',
      '2',
      '2000000000000000000000000',
      '500000000000000000000000'
    ]
  ]) {
    const source = {
      family,
      asset: { balance: { availableRaw }, metadata: { decimals } },
      networkFeeAsset: { metadata: { symbol, decimals } }
    }
    expect(fallbackTransferMaximum(source, priceUsd)).toEqual({
      amountRaw,
      networkFeeRaw,
      networkFeeSymbol: symbol,
      networkFeeDecimals: decimals
    })
    if (family === 'evm') {
      expect(fallbackTransferMaximum(source).amountRaw).toBe('0')
      const onlyReserve = {
        ...source,
        asset: { ...source.asset, balance: { availableRaw: networkFeeRaw } }
      }
      expect(fallbackTransferMaximum(onlyReserve, priceUsd).amountRaw).toBe('0')
    }
  }
})

test('NEAR move fallback stays inside the selected domain balance', () => {
  const combinedRaw = '1000000000000000000000000'
  const incognitoRaw = '210100000000000000000000'
  const source = {
    family: 'near',
    asset: { balance: { availableRaw: combinedRaw }, metadata: { decimals: 24 } },
    networkFeeAsset: { metadata: { symbol: 'NEAR', decimals: 24 } }
  }
  const combined = fallbackTransferMaximum(source, '2.10')
  expect(BigInt(combined.amountRaw) > BigInt(incognitoRaw)).toBe(true)
  const domain = fallbackTransferMaximum(source, '2.10', incognitoRaw)
  expect(BigInt(domain.amountRaw) <= BigInt(incognitoRaw)).toBe(true)
})

test('a 0.09991 NEAR fallback of zero is not a send amount', () => {
  const availableRaw = '99910000000000000000000'
  const source = {
    family: 'near',
    asset: { balance: { availableRaw }, metadata: { decimals: 24 } },
    networkFeeAsset: { metadata: { symbol: 'NEAR', decimals: 24 } }
  }
  expect(fallbackTransferMaximum(source, '2').amountRaw).toBe('0')
  expect(fallbackTransferMaximum(source).amountRaw).toBe('0')
  expect(selectNativeMaximumRaw('0')).toBeNull()
  expect(selectNativeMaximumRaw(null)).toBeNull()
  expect(resolveTransferSpendableRaw(availableRaw, selectNativeMaximumRaw('0'), true)).toBe(
    availableRaw
  )
  const liquid = '97990000000000000000000'
  expect(selectNativeMaximumRaw(liquid)).toBe(liquid)
  expect(
    isTransferAmountSpendable(liquid, resolveTransferSpendableRaw(availableRaw, liquid, true))
  ).toBe(true)
})

test('estimates Private Swap native gas using the actual smaller route and discards the unsigned quote', async () => {
  const calls = []
  const token = {
    rheaChainId: '1',
    rheaAddress: '0x0000000000000000000000000000000000000000',
    symbol: 'ETH',
    decimals: 18,
    isNative: true
  }
  const source = {
    family: 'evm',
    refundAddress: '0x1111111111111111111111111111111111111111',
    asset: { balance: { availableRaw: '1000000000000000000' } }
  }
  const transaction = {
    chainId: 1,
    to: '0x4444444444444444444444444444444444444444',
    value: '500000000000000000',
    data: '0x12345678'
  }
  const dependencies = {
    rhea: {
      quote: async (request, purpose) => {
        calls.push(['quote', request, purpose])
        return { quoteHandle: 'probe' }
      },
      prepare: async () => ({
        amountIn: '500000000000000000',
        execution: { kind: 'evm-transaction', target: transaction.to }
      }),
      getEvmTransactionPlan: async () => ({ transaction }),
      discard: async handle => {
        calls.push(['discard', handle])
      }
    },
    transfer: {
      estimateMaximum: async request => {
        calls.push(['estimate', request])
        return { amountRaw: '999550000000000000' }
      }
    }
  }
  const input = {
    source,
    tokenIn: token,
    tokenOut: token,
    recipient: '0x2222222222222222222222222222222222222222',
    confidential: false,
    purpose: 'private-swap',
    executionMode: 'private',
    feeTier: 'fast'
  }
  await expect(estimateRheaRouteMaximum(input, dependencies)).resolves.toMatchObject({
    amountRaw: '999550000000000000'
  })
  expect(calls[0]).toMatchObject([
    'quote',
    {
      amountIn: '500000000000000000',
      sender: source.refundAddress,
      recipient: input.recipient
    },
    'private-swap'
  ])
  expect(calls[0][1]).not.toHaveProperty('confidentiality')
  expect(calls[1]).toMatchObject([
    'estimate',
    {
      executionMode: 'private',
      feeTier: 'fast',
      evmTransaction: transaction,
      quotedAmountRaw: '500000000000000000'
    }
  ])
  expect(calls[2]).toEqual(['discard', 'probe'])
  dependencies.transfer.estimateMaximum = async () => {
    throw new Error('RPC failed')
  }
  await expect(estimateRheaRouteMaximum(input, dependencies)).rejects.toThrow('RPC failed')
  expect(calls.at(-1)).toEqual(['discard', 'probe'])
})

test('re-quotes a smaller bound route when gas costs more than half the native balance', async () => {
  const amounts = []
  const purposes = []
  const discarded = []
  const token = {
    rheaChainId: '1',
    rheaAddress: 'native',
    symbol: 'ETH',
    decimals: 18,
    isNative: true
  }
  const source = {
    family: 'evm',
    refundAddress: 'sender',
    asset: { balance: { availableRaw: '1000' } }
  }
  const dependencies = {
    rhea: {
      quote: async (request, purpose) => {
        amounts.push(request.amountIn)
        purposes.push(purpose)
        return { quoteHandle: request.amountIn }
      },
      prepare: async handle => ({
        amountIn: handle,
        execution: { kind: 'evm-transaction', target: 'router' }
      }),
      getEvmTransactionPlan: async handle => ({ transaction: { value: handle, data: '0x1234' } }),
      discard: async handle => {
        discarded.push(handle)
      }
    },
    transfer: {
      estimateMaximum: async request => {
        if (BigInt(request.evmTransaction.value) + 700n > 1000n)
          throw new EvmWalletClientError('insufficient-funds', 'Not enough gas')
        return { amountRaw: '300' }
      }
    }
  }
  await expect(
    estimateRheaRouteMaximum(
      {
        source,
        tokenIn: token,
        tokenOut: token,
        recipient: 'recipient',
        confidential: true,
        purpose: 'confidential-funding',
        executionMode: 'main'
      },
      dependencies
    )
  ).resolves.toMatchObject({ amountRaw: '300' })
  expect(amounts).toEqual(['500', '250'])
  expect(purposes).toEqual(['confidential-funding', 'confidential-funding'])
  expect(discarded).toEqual(['500', '250'])
})

test('native NEAR swap Max spends the balance left after the prepared hold', async () => {
  const calls = []
  const tokenIn = {
    rheaChainId: 'near',
    rheaAddress: 'wrap.near',
    symbol: 'NEAR',
    decimals: 24,
    isNative: true
  }
  const tokenOut = {
    rheaChainId: 'near',
    rheaAddress: 'usdc.near',
    symbol: 'USDC',
    decimals: 6,
    isNative: false
  }
  const result = await estimateNearNativeSwapMaximum(
    {
      availableRaw: '590097347669179695586931',
      tokenIn,
      tokenOut,
      sender: 'ab'.repeat(32),
      recipient: 'ab'.repeat(32),
      purpose: 'private-swap',
      executionMode: 'private'
    },
    {
      quote: async (request, purpose) => {
        calls.push(['quote', request.amountIn, purpose])
        return { quoteHandle: 'probe' }
      },
      prepare: async handle => {
        calls.push(['prepare', handle])
        return { amountIn: '295048673834589847793465' }
      },
      readNearDirectNativeHold: async (handle, sender) => {
        calls.push(['hold', handle, sender])
        return '204878000000000000000000'
      },
      discard: async handle => {
        calls.push(['discard', handle])
      }
    }
  )
  expect(result).toEqual({
    amountRaw: '385219347669179695586931',
    holdRaw: '204878000000000000000000'
  })
  expect(calls).toEqual([
    ['quote', '295048673834589847793465', 'private-swap'],
    ['prepare', 'probe'],
    ['hold', 'probe', 'ab'.repeat(32)],
    ['discard', 'probe']
  ])
})

test('native NEAR swap Max is empty when the hold covers the whole balance', async () => {
  await expect(
    estimateNearNativeSwapMaximum(
      {
        availableRaw: '100',
        tokenIn: {
          rheaChainId: 'near',
          rheaAddress: 'wrap.near',
          symbol: 'NEAR',
          decimals: 24,
          isNative: true
        },
        tokenOut: {
          rheaChainId: 'near',
          rheaAddress: 'usdc.near',
          symbol: 'USDC',
          decimals: 6,
          isNative: false
        },
        sender: 'alice.near',
        recipient: 'alice.near',
        purpose: 'wallet-swap',
        executionMode: 'main'
      },
      {
        quote: async () => ({ quoteHandle: 'probe' }),
        prepare: async () => ({ amountIn: '50' }),
        readNearDirectNativeHold: async () => '100',
        discard: async () => {}
      }
    )
  ).resolves.toEqual({ amountRaw: '0', holdRaw: '100' })
})

test('NEAR Direct Max uses the domain balance and a NEAR quote token', async () => {
  const availableRaw = '210100000000000000000000'
  const holdRaw = '50000000000000000000000'
  const listed = []
  const quoted = []
  const result = await estimateNearMoveMaximum(
    {
      asset: {
        asset: {
          id: 'near:mainnet/slip44:397',
          chainId: 'near:mainnet',
          kind: 'native'
        },
        metadata: { symbol: 'NEAR', decimals: 24 },
        balance: { availableRaw: '1000000000000000000000000' }
      },
      availableRaw,
      sender: 'ab'.repeat(32),
      recipient: 'ab'.repeat(32),
      purpose: 'private-transfer',
      executionMode: 'private',
      confidential: true
    },
    {
      listTokens: async request => {
        listed.push(request)
        return {
          tokens: [
            {
              assetId: 'nep141:wrap.near',
              blockchain: 'near',
              contractAddress: 'wrap.near',
              decimals: 24,
              price: 0,
              priceUpdatedAt: '1970-01-01T00:00:00.000Z',
              symbol: 'NEAR',
              rheaChainId: 'near',
              tokenListChainId: 900001,
              rheaAddress: 'wrap.near',
              isNative: true,
              sources: []
            }
          ],
          failedChainIds: []
        }
      },
      nearMaximum: (input, rhea) =>
        estimateNearNativeSwapMaximum(input, {
          quote: async (request, purpose) => {
            quoted.push([request.tokenIn.chain, request.amountIn, purpose, input.availableRaw])
            return { quoteHandle: 'probe' }
          },
          prepare: async () => ({ amountIn: requestAmount(availableRaw) }),
          readNearDirectNativeHold: async () => holdRaw,
          discard: async () => {}
        })
    }
  )
  expect(listed).toEqual([{ direction: 'from', tokenListChainIds: [900001] }])
  expect(quoted).toEqual([['near', '105050000000000000000000', 'private-transfer', availableRaw]])
  expect(result).toEqual({
    amountRaw: '160100000000000000000000',
    networkFeeRaw: holdRaw,
    networkFeeSymbol: 'NEAR',
    networkFeeDecimals: 24
  })
  expect(BigInt(result.amountRaw) <= BigInt(availableRaw)).toBe(true)
})

function requestAmount(availableRaw) {
  return (BigInt(availableRaw) / 2n).toString()
}
