import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { HDKey } from '@scure/bip32'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import {
  signNoirIdentityMessage,
  gasStationBindAddressMessage,
  gasStationWithdrawalMessage,
  noirIdentityMessage
} from '../../../src/core/worker/noir-identity-signing.ts'
import {
  gasStationSignerFields,
  resolveGasStationSignerFromSnapshot,
  supportsGasStationSigning
} from '../../../src/background/gas-station-signer-model.ts'
import { AccountTokenClient } from '../../../src/popup/pages/gas-station/api/account-token.ts'

const seed = Uint8Array.from({ length: 64 }, (_, index) => index + 1)

test('Noir identity signer binds fixed message bytes to index zero key', () => {
  const key = HDKey.fromMasterSeed(seed).derive("m/44'/133'/0'/0/0")
  const expected = secp256k1.ProjectivePoint.fromHex(key.publicKey).toHex(false)
  const message = gasStationWithdrawalMessage({
    time: 123,
    idempotency_key: 'uuid',
    chain: 'eth',
    token: 'USDC',
    amount: '10.50',
    recipient: '0x' + 'ab'.repeat(20)
  })
  assert.equal(
    message,
    'withdraw Noir,time:123,key:uuid,chain:eth,token:USDC,amount:10.50,to:0x' + 'ab'.repeat(20)
  )
  const signature = Buffer.from(
    signNoirIdentityMessage(seed, expected, message).signature,
    'base64'
  )
  assert.equal(signature.length, 64)
  assert.equal(secp256k1.Signature.fromCompact(signature).hasHighS(), false)
  assert.equal(
    secp256k1.verify(signature, sha256(new TextEncoder().encode(message)), key.publicKey),
    true
  )
  assert.equal(
    secp256k1.verify(
      signature,
      sha256(new TextEncoder().encode(message.replace('10.50', '10.5'))),
      key.publicKey
    ),
    false
  )
})

test('Noir identity intent restricts signing to fixed protocol messages', () => {
  const time = Date.now()
  assert.equal(noirIdentityMessage({ kind: 'login', time }), `login Noir,time:${time}`)
  const intent = {
    kind: 'withdrawal',
    time,
    idempotency_key: 'test-1',
    chain: 'eth',
    token: 'USDC',
    amount: '10.50',
    recipient: '0x' + 'ab'.repeat(20)
  }
  assert.equal(
    noirIdentityMessage({ kind: 'binding', time, itemsHash: 'ab'.repeat(32) }),
    `bind Noir,time:${time},items:${'ab'.repeat(32)}`
  )
  assert.throws(
    () => noirIdentityMessage({ kind: 'binding', time, itemsHash: 'invalid' }),
    /digest/
  )
  assert.equal(noirIdentityMessage(intent), gasStationWithdrawalMessage(intent))
  assert.throws(() => noirIdentityMessage({ ...intent, amount: '0' }), /withdrawal intent/)
  assert.throws(() => noirIdentityMessage({ ...intent, chain: 'unknown' }), /withdrawal intent/)
  assert.throws(
    () => noirIdentityMessage({ ...intent, recipient: '0x' + 'AB'.repeat(20) }),
    /withdrawal intent/
  )
})

