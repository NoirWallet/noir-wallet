import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deriveZcashViewingKeyIdentities } from '../../../../src/infrastructure/keyring/zcash-viewing-key.ts'
import {
  mapWasmAccountAddresses,
  mapWasmShieldedAddresses,
  mergeAccountAddresses
} from '../../../../src/core/zcash/account-addresses.ts'
import {
  getLedgerShieldedAddressPath,
  getZcashDerivationPaths
} from '../../../../src/lib/zcash-derivation.ts'
import { selectShieldedReceiveAddress } from '../../../../src/core/wallet/shielded-address-history.ts'
import {
  projectWalletNetwork,
  withNetworkAddresses
} from '../../../../src/store/wallet-network-projection.ts'
import { createAccountNetworksClient } from '../../../../src/services/account/account-networks-client.ts'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId
} from '../../../../src/core/chains/registry/index.ts'

const raw = {
  transparent: 't1primary',
  unified: 'u1initial',
  full_unified: 'u1full',
  address_index: 0
}
const primary = mapWasmAccountAddresses(raw)

test('Ledger shielded address requests keep change and address at zero', () => {
  assert.equal(getLedgerShieldedAddressPath('mainnet', 0), "44'/133'/0'/0/0")
  assert.equal(getLedgerShieldedAddressPath('testnet', 2), "44'/1'/2'/0/0")
  for (const index of [-1, 1.5, 2147483648]) {
    assert.throws(() => getLedgerShieldedAddressPath('mainnet', index), Error)
  }
})

async function loadZcashWasm(context) {
  globalThis.self = new EventTarget()
  context.after(() => delete globalThis.self)
  const wasm = await import('../../../../src/wasm/zcash/zcash_wallet_wasm.js')
  wasm.initSync({
    module: readFileSync(
      new URL('../../../../src/wasm/zcash/zcash_wallet_wasm_bg.wasm', import.meta.url)
    )
  })
  return wasm
}

function signBirthdayRecord(wasm, phrase, network, accountIndex, record) {
  const message = `NoirWallet Birthday Registry\nAction: Register\nAddress: ${record.address}\nTimestamp: ${record.timestamp}\nCiphertext: ${record.ciphertext}`
  const { signature } = wasm.sign_message_with_transparent(
    network,
    wasm.mnemonic_to_spending_key(network, phrase, '', accountIndex),
    message
  )
  return { ...record, signature }
}

test('Birthday Registry uses the fixed WASM receiver and V1 signed message on each network', async context => {
  const wasm = await loadZcashWasm(context)
  const { createBirthdayIdentity } =
    await import('../../../../src/infrastructure/worker/birthday-identity.ts')
  const phrase = 'abandon '.repeat(11) + 'about'
  const timestamp = 1796745600
  const vectors = [
    {
      network: 'mainnet',
      wasmNetwork: 'main',
      accountIndex: 0,
      address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
      querySignature:
        '20c50da32abfc23f71fe64ca81bc9a819a749c3cc8c331b6c966f4cc5118d0dc9a44da3eaf237b3e765ef809886b922d41defa360c7d5c751bdeef9d2782575a7d'
    },
    {
      network: 'testnet',
      wasmNetwork: 'test',
      accountIndex: 0,
      address: 'tmV1zYhR2xisn6VWdCNKHpeD4S7L1U1nPH6',
      querySignature:
        '1f4c6da33769d936ef275c6593d10df9c9a1f6b95e3015151d4640f66839da920e32338b7929e92e842e784039af7b3f7eea75716b9cd7f576b4c376fd415b6d4e'
    }
  ]

  for (const { network, wasmNetwork, accountIndex, address, querySignature } of vectors) {
    const identity = createBirthdayIdentity(phrase, network, accountIndex)
    assert.equal(identity.address, address)
    assert.deepEqual(identity.query(timestamp), { address, timestamp, signature: querySignature })
    const record = await identity.register(2800000, timestamp)
    const signed = signBirthdayRecord(wasm, phrase, wasmNetwork, accountIndex, record)
    assert.equal(record.address, address)
    assert.equal(record.timestamp, timestamp)
    assert.equal(record.signature.slice(2), signed.signature.slice(2))
    const reopened = createBirthdayIdentity(phrase, network, accountIndex)
    assert.equal(await reopened.open(record), 2800000)
  }
})

