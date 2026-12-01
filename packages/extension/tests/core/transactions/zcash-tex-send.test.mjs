import assert from 'node:assert/strict'
import test from 'node:test'
import { bech32, bech32m } from '@scure/base'
import {
  resolveZcashTransferFundingSource,
  zcashTransferOutputAddress
} from '../../../src/core/zcash/address.ts'
import { resolveZcashSendRecipientInput } from '../../../src/popup/services/zcash-send-validation.ts'

const mainnet = 'tex1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5a8q78l'
const testnet = 'textest1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5yflgzy'
const transparentMainnet = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'

test('valid TEX bypasses name lookup and preserves the reviewed address', () => {
  for (const address of [mainnet, mainnet.toUpperCase()]) {
    assert.deepEqual(resolveZcashSendRecipientInput(` ${address} `, 'mainnet'), {
      resolvedAddress: address,
      znsInput: '',
      formatError: null
    })
  }
  assert.equal(resolveZcashSendRecipientInput('noir.zec', 'mainnet').znsInput, 'noir.zec')
})

test('invalid TEX never falls through to name lookup or transaction construction', () => {
  const words = bech32m.decode(mainnet).words
  for (const address of [
    `${mainnet.slice(0, -1)}q`,
    'tex1short',
    `T${mainnet.slice(1)}`,
    bech32.encode('tex', words),
    testnet
  ]) {
    const result = resolveZcashSendRecipientInput(address, 'mainnet')
    assert.equal(result.resolvedAddress, '')
    assert.equal(result.znsInput, '')
    assert.ok(result.formatError)
    assert.throws(() => zcashTransferOutputAddress(address, 'mainnet', 'transparent'))
  }
})

test('TEX permits only transparent funding and maps to the matching P2PKH output', () => {
  assert.equal(zcashTransferOutputAddress(mainnet, 'mainnet', 'transparent'), transparentMainnet)
  assert.equal(
    zcashTransferOutputAddress(testnet, 'testnet', 'transparent'),
    'tm9ogR9KukTCiTKvrsSxQwFv2x1vhZTydav'
  )
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'shielded'), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', undefined), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'transparent', 'memo'), /memo/)
  assert.equal(
    zcashTransferOutputAddress(transparentMainnet, 'mainnet', 'shielded'),
    transparentMainnet
  )
})

test('omitted funding defaults to transparent only for a TEX recipient', () => {
  assert.equal(resolveZcashTransferFundingSource(mainnet, undefined), 'transparent')
  assert.equal(resolveZcashTransferFundingSource(transparentMainnet, undefined), 'shielded')
  assert.equal(resolveZcashTransferFundingSource(transparentMainnet, 'transparent'), 'transparent')
  assert.throws(() => resolveZcashTransferFundingSource(mainnet, 'shielded'), /transparent/)
  assert.throws(() => resolveZcashTransferFundingSource(mainnet, null), /fundingSource/)
})
