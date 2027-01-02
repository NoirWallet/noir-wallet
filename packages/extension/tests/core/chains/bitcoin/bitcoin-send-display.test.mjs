import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  readBitcoinSendReview,
  formatBitcoinInputAddressType,
  getBitcoinSendApprovalError,
  isBitcoinBalanceKnown,
  isBitcoinSendAmountValid
} from '../../../../src/services/send/bitcoin-send-model'
import { BitcoinWalletClientError } from '../../../../src/services/chains/bitcoin/bitcoin-wallet-client.ts'

function input(scriptType) {
  return { scriptType }
}

test('Bitcoin review binds a single recipient and preserves exact or Max intent across fee changes', () => {
  const recipient = 'destination'
  const exact = { recipient, amount: { mode: 'exact', valueSats: '1000' } }
  const max = { recipient, amount: { mode: 'max' } }
  const output = { classification: 'recipient', address: recipient, amountSats: '1000' }
  const summary = {
    schema: 'bitcoin.psbt.v1',
    fields: { inputs: [input('p2wpkh')], signer: 'sender', outputs: [output], feeSats: '100' }
  }
  expect(readBitcoinSendReview(summary, exact).total).toBe('0.000011')
  const repriced = {
    ...summary,
    fields: { ...summary.fields, feeSats: '200', outputs: [{ ...output, amountSats: '900' }] }
  }
  expect(readBitcoinSendReview(repriced, exact)).toBeNull()
  expect(readBitcoinSendReview(repriced, max).amount).toBe('0.000009')
  for (const outputs of [
    [],
    [output, output],
    [output, { ...output, address: 'other' }],
    [{ ...output, address: 'other' }],
    [{ ...output, amountSats: '0' }]
  ]) {
    expect(
      readBitcoinSendReview({ ...summary, fields: { ...summary.fields, outputs } }, max)
    ).toBeNull()
  }
  expect(readBitcoinSendReview({ schema: 'evm.transaction.v1' }, max)).toBeNull()
})

test.describe('Bitcoin Send display policy', () => {
  test('labels every released Bitcoin input type from the immutable signing summary', () => {
    expect(formatBitcoinInputAddressType([input('p2pkh')])).toBe('Legacy · BIP-44')
    expect(formatBitcoinInputAddressType([input('p2sh-p2wpkh')])).toBe('Nested SegWit · BIP-49')
    expect(formatBitcoinInputAddressType([input('p2wpkh')])).toBe('Native SegWit · BIP-84')
    expect(formatBitcoinInputAddressType([input('p2tr')])).toBe('Taproot · BIP-86')
  })

  test('does not mislabel empty or mixed-script summaries as BIP-84', () => {
    expect(formatBitcoinInputAddressType([])).toBe('Bitcoin')
    expect(formatBitcoinInputAddressType([input('p2wpkh'), input('p2pkh')])).toBe(
      'Mixed Bitcoin inputs'
    )
  })

  test('allows controller validation while the first Bitcoin balance scan is still loading', () => {
    expect(isBitcoinBalanceKnown(0)).toBe(false)
    expect(isBitcoinBalanceKnown(1)).toBe(true)
    expect(
      isBitcoinSendAmountValid({
        sendMaximum: false,
        amountRaw: '110000',
        availableRaw: '0',
        balanceKnown: false
      })
    ).toBe(true)
    expect(
      isBitcoinSendAmountValid({
        sendMaximum: false,
        amountRaw: '110000',
        availableRaw: '0',
        balanceKnown: true
      })
    ).toBe(false)
  })

  test('tells the user they rejected a Bitcoin signature', () => {
    expect(
      getBitcoinSendApprovalError(
        new BitcoinWalletClientError('user-rejected', 'The Bitcoin signing request was rejected')
      )
    ).toBe('You rejected the signature. Review this action again.')
  })
})
