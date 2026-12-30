import { test } from 'node:test'
import { expect } from '@playwright/test'

import { swapTokenBalanceKey } from '../../../src/popup/services/swap-page-model.ts'
import { createSwapPickerAdapter } from '../../../src/popup/services/swap-token-selection.ts'
import { sortTokenPickerRows } from '../../../src/popup/services/token-selector-visibility.ts'

function token(assetId, symbol, price, blockchain = 'eth') {
  return { assetId, symbol, price, blockchain, decimals: 18, priceUpdatedAt: '' }
}

test('ranks held tokens using shared prices even when catalog prices disagree', () => {
  const tokens = [
    token('missing', 'MISSING', 100),
    token('zero', 'ZERO', 100),
    token('unpriced', 'UNPRICED', 200),
    token('second', 'SECOND', 100),
    token('first', 'FIRST', 1),
    token('native-zec', 'ZEC', 1, 'zec')
  ]
  const balances = new Map([
    [swapTokenBalanceKey(tokens[1]), '0'],
    [swapTokenBalanceKey(tokens[2]), '500'],
    [swapTokenBalanceKey(tokens[3]), '10'],
    [swapTokenBalanceKey(tokens[4]), '100']
  ])

  const prices = new Map([
    ['first', '2'],
    ['second', '10']
  ])

  const { balance, compareTies } = createSwapPickerAdapter({
    balances,
    tokenKey: item => item.assetId,
    priceForToken: item => prices.get(item.assetId),
    previousOrder: new Map(tokens.map((item, index) => [item.assetId, index]))
  })
  expect(
    sortTokenPickerRows(tokens, balance, 'all', compareTies).map(item => item.assetId)
  ).toEqual(['native-zec', 'first', 'second', 'unpriced', 'zero', 'missing'])
})

test('does not mutate provider order when balances are unavailable', () => {
  const tokens = Object.freeze([token('b', 'B', 1), token('a', 'A', 1)])
  const { balance, compareTies } = createSwapPickerAdapter({
    tokenKey: item => item.assetId,
    priceForToken: item => item.price
  })
  expect(sortTokenPickerRows(tokens, balance, 'all', compareTies)).toEqual(tokens)
})
