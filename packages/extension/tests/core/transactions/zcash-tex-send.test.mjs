import assert from 'node:assert/strict'
import test from 'node:test'
import { bech32, bech32m } from '@scure/base'
import {
  assertZcashTransferFunding,
  hasTransparentIncludingUnifiedEncoding,
  parseZcashRecipient,
  resolveProviderPayment,
  zcashTransferOutputAddress
} from '../../../src/core/zcash/address.ts'
import {
  getNu8SendQuoteFailure,
  resolveZcashSendRecipientInput
} from '../../../src/popup/services/zcash-send-validation.ts'

const mainnet = 'tex1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5a8q78l'
const testnet = 'textest1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5yflgzy'
const bonsaiMainnet =
  'tu1ej886rq24fpfl53k0ku55z7a7fzeddvp3yksmxzupx4n867j60gzwax6kw8s5g8ukmlhc2g6h4vcq68r95p8a6zy'
const bonsaiTestnet =
  'tutest1fqaahaf63yv5vu3w6kg3jp0u49cq3uhnc0qz98tqr3zal8adanpzgeqqum6907rcn90rnhpwe6gr9tsvnuh2utst'
const transparentMainnet = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'
// Sapling encoding vectors from librustzcash `zcash_keys/src/encoding.rs`.
const saplingMainnet =
  'zs1qqqqqqqqqqqqqqqqqqcguyvaw2vjk4sdyeg0lc970u659lvhqq7t0np6hlup5lusxle75c8v35z'
const saplingTestnet =
  'ztestsapling1qqqqqqqqqqqqqqqqqqcguyvaw2vjk4sdyeg0lc970u659lvhqq7t0np6hlup5lusxle75ss7jnk'

test('valid TEX bypasses name lookup and preserves the reviewed address', () => {
  for (const [address, network] of [
    [mainnet, 'mainnet'],
    [mainnet.toUpperCase(), 'mainnet'],
    [testnet, 'testnet']
  ]) {
    const { recipient, formatError } = resolveZcashSendRecipientInput(` ${address} `, network)
    assert.equal(formatError, null)
    assert.equal(recipient?.kind, 'address')
    assert.equal(recipient?.address, address)
    assert.equal(hasTransparentIncludingUnifiedEncoding(address), false)
  }
})

test('both networks route Bonsai addresses through NU8 and require that path for payment', () => {
  for (const [address, network] of [
    [bonsaiMainnet, 'mainnet'],
    [bonsaiTestnet, 'testnet']
  ]) {
    assert.equal(hasTransparentIncludingUnifiedEncoding(address), true)
    assert.deepEqual(resolveProviderPayment(address, network), {
      fundingSource: 'shielded',
      nu8: true
    })
    assert.throws(() =>
      resolveProviderPayment(address, network === 'mainnet' ? 'testnet' : 'mainnet')
    )
    assert.throws(() => resolveProviderPayment(address, network, 'transparent', 'memo'))
    assert.doesNotThrow(() => assertZcashTransferFunding(address, 'bonsai'))
    assert.throws(() => zcashTransferOutputAddress(address, network, 'transparent'))
    const { prefix, words } = bech32m.decode(address, false)
    for (const malformed of [
      `${prefix}1short`,
      address.toUpperCase(),
      `T${address.slice(1)}`,
      bech32.encode(prefix, words, false)
    ]) {
      assert.equal(hasTransparentIncludingUnifiedEncoding(malformed), false)
      assert.equal(resolveZcashSendRecipientInput(malformed, network).recipient, null)
    }
  }
  const { words } = bech32m.decode(bonsaiTestnet, false)
  for (const prefix of ['te', 'tetest', 'zu', 'zutest']) {
    assert.equal(
      hasTransparentIncludingUnifiedEncoding(bech32m.encode(prefix, words, false)),
      false
    )
  }
})

test('NU8 quote failure only marks the amount when funds do not cover payment and fee', () => {
  const wrapper =
    'An generic error occurred: Failed to propose transfer. Possibly insufficient permitted funds:'
  const insufficient = getNu8SendQuoteFailure(
    new Error(
      `${wrapper} InsufficientFunds { available: Zatoshis(1000000), required: Zatoshis(1010000) }`
    ),
    false
  )
  assert.equal(insufficient.amountError, true)
  assert.equal(insufficient.retryable, false)
  assert.match(insufficient.message, /amount and network fee/)
  assert.deepEqual(getNu8SendQuoteFailure(null, true), insufficient)
  const incompatible = getNu8SendQuoteFailure(
    new Error(`${wrapper} IncompatibleTxVersion(Nu7)`),
    false
  )
  assert.equal(incompatible.amountError, false)
  assert.match(incompatible.message, /incompatible/)
  const unknown = getNu8SendQuoteFailure(new Error(`${wrapper} UnknownProposalError`), false)
  assert.equal(unknown.amountError, false)
  assert.equal(unknown.retryable, true)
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
    assert.equal(result.recipient, null)
    assert.ok(result.formatError)
    assert.throws(() => zcashTransferOutputAddress(address, 'mainnet', 'transparent'))
  }
})