test('Birthday Registry authenticates historical records before recovering the height', async context => {
  const wasm = await loadZcashWasm(context)
  const { createBirthdayIdentity } =
    await import('../../../../src/infrastructure/worker/birthday-identity.ts')
  const phrase = 'abandon '.repeat(11) + 'about'
  const identity = createBirthdayIdentity(phrase, 'testnet', 1)
  const record = {
    address: 'tmWgoFsWH9MuH6iADAcDqp8boc4MgaP2SfK',
    timestamp: 1796745600,
    ciphertext:
      'AQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGht6iK1EyDqJ4wPT-f8vwd23YSUQiX_ADwJ9gImiYRUO8jlNeNWGBytoO2QWcNg37QgGjAXbm4W1XD24F9f0Aay9oOnwrwWc5RsQDefsRXvthCCtsadiGlAy6qHVR5hBk9WYxPD7s32OtETXA2eXJ5BKSrUHp4cuKafwF57o7RK0nf8DLIHv',
    signature:
      '1c881a42fafa933cef97836c8f10ceccb17f455c28fca6adeace23e1ec0f9d5bac704efc77a43e4e6bb7bbd8a5650df7fe23d0add9c2873d82ad68e41b2912dcd2'
  }
  for (const signature of [
    `0x${record.signature.toUpperCase()}`,
    Buffer.from(record.signature, 'hex').toString('base64')
  ]) {
    assert.equal(await identity.open({ ...record, signature }), 2800000)
  }

  const signRecord = (candidate, network = 'test', accountIndex = 1) =>
    signBirthdayRecord(wasm, phrase, network, accountIndex, candidate)

  const invalidRecord = { message: 'Invalid Birthday Registry record' }
  const tampered = Buffer.from(record.ciphertext, 'base64url')
  tampered[tampered.length - 1] ^= 1
  const tamperedCiphertext = { ...record, ciphertext: tampered.toString('base64url') }
  const otherNetwork = createBirthdayIdentity(phrase, 'mainnet', 1)
  const otherAccount = createBirthdayIdentity(phrase, 'testnet', 0)
  for (const candidate of [
    { ...record, timestamp: record.timestamp + 1 },
    { ...record, signature: identity.query(record.timestamp).signature },
    signRecord(record, 'test', 0),
    tamperedCiphertext,
    signRecord(tamperedCiphertext)
  ]) {
    await assert.rejects(identity.open(candidate), invalidRecord)
  }
  await assert.rejects(
    otherNetwork.open(signRecord({ ...record, address: otherNetwork.address }, 'main')),
    invalidRecord
  )
  await assert.rejects(
    otherAccount.open(signRecord({ ...record, address: otherAccount.address }, 'test', 0)),
    invalidRecord
  )
})

test('a viewing key matches the WASM transparent identity only for its own network and receiver', async context => {
  const wasm = await loadZcashWasm(context)
  const phrase = 'abandon '.repeat(11) + 'about'
  const spendingKey = wasm.mnemonic_to_spending_key('test', phrase, '', 0)
  const viewingKey = spendingKey.to_unified_full_viewing_key()
  const ufvk = viewingKey.encode('test')
  viewingKey.free()
  spendingKey.free()
  const addresses = mapWasmAccountAddresses(wasm.mnemonic_to_addresses('test', phrase, '', 0))
  assert.ok(addresses.transparentAddressIndex > 0)
  const keys = deriveZcashViewingKeyIdentities(ufvk, 'testnet', addresses)
  for (const index of [undefined, 0]) {
    assert.deepEqual(
      index === 0 ? keys.legacy : keys.current,
      wasm.mnemonic_to_transparent_address(
        'test',
        phrase,
        '',
        0,
        index ?? addresses.transparentAddressIndex
      )
    )
  }
  const other = mapWasmAccountAddresses(wasm.mnemonic_to_addresses('test', phrase, '', 1))
  assert.throws(() => deriveZcashViewingKeyIdentities(ufvk, 'testnet', other), /unavailable/)
  assert.throws(() => deriveZcashViewingKeyIdentities(ufvk, 'mainnet', addresses), /unavailable/)
})

