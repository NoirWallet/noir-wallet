import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  calculateSwapPriceImpact,
  getSwapAmountValues,
  resolveSwapMarketPrice
} from '../../../src/popup/services/swap-estimate.ts'

test.describe('Swap market valuation', () => {
  test('updates fiat values while the rate follows the executable output', () => {
    const amounts = { amountIn: '2.5', amountOut: '98', tokenInPrice: 40, tokenOutPrice: 1 }
    expect(getSwapAmountValues(amounts)).toEqual({ rate: '39.2', fromFiat: '100', toFiat: '98' })
    expect(getSwapAmountValues({ ...amounts, tokenInPrice: 42, tokenOutPrice: 1.1 })).toEqual({
      rate: '39.2',
      fromFiat: '105',
      toFiat: '107.8'
    })
    expect(getSwapAmountValues({ ...amounts, amountOut: '' })).toEqual({
      rate: '...',
      fromFiat: '100',
      toFiat: ''
    })
  })

  test('preserves the quoted exchange rate when the price store has no quote', () => {
    const assetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
    const token = { assetId, price: 10 }
    const quote = { assetId, priceUsd: '1', sourceUpdatedAt: Date.now() }
    expect(resolveSwapMarketPrice(token, { quotes: [quote] }, 'mainnet')).toBe(1)
    expect(resolveSwapMarketPrice(token, { quotes: [] }, 'mainnet')).toBeUndefined()
    const amounts = { amountIn: '2', amountOut: '1', tokenInPrice: undefined, tokenOutPrice: 1 }
    expect(getSwapAmountValues(amounts)).toEqual({ rate: '0.5', fromFiat: '', toFiat: '1' })
    expect(calculateSwapPriceImpact(amounts)).toBeUndefined()
  })
})