test('unknown checksummed address formats cannot be resolved as ZNS names or sent', () => {
  const words = bech32m.decode(mainnet).words
  for (const encoding of [bech32, bech32m]) {
    const futureAddress = encoding.encode('future', words)
    assert.throws(() => parseZcashRecipient(futureAddress, 'mainnet', true), /unsupported/i)
    assert.throws(() => zcashTransferOutputAddress(futureAddress, 'mainnet', 'transparent'))
  }
})

test('only Legacy payments can spend directly to TEX recipients on either network', () => {
  for (const [address, network, output] of [
    [mainnet, 'mainnet', transparentMainnet],
    [testnet.toUpperCase(), 'testnet', 'tm9ogR9KukTCiTKvrsSxQwFv2x1vhZTydav']
  ]) {
    assert.equal(zcashTransferOutputAddress(address, network, 'transparent'), output)
    assert.throws(() => assertZcashTransferFunding(address, 'bonsai'), /Legacy/)
  }
  assert.doesNotThrow(() => assertZcashTransferFunding(transparentMainnet, 'bonsai'))
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'shielded'), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', undefined), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'transparent', 'memo'), /memo/)
  assert.equal(
    zcashTransferOutputAddress(transparentMainnet, 'mainnet', 'shielded'),
    transparentMainnet
  )
})

test('the provider defaults TEX to Legacy and never switches explicit Bonsai funding', () => {
  const source = (address, requested) =>
    resolveProviderPayment(address, 'mainnet', requested).fundingSource
  assert.equal(source(mainnet), 'transparent')
  assert.equal(source(transparentMainnet), 'shielded')
  assert.equal(source(transparentMainnet, 'transparent'), 'transparent')
  assert.equal(source(transparentMainnet, 'bonsai'), 'bonsai')
  assert.throws(() => source(mainnet, 'bonsai'), /Legacy/)
  assert.throws(() => source(mainnet, null), /funding source/)
})

test('Sapling addresses are validated as Bech32, including data characters 0 and l', () => {
  for (const [address, network] of [
    [saplingMainnet, 'mainnet'],
    [saplingTestnet, 'testnet']
  ]) {
    const { recipient, formatError } = resolveZcashSendRecipientInput(address, network)
    assert.equal(formatError, null)
    assert.equal(recipient?.scheme, 'zcash-sapling')
    assert.equal(zcashTransferOutputAddress(address, network, 'shielded', 'memo'), address)
  }
  assert.throws(() => parseZcashRecipient(saplingMainnet, 'testnet'), /different network/)
  assert.throws(() => parseZcashRecipient(saplingTestnet, 'mainnet'), /different network/)
})

test('malformed Sapling addresses are rejected before transaction construction', () => {
  const { words } = bech32.decode(saplingMainnet)
  for (const address of [
    `${saplingMainnet.slice(0, -1)}q`,
    bech32.encode('zs', bech32.toWords(new Uint8Array(42))),
    bech32m.encode('zs', words),
    bech32.encode('zsx', words)
  ]) {
    assert.equal(resolveZcashSendRecipientInput(address, 'mainnet').recipient, null)
    assert.throws(() => zcashTransferOutputAddress(address, 'mainnet', 'shielded'))
  }
})

test('a mistyped t1 or u1 address fails its checksum before it is offered for payment', () => {
  const unifiedMainnet =
    'u12vgw888ehtj3y42epkehdxwf5m39g2laejtnld0gc2czn8d8q6jsfrdqv38er7lg7h0aq0wdj6rv0rhewwa2gy9565ww79ctdgqh4nrz3vnvzqjuyt74p7whacmxf8fgcze0ug4fc4mh44mnkx46utjvwy4588wc87jzgpfmwsdng77w'
  for (const address of [transparentMainnet, unifiedMainnet]) {
    assert.equal(resolveZcashSendRecipientInput(address, 'mainnet').recipient?.address, address)
    assert.equal(resolveProviderPayment(address, 'mainnet').nu8, false)
    const typo = address.slice(0, -1) + (address.endsWith('z') ? 'y' : 'z')
    assert.deepEqual(resolveZcashSendRecipientInput(typo, 'mainnet'), {
      recipient: null,
      formatError: 'Enter a valid Zcash address.'
    })
    assert.throws(() => resolveProviderPayment(typo, 'mainnet'))
  }
})
