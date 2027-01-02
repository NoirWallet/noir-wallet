import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { HDKey } from '@scure/bip32'
import { base58 } from '@scure/base'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import {
  signNoirIdentityMessage,
  gasStationGasRequestMessage,
  gasStationBindAddressMessage,
  gasStationMergeMessage,
  gasStationWithdrawalMessage,
  noirIdentityMessage
} from '../../../src/core/worker/noir-identity-signing.ts'
import {
  gasStationSignerFields,
  resolveGasStationPrimaryAccountFromSnapshot,
  resolveGasStationSignerFromSnapshot,
  gasStationNearWalletKeys,
  selectGasStationNearSigner
} from '../../../src/core/gas-station/signer-selection.ts'
import { supportsGasStationSigning } from '../../../src/core/gas-station/signing.ts'
import { resolveGasStationPrimaryAccountFromCatalog } from '../../../src/core/gas-station/primary-account.ts'
import { AccountTokenClient } from '../../../src/services/gas-station/api/account-token.ts'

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
  const assetIntent = {
    kind: 'withdrawal',
    time,
    idempotency_key: 'test-asset',
    chain: 'bsc',
    token: 'DAI',
    asset_id: 'nep141:bsc-dai.omft.near',
    amount: '10.50',
    recipient: '0x' + 'ab'.repeat(20)
  }
  assert.equal(
    noirIdentityMessage(assetIntent),
    'withdraw Noir,time:' +
      time +
      ',key:test-asset,chain:bsc,token:DAI,asset:nep141:bsc-dai.omft.near,amount:10.50,to:0x' +
      'ab'.repeat(20)
  )
  assert.equal(noirIdentityMessage(assetIntent), gasStationWithdrawalMessage(assetIntent))
  assert.throws(
    () => noirIdentityMessage({ ...assetIntent, chain: 'btc', recipient: 'bc1qxy' }),
    /withdrawal intent/
  )
  const gasIntent = {
    kind: 'gas',
    time,
    idempotency_key: 'test-1',
    chain: 'eth',
    amount: '1000000000000000',
    recipient: '0x' + 'ab'.repeat(20)
  }
  assert.equal(
    noirIdentityMessage(gasIntent),
    'gas Noir,time:' +
      time +
      ',key:test-1,chain:eth,amount:1000000000000000,to:0x' +
      'ab'.repeat(20)
  )
  assert.equal(noirIdentityMessage(gasIntent), gasStationGasRequestMessage(gasIntent))
  assert.throws(() => noirIdentityMessage({ ...gasIntent, amount: '0' }), /gas intent/)
  assert.throws(() => noirIdentityMessage({ ...gasIntent, amount: '1.0' }), /gas intent/)
  assert.throws(
    () => noirIdentityMessage({ ...gasIntent, recipient: '0x' + 'AB'.repeat(20) }),
    /gas intent/
  )
})