test('Bonsai signing binds the offline receiver to the approved account and unlock session', async context => {
  const wasm = await loadZcashWasm(context)
  const { getBonsaiSigningAddress, signBonsaiMessage } =
    await import('../../../../src/infrastructure/worker/bonsai-message.ts')
  const mnemonic = 'abandon '.repeat(11) + 'about'
  const binding = { globalUnlockEpoch: 'global-unlock:1', credentialGenerationId: 'generation:1' }
  const credential = { ...binding, keyDomainId: 'wallet-a', mnemonic }
  const message = 'Noir\nSignature test \u{1F510}'
  for (const [network, net] of [
    ['mainnet', 'main'],
    ['testnet', 'test']
  ]) {
    const accountIndex = 3
    const bonsai = wasm.mnemonic_to_bonsai_address(net, mnemonic, '', accountIndex)
    const session = { ...binding, network, accounts: new Map([[accountIndex, { bonsai }]]) }
    const input = { ...binding, walletId: credential.keyDomainId, network, accountIndex }
    const expectedAddress = getBonsaiSigningAddress(input, session)
    const request = { ...input, expectedAddress, message }
    const signed = signBonsaiMessage(request, session, credential)
    assert.equal(signed.address, bonsai)
    assert.equal(
      wasm.verify_message_with_bonsai(net, bonsai, message, signed.pubkey, signed.signature),
      true
    )
    if (network === 'testnet') continue

    assert.throws(() => getBonsaiSigningAddress(input, undefined), /unavailable/)
    for (const changed of [
      { network: 'testnet' },
      { accountIndex: 0 },
      { globalUnlockEpoch: 'global-unlock:2' }
    ]) {
      assert.throws(() => getBonsaiSigningAddress({ ...input, ...changed }, session), /unavailable/)
    }
    for (const changed of [
      undefined,
      { ...credential, credentialGenerationId: 'generation:2' },
      { ...credential, keyDomainId: 'wallet-b' }
    ]) {
      assert.throws(() => signBonsaiMessage(request, session, changed), /credential/)
    }
    const other = wasm.mnemonic_to_bonsai_address(net, mnemonic, '', 0)
    const mismatched = { ...request, expectedAddress: other }
    assert.throws(() => signBonsaiMessage(mismatched, session, credential), /approved address/)
    session.accounts.set(accountIndex, { bonsai: other })
    assert.throws(() => signBonsaiMessage(mismatched, session, credential), /approved address/)
  }
})

test('primary transparent paths use the returned child index, including zero and nonzero', () => {
  for (const index of [0, 1, 42, 0x7fffffff]) {
    const addresses = mapWasmAccountAddresses({ ...raw, address_index: index })
    assert.equal(addresses.transparentAddressIndex, index)
    assert.equal(
      getZcashDerivationPaths('mainnet', "m/32'/133'/0'", addresses, addresses.transparent)
        .transparent,
      `m/44'/133'/0'/0/${index}`
    )
  }
  for (const index of [undefined, null, -1, 0.5, NaN, Infinity, '0', 0x80000000]) {
    const addresses = mapWasmAccountAddresses({ ...raw, address_index: index })
    assert.equal(addresses.transparentAddressIndex, undefined)
    assert.equal(
      getZcashDerivationPaths('mainnet', "m/32'/133'/0'", addresses, 't1primary').transparent,
      null
    )
  }
  assert.equal(
    mapWasmAccountAddresses({ ...raw, transparent: null }).transparentAddressIndex,
    undefined
  )
})

test('address refresh keeps a rotated receive address and binds the index to the transparent receiver', () => {
  const rotated = { ...primary, shielded: 'u1rotated', fullUnified: 'u1rotatedfull' }
  assert.deepEqual(mergeAccountAddresses(rotated, { ...primary, transparentAddressIndex: 7 }), {
    ...rotated,
    transparentAddressIndex: 7
  })
  const unknown = { transparent: 't1primary', shielded: 'u1initial' }
  assert.equal(mergeAccountAddresses(rotated, unknown).transparentAddressIndex, 0)
  assert.equal(
    mergeAccountAddresses(rotated, { ...unknown, transparent: 't1different' })
      .transparentAddressIndex,
    undefined
  )
  const next = mapWasmShieldedAddresses({
    ...raw,
    unified: 'u1next',
    address_index: null,
    transparent: null
  })
  const selected = selectShieldedReceiveAddress(
    {
      networkAddresses: { mainnet: { ...primary, ...next } },
      networkShieldedReceiveAddressHistory: {
        mainnet: [{ shielded: primary.shielded, fullUnified: primary.fullUnified }]
      }
    },
    'mainnet',
    primary.shielded
  )
  assert.equal(selected.transparentAddressIndex, 0)
  assert.equal(selected.transparent, primary.transparent)
})

