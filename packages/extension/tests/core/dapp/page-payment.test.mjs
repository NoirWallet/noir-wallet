import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  completeAddresses,
  parsePageAmount,
  readPagePayments
} from '../../../src/lib/page-payment.ts'
import { parseTrustedExtensionRuntimeMessage } from '../../../src/lib/runtime-message-security.ts'
import { pagePaymentAmountRaw } from '../../../src/popup/services/page-zec-payment.ts'

const SHOP = '0x2222222222222222222222222222222222222222'
const OTHER = '0x3333333333333333333333333333333333333333'

test('reads the address, amount and network of an invoice', () => {
  const text = `Pay with USDT on BNB Smart Chain
Total 22.32 USDT
We've converted this price at our rate of approximately 1 USDT = 0.94 EUR
Payment unique address
${SHOP}
Amount to pay
22.32 USDT`
  expect(readPagePayments(text)).toEqual({
    candidates: [{ recipient: SHOP, amount: '22.32', symbol: 'USDT' }],
    chainId: 'eip155:56'
  })
})

test('leaves the network open when the page names none or several', () => {
  expect(readPagePayments(`${SHOP} 5 USDC`).chainId).toBeNull()
  expect(readPagePayments(`${SHOP} 5 USDC on Ethereum, BNB Chain or Base`).chainId).toBeNull()
  // Ethereum is only mentioned here: the invoice is on a network the reader does not know.
  expect(readPagePayments(`${SHOP} 5 USDC on Avalanche. We love Ethereum.`).chainId).toBeNull()
})

test('a rate, a transaction hash or a distant amount is not a payment', () => {
  expect(readPagePayments(`0x${'ab'.repeat(32)}`).candidates).toEqual([])
  expect(readPagePayments(`ref${SHOP} 5 USDT`).candidates).toEqual([])
  expect(readPagePayments(`${SHOP} 1 USDT = 0.94 EUR`).candidates[0].amount).toBeNull()
  // Bridged USDC is another token.
  expect(readPagePayments(`${SHOP} 25 USDC.e on Polygon`).candidates[0].amount).toBeNull()
  expect(readPagePayments(`${SHOP}${' '.repeat(700)}5 USDT`).candidates[0].amount).toBeNull()
})

test('a currency may come first, but not with a rate or a number of minutes', () => {
  const read = text => readPagePayments(`${text}\n${SHOP}`).candidates[0]
  expect(read('Amount: USDC 22.32')).toMatchObject({ amount: '22.32', symbol: 'USDC' })
  expect(read('Pay in USDT 20 minutes left').symbol).toBeNull()
  expect(read('USDC 0.94 EUR').symbol).toBeNull()
})

test('completes a shortened address only when a single one fits', () => {
  const short = '22.32 USDT to 0x2222...2222'
  expect(completeAddresses(short, () => `<i data-copy="${SHOP}"></i>`)).toContain(SHOP)
  expect(completeAddresses(short, () => `<i data-copy="${OTHER}"></i>`)).toBe(short)
  const lookalike = `0x2222${'3'.repeat(32)}2222`
  expect(completeAddresses(short, () => `${SHOP} ${lookalike}`)).toBe(short)
})

test('each address keeps the amount written near it, once', () => {
  const text = `${SHOP}\n5 USDT\n${'-'.repeat(700)}\n${OTHER}\n7 USDT\n${SHOP}`
  expect(readPagePayments(text).candidates).toEqual([
    { recipient: SHOP, amount: '5', symbol: 'USDT' },
    { recipient: OTHER, amount: '7', symbol: 'USDT' }
  ])
})

test('counts every address, so that one among many never looks alone', () => {
  const many = Array.from({ length: 40 }, (_, index) => `0x${String(index).padStart(40, 'a')}`)
  expect(readPagePayments(many.join('\n')).candidates).toHaveLength(40)
})

test('never chooses between two amounts', () => {
  for (const other of ['Network fee 1 USDT', 'Minimum 5 USDC', '1,234 USDT']) {
    expect(readPagePayments(`${other}\n${SHOP}\n5 USDT`).candidates[0].amount).toBeNull()
  }
  expect(readPagePayments(`Order 2 500 USDT ${SHOP}`).candidates[0].amount).toBeNull()
  expect(readPagePayments(`${SHOP} 22.32 USDT`).candidates[0].amount).toBe('22.32')
})

test('an amount that could mean two things is left to the user', () => {
  for (const [written, amount] of [
    ['22.32', '22.32'],
    ['22,32', '22.32'],
    ['1,234.56', '1234.56'],
    ['1.234,56', '1234.56'],
    ['1\u00a0234,56', '1234.56'],
    ['1 234,56', null],
    ['1,234', null],
    ['1.2.3', null],
    ['0', null],
    ['1e5', null]
  ]) {
    expect(parsePageAmount(written)).toBe(amount)
  }
  // Dollars written with a dot for thousands look like a small amount.
  expect(readPagePayments(`${SHOP} 1.500 USDT`).candidates[0].amount).toBeNull()
  expect(readPagePayments(`${SHOP} 1.500 BNB`).candidates[0].amount).toBe('1.500')
  expect(pagePaymentAmountRaw('1.500', { symbol: 'USDT', decimals: 18 })).toBeNull()
  expect(pagePaymentAmountRaw('22.32', { decimals: 18 })).toBe('22320000000000000000')
  expect(pagePaymentAmountRaw('0.0000001', { decimals: 6 })).toBeNull()
})

test('a page payment request carries an address, a currency and an amount, nothing else', () => {
  const message = {
    type: 'PAY_PAGE_WITH_ZEC',
    origin: 'https://shop.example',
    chainId: 'eip155:56',
    tokenContract: null,
    recipient: SHOP,
    amountRaw: '5'
  }
  expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
  for (const change of [
    { recipient: 'shop.eth' },
    { amountRaw: '0' },
    { amountRaw: 5 },
    { chainId: 'bip122:0' },
    { tokenContract: 'USDT' },
    { data: '0x' }
  ]) {
    expect(() => parseTrustedExtensionRuntimeMessage({ ...message, ...change })).toThrow()
  }
})