test('Noir merge intent sorts source wallets and lowercases stored addresses', () => {
  const time = Date.now()
  const intent = {
    kind: 'merge',
    time,
    idempotency_key: 'merge-1',
    from: [
      { family: 'evm', address: '0x' + 'CD'.repeat(20) },
      { family: 'near', address: 'Alice.Near' }
    ],
    to: { family: 'zec', address: '02' + 'AB'.repeat(32) }
  }
  const message =
    'merge Noir,time:' +
    time +
    ',key:merge-1,from:evm:0x' +
    'cd'.repeat(20) +
    ';near:alice.near,to:zec:02' +
    'ab'.repeat(32)
  assert.equal(gasStationMergeMessage(intent), message)
  assert.equal(noirIdentityMessage(intent), message)
  assert.throws(
    () =>
      noirIdentityMessage({
        ...intent,
        from: [{ family: 'evm', address: '0x' + 'cd'.repeat(20) }],
        to: { family: 'evm', address: '0x' + 'CD'.repeat(20) }
      }),
    /merge intent/
  )
  assert.throws(() => noirIdentityMessage({ ...intent, from: [] }), /merge intent/)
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

test('Gas Station identity resolves the first signing wallet index zero account', () => {
  const snapshot = {
    ...importedSnapshot,
    manifest: { mainKeyDomainId: 'wallet-evm' },
    accounts: [
      { ...importedSnapshot.accounts[0], accountIndex: 1 },
      { ...importedSnapshot.accounts[0], id: 'primary', accountIndex: 0 }
    ],
    chainAccounts: [
      {
        ...importedSnapshot.chainAccounts[0],
        scope: { ...importedSnapshot.chainAccounts[0].scope, accountId: 'primary' }
      }
    ]
  }
  assert.deepEqual(resolveGasStationPrimaryAccountFromSnapshot(snapshot, 'mainnet'), {
    keyDomainId: 'wallet-evm',
    accountId: 'primary'
  })
  assert.throws(
    () =>
      resolveGasStationPrimaryAccountFromSnapshot(
        {
          ...snapshot,
          accounts: [{ ...importedSnapshot.accounts[0], accountIndex: 1 }]
        },
        'mainnet'
      ),
    /primary account unavailable/
  )
})

test('Gas Station identity skips wallets that cannot sign and falls back by creation order', () => {
  const snapshot = {
    manifest: { mainKeyDomainId: 'wallet-btc' },
    keyDomains: [
      {
        id: 'wallet-btc',
        credentialRef: 'cred-btc',
        source: { kind: 'private-key', chainFamily: 'bip122' },
        displayName: 'Imported Bitcoin',
        createdAt: 1
      },
      {
        id: 'wallet-hardware',
        credentialRef: 'cred-hardware',
        source: {
          kind: 'hardware',
          vendor: 'ledger',
          firmwareProfile: 'ledger-live',
          capabilities: ['near']
        },
        displayName: 'Hardware',
        createdAt: 2
      },
      {
        id: 'wallet-sol',
        credentialRef: 'cred-sol',
        source: { kind: 'private-key', chainFamily: 'solana' },
        displayName: 'Imported Solana',
        createdAt: 3
      },
      {
        id: 'wallet-evm',
        credentialRef: 'cred-evm',
        source: { kind: 'private-key', chainFamily: 'eip155' },
        displayName: 'Imported',
        createdAt: 4
      }
    ],
    accounts: [
      {
        id: 'account-btc',
        keyDomainId: 'wallet-btc',
        accountIndex: 0,
        displayName: 'Imported Bitcoin',
        createdAt: 1
      },
      {
        id: 'account-hardware',
        keyDomainId: 'wallet-hardware',
        accountIndex: 0,
        displayName: 'Hardware',
        createdAt: 2
      },
      {
        id: 'account-sol',
        keyDomainId: 'wallet-sol',
        accountIndex: 0,
        displayName: 'Imported Solana',
        createdAt: 3
      },
      {
        id: 'account-evm',
        keyDomainId: 'wallet-evm',
        accountIndex: 0,
        displayName: 'Imported',
        createdAt: 4
      }
    ],
    chainAccounts: [
      {
        id: 'chain-sol',
        scope: {
          keyDomainId: 'wallet-sol',
          accountId: 'account-sol',
          chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
        },
        derivation: { scheme: 'imported', path: 'm' },
        identity: {
          kind: 'account-identifier',
          value: '11111111111111111111111111111111'
        },
        createdAt: 2
      },
      {
        id: 'chain-evm',
        scope: { keyDomainId: 'wallet-evm', accountId: 'account-evm', chainId: 'eip155:1' },
        derivation: { scheme: 'imported', path: 'm' },
        identity: { kind: 'account-identifier', value: evmAddress },
        createdAt: 3
      }
    ],
    addresses: []
  }
  assert.deepEqual(resolveGasStationPrimaryAccountFromSnapshot(snapshot, 'mainnet'), {
    keyDomainId: 'wallet-sol',
    accountId: 'account-sol'
  })
  assert.deepEqual(
    resolveGasStationPrimaryAccountFromCatalog({
      accounts: [
        {
          walletId: 'wallet-btc',
          accountId: 'account-btc',
          accountIndex: 0,
          walletCreatedAt: 1,
          walletSource: { kind: 'private-key', chainFamily: 'bip122' },
          networks: [
            { chainId: 'bip122:000000000019d6689c085ae165831e93', addresses: [{ value: 'bc1q' }] }
          ]
        },
        {
          walletId: 'wallet-hardware',
          accountId: 'account-hardware',
          accountIndex: 0,
          walletCreatedAt: 2,
          walletSource: { kind: 'hardware' },
          networks: []
        },
        {
          walletId: 'wallet-sol',
          accountId: 'account-sol',
          accountIndex: 0,
          walletCreatedAt: 3,
          walletSource: { kind: 'private-key', chainFamily: 'solana' },
          networks: [
            {
              chain: { family: 'solana' },
              addresses: [{ value: '11111111111111111111111111111111' }]
            }
          ]
        },
        {
          walletId: 'wallet-evm',
          accountId: 'account-evm',
          accountIndex: 0,
          walletCreatedAt: 4,
          walletSource: { kind: 'private-key', chainFamily: 'eip155' },
          networks: [{ chainId: 'eip155:1', addresses: [{ value: evmAddress }] }]
        }
      ]
    }),
    { walletId: 'wallet-sol', accountId: 'account-sol' }
  )
  assert.throws(
    () =>
      resolveGasStationPrimaryAccountFromSnapshot(
        {
          ...snapshot,
          keyDomains: snapshot.keyDomains.slice(0, 2),
          accounts: snapshot.accounts.slice(0, 2),
          chainAccounts: []
        },
        'mainnet'
      ),
    /primary account unavailable/
  )
  assert.equal(
    resolveGasStationPrimaryAccountFromCatalog({
      accounts: [
        {
          walletId: 'wallet-btc',
          accountId: 'account-btc',
          accountIndex: 0,
          walletCreatedAt: 1,
          walletSource: { kind: 'private-key', chainFamily: 'bip122' },
          networks: []
        },
        {
          walletId: 'wallet-hardware',
          accountId: 'account-hardware',
          accountIndex: 0,
          walletCreatedAt: 2,
          walletSource: { kind: 'hardware' },
          networks: []
        }
      ]
    }),
    null
  )
})

test('Gas Station signer uses ZEC for mnemonic wallets and EVM for imported eip155 keys', () => {
  assert.equal(supportsGasStationSigning({ kind: 'software' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'eip155' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'near' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'solana' }), true)
  assert.equal(supportsGasStationSigning({ kind: 'private-key', chainFamily: 'bip122' }), false)
  assert.equal(
    supportsGasStationSigning({
      kind: 'hardware',
      vendor: 'ledger',
      firmwareProfile: 'ledger-live',
      capabilities: ['near']
    }),
    false
  )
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
  assert.deepEqual(
    resolveGasStationSignerFromSnapshot(
      {
        ...importedSnapshot,
        keyDomains: [
          {
            id: 'wallet-near',
            credentialRef: 'cred-near',
            source: { kind: 'private-key', chainFamily: 'near' },
            displayName: 'Imported NEAR',
            createdAt: 1
          }
        ],
        accounts: [
          {
            id: 'account-near',
            keyDomainId: 'wallet-near',
            accountIndex: 0,
            displayName: 'Imported NEAR',
            createdAt: 1
          }
        ],
        chainAccounts: [
          {
            id: 'chain-near',
            scope: {
              keyDomainId: 'wallet-near',
              accountId: 'account-near',
              chainId: 'near:mainnet'
            },
            derivation: { scheme: 'imported', path: 'm' },
            identity: { kind: 'account-identifier', value: 'Alice.near' },
            createdAt: 1
          }
        ]
      },
      'wallet-near',
      'account-near',
      'mainnet'
    ),
    { kind: 'near', address: 'alice.near', chainId: 'near:mainnet', accountIndex: 0 }
  )
  assert.deepEqual(
    resolveGasStationSignerFromSnapshot(
      {
        ...importedSnapshot,
        keyDomains: [
          {
            id: 'wallet-sol',
            credentialRef: 'cred-sol',
            source: { kind: 'private-key', chainFamily: 'solana' },
            displayName: 'Imported Solana',
            createdAt: 1
          }
        ],
        accounts: [
          {
            id: 'account-sol',
            keyDomainId: 'wallet-sol',
            accountIndex: 0,
            displayName: 'Imported Solana',
            createdAt: 1
          }
        ],
        chainAccounts: [
          {
            id: 'chain-sol',
            scope: {
              keyDomainId: 'wallet-sol',
              accountId: 'account-sol',
              chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
            },
            derivation: { scheme: 'imported', path: 'm' },
            identity: {
              kind: 'account-identifier',
              value: '11111111111111111111111111111111'
            },
            createdAt: 1
          }
        ]
      },
      'wallet-sol',
      'account-sol',
      'mainnet'
    ),
    {
      kind: 'solana',
      address: '11111111111111111111111111111111',
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      accountIndex: 0
    }
  )
  assert.throws(
    () =>
      resolveGasStationSignerFromSnapshot(
        {
          ...importedSnapshot,
          keyDomains: [
            {
              id: 'wallet-btc',
              credentialRef: 'cred-btc',
              source: { kind: 'private-key', chainFamily: 'bip122' },
              displayName: 'Imported Bitcoin',
              createdAt: 1
            }
          ]
        },
        'wallet-btc',
        'account-evm',
        'mainnet'
      ),
    /signing account unavailable/
  )
  assert.deepEqual(gasStationSignerFields({ family: 'zec', address: 'aa', signature: 'bb' }), {
    signer_family: 'zec',
    signer_address: 'aa'
  })
  const ed25519Key = 'ed25519:4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw'
  const otherEd25519Key = 'ed25519:cHYzEHRtLxFpNa3npxwGUVRtyKRbCpA2Lz9YoKrUPGb'
  const mlDsaKey = `ml-dsa-65:${'1'.repeat(43)}`
  const walletKeys = gasStationNearWalletKeys({
    records: [
      {
        scheme: 'ml-dsa-65',
        publicKey: mlDsaKey,
        signer: { kind: 'wallet-seed', accountIndex: 0 }
      },
      {
        scheme: 'ed25519',
        publicKey: ed25519Key,
        signer: { kind: 'account' }
      },
      {
        scheme: 'ed25519',
        publicKey: otherEd25519Key,
        signer: { kind: 'attached-key', attachmentId: 'attached-1', origin: 'imported' }
      }
    ]
  })
  assert.equal(walletKeys.length, 3)
  assert.deepEqual(
    selectGasStationNearSigner({
      chainKeys: [
        { publicKey: 'secp256k1:' + '1'.repeat(86), permission: 'full-access' },
        { publicKey: mlDsaKey, permission: 'full-access' },
        { publicKey: ed25519Key, permission: 'function-call' },
        { publicKey: otherEd25519Key, permission: 'full-access' }
      ],
      walletKeys,
      primaryPublicKey: mlDsaKey
    }),
    {
      scheme: 'ml-dsa-65',
      publicKey: mlDsaKey,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    }
  )
  assert.deepEqual(
    selectGasStationNearSigner({
      chainKeys: [
        { publicKey: ed25519Key, permission: 'function-call' },
        { publicKey: otherEd25519Key, permission: 'full-access' }
      ],
      walletKeys
    }),
    {
      scheme: 'ed25519',
      publicKey: otherEd25519Key,
      signer: { kind: 'attached-key', attachmentId: 'attached-1', origin: 'imported' }
    }
  )
  assert.throws(
    () =>
      selectGasStationNearSigner({
        chainKeys: [{ publicKey: ed25519Key, permission: 'function-call' }],
        walletKeys
      }),
    /FullAccess key/
  )
  assert.deepEqual(
    gasStationSignerFields({
      family: 'near',
      address: 'alice.near',
      signature: `${'A'.repeat(86)}==`,
      public_key: 'ed25519:4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
      nonce: `${'A'.repeat(43)}=`
    }),
    {
      signer_family: 'near',
      signer_address: 'alice.near',
      public_key: 'ed25519:4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
      nonce: `${'A'.repeat(43)}=`
    }
  )
  assert.deepEqual(
    gasStationSignerFields({
      family: 'evm',
      address: evmAddress,
      signature: '0x' + 'cd'.repeat(65)
    }),
    { signer_family: 'evm', signer_address: evmAddress }
  )
  assert.deepEqual(
    gasStationSignerFields({
      family: 'solana',
      address: '11111111111111111111111111111111',
      signature: '1'.repeat(64)
    }),
    {
      signer_family: 'solana',
      signer_address: '11111111111111111111111111111111'
    }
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

test('Account login accepts NEAR NEP-413 proofs and rejects missing public key or nonce', async () => {
  const requests = []
  const client = new AccountTokenClient('https://apinoir.refburrow.top', async url => {
    requests.push(String(url))
    return new Response(JSON.stringify({ code: 0, data: 'a'.repeat(64) }), { status: 200 })
  })
  const proof = {
    family: 'near',
    address: 'alice.near',
    time: Date.now(),
    signature: `${'A'.repeat(86)}==`,
    public_key: 'ed25519:4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw',
    nonce: `${'A'.repeat(43)}=`
  }
  await assert.rejects(
    client.login({ ...proof, public_key: undefined }),
    /Invalid account login proof/
  )
  await assert.rejects(client.login({ ...proof, nonce: undefined }), /Invalid account login proof/)
  await assert.rejects(
    client.login({ ...proof, public_key: `ml-dsa-65:${'1'.repeat(43)}` }),
    /Invalid account login proof/
  )
  const token = await client.login(proof)
  assert.equal(token, 'a'.repeat(64))
  const loginUrl = new URL(requests[0])
  assert.equal(loginUrl.searchParams.get('family'), 'near')
  assert.equal(loginUrl.searchParams.get('address'), 'alice.near')
  assert.equal(loginUrl.searchParams.get('public_key'), proof.public_key)
  assert.equal(loginUrl.searchParams.get('nonce'), proof.nonce)

  const mlDsaProof = {
    ...proof,
    public_key: `ml-dsa-65:${base58.encode(new Uint8Array(1952).fill(7))}`,
    signature: Buffer.alloc(3309, 11).toString('base64')
  }
  await client.login(mlDsaProof)
  const mlDsaUrl = new URL(requests[1])
  assert.equal(mlDsaUrl.searchParams.get('public_key'), mlDsaProof.public_key)
  assert.equal(mlDsaUrl.searchParams.get('signature'), mlDsaProof.signature)
})

test('Account login accepts Solana ed25519 proofs and keeps the base58 address', async () => {
  const requests = []
  const client = new AccountTokenClient('https://apinoir.refburrow.top', async url => {
    requests.push(String(url))
    return new Response(JSON.stringify({ code: 0, data: 'a'.repeat(64) }), { status: 200 })
  })
  const address = '11111111111111111111111111111111'
  await assert.rejects(
    client.login({
      family: 'solana',
      address,
      time: Date.now(),
      signature: 'not-a-signature'
    }),
    /Invalid account login proof/
  )
  const token = await client.login({
    family: 'solana',
    address,
    time: Date.now(),
    signature: '1'.repeat(64)
  })
  assert.equal(token, 'a'.repeat(64))
  const loginUrl = new URL(requests[0])
  assert.equal(loginUrl.searchParams.get('family'), 'solana')
  assert.equal(loginUrl.searchParams.get('address'), address)
  assert.equal(loginUrl.searchParams.get('signature'), '1'.repeat(64))
})