test('refresh keeps the stored Bonsai receiver until derivation supplies its replacement', () => {
  const stored = { ...primary, bonsai: 'stored-receiver' }
  const derived = mapWasmAccountAddresses({ ...raw, bonsai: 'derived-receiver' })
  assert.equal(derived.bonsai, 'derived-receiver')
  assert.equal(derived.shielded, primary.shielded)
  assert.equal(mergeAccountAddresses(stored, primary).bonsai, stored.bonsai)
  assert.equal(mergeAccountAddresses(stored, derived).bonsai, derived.bonsai)
  assert.equal(mergeAccountAddresses(primary, derived).bonsai, derived.bonsai)
  assert.deepEqual(mergeAccountAddresses(primary, primary), primary)
})

test('network hydration and switching preserve distinct transparent child indexes', () => {
  const mainnet = withNetworkAddresses({ addresses: primary, birthdayHeight: 1 }, 'mainnet')
  const testnet = mapWasmAccountAddresses({
    ...raw,
    transparent: 'tmprimary',
    unified: 'utest1initial',
    address_index: 1
  })
  const wallet = {
    accounts: [{ ...mainnet, networkAddresses: { ...mainnet.networkAddresses, testnet } }]
  }
  assert.equal(
    projectWalletNetwork(wallet, 'mainnet').accounts[0].addresses.transparentAddressIndex,
    0
  )
  const switched = projectWalletNetwork(wallet, 'testnet').accounts[0].addresses
  assert.equal(
    getZcashDerivationPaths('testnet', "m/32'/1'/0'", switched, 'tmprimary').transparent,
    "m/44'/1'/0'/0/1"
  )
})

test('display uses the registered device path and never associates another receiver or network', async () => {
  const chains = createAddressGatedChainRegistry(createInitialProductChainRegistry('mainnet'), [
    'chain.zcash'
  ])
  const network = {
    chainId: getZcashChainId('mainnet'),
    accountDerivationPath: "m/32'/133'/8'",
    addresses: [
      {
        value: 'u1initial',
        scheme: 'zcash-shielded-unified',
        privacy: 'shielded',
        preferredForReceive: true
      },
      {
        value: 't1primary',
        scheme: 'zcash-transparent-p2pkh',
        privacy: 'transparent',
        preferredForReceive: false
      }
    ]
  }
  const response = () => ({
    result: {
      generationId: 'storage-v2:generation:derivation',
      mainKeyDomainId: 'wallet:derivation',
      accounts: [
        {
          walletId: 'wallet:derivation',
          walletDisplayName: 'Ledger',
          walletSource: { kind: 'software' },
          accountId: 'account:derivation',
          accountDisplayName: 'Account',
          accountIndex: 3,
          active: true,
          networks: [network]
        }
      ]
    }
  })
  const client = createAccountNetworksClient(async () => response(), chains)
  const account = (await client.getCatalog()).accounts[0]
  assert.equal(account.accountIndex, 3)
  assert.deepEqual(
    getZcashDerivationPaths(
      'mainnet',
      account.networks[0].accountDerivationPath,
      primary,
      't1primary'
    ),
    {
      account: "m/32'/133'/8'",
      transparent: "m/44'/133'/8'/0/0"
    }
  )
  assert.equal(
    getZcashDerivationPaths('mainnet', network.accountDerivationPath, primary, 't1other')
      .transparent,
    null
  )
  for (const path of ["m/32'/1'/8'", "m/32'/133'/2147483648'", "m/32'/133'/08'", 'bogus']) {
    network.accountDerivationPath = path
    await assert.rejects(client.getCatalog(), { code: 'invalid-response' })
  }
})
