import assert from 'node:assert/strict'
import test from 'node:test'
import { parseZcashPaymentLink } from '../../../../src/core/zcash/payment-link.ts'

const address = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'

test('a ZIP 321 link with one recipient fills address, amount and memo', () => {
  assert.deepEqual(parseZcashPaymentLink(`zcash:${address}`), { address })
  assert.deepEqual(parseZcashPaymentLink(` zcash:${address}?amount=0.0066276&label=Shop `), {
    address,
    amount: '0.0066276'
  })
  assert.deepEqual(parseZcashPaymentLink(`zcash:?address=${address}&amount=1&memo=VGhhbmtz`), {
    address,
    amount: '1',
    memo: 'Thanks'
  })
})

test('links this form cannot pay in full are left alone', () => {
  for (const value of [
    address,
    'zcash:?amount=1',
    `zcash:${address}?amount=1&amount=2`,
    `zcash:${address}?amount=0.123456789`,
    `zcash:${address}?amount=1e3`,
    `zcash:${address}?amount=1&address.1=${address}&amount.1=2`,
    `zcash:${address}?req-deadline=1`,
    `zcash:${address}?memo=_w`,
    `zcash:${address}?memo=${'QUFB'.repeat(171)}`
  ]) {
    assert.equal(parseZcashPaymentLink(value), null, value)
  }
})
