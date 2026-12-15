import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import { assertEvmLegSummary, assertEvmSweepSummary, FOUR_MEME_BSC } from '@noir-wallet/bsc-trade'

const GAS_PRICE = 100_000_000n // 0.1 gwei

function evmAddress(label) {
  return `0x${createHash('sha256').update(label).digest('hex').slice(0, 40)}`
}

test('a BSC sweep is refused unless the signer reads exactly the planned transfer', () => {
  const transaction = {
    nonce: 3,
    gasPrice: GAS_PRICE.toString(),
    gasLimit: '21000',
    to: evmAddress('deposit'),
    value: '1000000000000000',
    input: '0x'
  }
  const from = evmAddress('leg')
  const summary = {
    from,
    to: transaction.to,
    nonce: '3',
    valueWei: transaction.value,
    gasLimit: '21000',
    gasPriceWei: transaction.gasPrice,
    calldataByteLength: 0,
    calldata: '0x'
  }
  expect(() => assertEvmSweepSummary(summary, { from, transaction })).not.toThrow()
  for (const change of [
    { to: evmAddress('attacker') },
    { valueWei: '1' },
    { from: evmAddress('other') },
    { calldataByteLength: 4 },
    { calldata: '0xdeadbeef', calldataByteLength: 4 },
    { gasLimit: '60000' },
    { gasPriceWei: '1' },
    { nonce: '4' }
  ]) {
    expect(() => assertEvmSweepSummary({ ...summary, ...change }, { from, transaction })).toThrow(
      'planned sweep'
    )
  }
})

test('any EVM leg transaction is refused unless the signer reads exactly what was planned', () => {
  const transaction = {
    nonce: 1,
    gasPrice: GAS_PRICE.toString(),
    gasLimit: '375000',
    to: FOUR_MEME_BSC.tokenManager2,
    value: '10000000000',
    input: '0x87f27655' + '00'.repeat(96)
  }
  const from = evmAddress('leg')
  const summary = {
    from,
    to: transaction.to,
    nonce: '1',
    valueWei: transaction.value,
    gasLimit: transaction.gasLimit,
    gasPriceWei: transaction.gasPrice,
    calldataByteLength: 100,
    calldata: transaction.input
  }
  expect(() => assertEvmLegSummary(summary, { from, transaction })).not.toThrow()
  for (const change of [
    { calldata: '0x87f27655' + '11'.repeat(96) },
    { to: evmAddress('attacker') },
    { valueWei: '20000000000' },
    { gasLimit: '30000000' }
  ]) {
    expect(() => assertEvmLegSummary({ ...summary, ...change }, { from, transaction })).toThrow(
      'planned transaction'
    )
  }
})