test('Noir ZEC bind-address intent constructs the five-line bind message', () => {
  const time = Date.now()
  const address = '02' + 'ab'.repeat(32)
  const intent = {
    kind: 'bind-address',
    time,
    base: address,
    family: 'zec',
    address
  }
  const message =
    'Noir Gas Station Bind\nVersion: 1\nBase: ' +
    address +
    '\nFamily: zec\nAddress: ' +
    address +
    '\nTime: ' +
    time
  assert.equal(gasStationBindAddressMessage(intent), message)
  assert.equal(noirIdentityMessage(intent), message)
  assert.throws(
    () => noirIdentityMessage({ ...intent, address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F' }),
    /bind-address intent/
  )
  assert.throws(
    () => noirIdentityMessage({ ...intent, address: '02' + 'AB'.repeat(32) }),
    /bind-address intent/
  )
})

test('Noir login proof uses index zero, raw SHA256, compact low-S signature', () => {
  const key = HDKey.fromMasterSeed(seed).derive("m/44'/133'/0'/0/0")
  const expected = secp256k1.ProjectivePoint.fromHex(key.publicKey).toHex(false)
  const time = Date.now()
  const proof = signNoirIdentityMessage(
    seed,
    expected,
    noirIdentityMessage({ kind: 'login', time })
  )
  assert.equal(proof.address, Buffer.from(key.publicKey).toString('hex'))
  const raw = Buffer.from(proof.signature, 'base64')
  assert.equal(raw.length, 64)
  assert.equal(secp256k1.Signature.fromCompact(raw).hasHighS(), false)
  assert.equal(
    secp256k1.verify(
      raw,
      sha256(new TextEncoder().encode(`login Noir,time:${time}`)),
      key.publicKey
    ),
    true
  )
  assert.throws(
    () =>
      signNoirIdentityMessage(
        seed,
        secp256k1
          .getPublicKey(new Uint8Array(32).fill(1), false)
          .reduce((hex, b) => hex + b.toString(16).padStart(2, '0'), ''),
        noirIdentityMessage({ kind: 'login', time })
      ),
    /identity mismatch/
  )
})

const evmAddress = '0x' + 'ab'.repeat(20)
const importedSnapshot = {
  manifest: {},
  keyDomains: [
    {
      id: 'wallet-evm',
      credentialRef: 'cred-evm',
      source: { kind: 'private-key', chainFamily: 'eip155' },
      displayName: 'Imported',
      createdAt: 1
    }
  ],
  accounts: [
    {
      id: 'account-evm',
      keyDomainId: 'wallet-evm',
      accountIndex: 0,
      displayName: 'Imported',
      createdAt: 1
    }
  ],
  chainAccounts: [
    {
      id: 'chain-evm',
      scope: { keyDomainId: 'wallet-evm', accountId: 'account-evm', chainId: 'eip155:1' },
      derivation: { scheme: 'imported', path: 'm' },
      identity: { kind: 'account-identifier', value: evmAddress },
      createdAt: 1
    }
  ],
  addresses: []
}

test('Gas Station signer uses ZEC for mnemonic wallets and EVM for imported eip155 keys', () => {
  assert.equal(supportsGasStationSigning({ kind: 'software' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'eip155' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'solana' }), false)
  assert.deepEqual(
    resolveGasStationSignerFromSnapshot(
      {
        ...importedSnapshot,
        keyDomains: [
          {
            id: 'wallet-mnemonic',
            credentialRef: 'cred-mnemonic',
            source: { kind: 'software' },
            displayName: 'Mnemonic',
            createdAt: 1
          }
        ],
        accounts: [
          {
            id: 'account-mnemonic',
            keyDomainId: 'wallet-mnemonic',
            accountIndex: 0,
            displayName: 'Mnemonic',
            createdAt: 1
          }
        ]
      },
      'wallet-mnemonic',
      'account-mnemonic',
      'mainnet'
    ),
    { kind: 'zec' }
  )
  assert.deepEqual(
    resolveGasStationSignerFromSnapshot(importedSnapshot, 'wallet-evm', 'account-evm', 'mainnet'),
    { kind: 'evm', address: evmAddress, chainId: 'eip155:1', addressIndex: 0 }
  )
  assert.deepEqual(gasStationSignerFields({ family: 'zec', address: 'aa', signature: 'bb' }), {})
  assert.deepEqual(
    gasStationSignerFields({
      family: 'evm',
      address: evmAddress,
      signature: '0x' + 'cd'.repeat(65)
    }),
    { signer_family: 'evm', signer_address: evmAddress }
  )
})

test('Account login accepts EVM personal_sign proofs and keeps ZEC proofs unchanged', async () => {
  const requests = []
  const client = new AccountTokenClient('https://apinoir.refburrow.top', async url => {
    requests.push(String(url))
    return new Response(JSON.stringify({ code: 0, data: 'a'.repeat(64) }), { status: 200 })
  })
  await assert.rejects(
    client.login({
      family: 'evm',
      address: evmAddress,
      time: Date.now(),
      signature: 'not-a-signature'
    }),
    /Invalid account login proof/
  )
  await assert.rejects(
    client.login({
      address: 'not-a-zcash-pubkey',
      time: Date.now(),
      signature: 'A'.repeat(86) + '=='
    }),
    /Invalid account login proof/
  )

  const time = Date.now()
  const token = await client.login({
    family: 'evm',
    address: '0x' + 'AB'.repeat(20),
    time,
    signature: '0x' + 'cd'.repeat(65)
  })
  assert.equal(token, 'a'.repeat(64))
  const loginUrl = new URL(requests[0])
  assert.equal(loginUrl.searchParams.get('family'), 'evm')
  assert.equal(loginUrl.searchParams.get('address'), evmAddress)
  assert.equal(loginUrl.searchParams.get('signature'), '0x' + 'cd'.repeat(65))

  await client.login({
    address: 'ab'.repeat(33),
    time,
    signature: `${'A'.repeat(86)}==`
  })
  const zecUrl = new URL(requests[1])
  assert.equal(zecUrl.searchParams.get('family'), null)
  assert.equal(zecUrl.searchParams.get('address'), 'ab'.repeat(33))
})
