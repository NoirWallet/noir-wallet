import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  ledgerNearPublicKeyParameters,
  supportsLedgerNearDelegateAction
} from '../../../src/lib/ledger/near-model.ts'
import { ledgerNearIncognitoPath } from '../../../src/core/wallet/ledger-derivation-path.ts'
import { buildNearDelegateActionPayload } from '../../../src/infrastructure/keyring/multichain/near-signing-payload.ts'

it('uses the NEAR public-key display flag and five hardened big-endian indexes', () => {
  // Official near-ledger-rs get_public_key_with_display_flag protocol vector.
  const path = "m/44'/397'/0'/0'/1'"
  const confirmed = ledgerNearPublicKeyParameters(path, true)
  const silent = ledgerNearPublicKeyParameters(path, false)
  assert.equal(confirmed.p1, 0)
  assert.equal(silent.p1, 1)
  assert.equal(
    Buffer.from(confirmed.data).toString('hex'),
    '8000002c8000018d800000008000000080000001'
  )
  assert.deepEqual(silent.data, confirmed.data)
  for (const [primary, expected] of [
    [path, '8000002c8000018d800f42408000000080000001'],
    ["m/44'/397'/2'/0'/0'", '8000002c8000018d800f42428000000080000000']
  ]) {
    const preview = ledgerNearPublicKeyParameters(ledgerNearIncognitoPath(primary), true)
    assert.equal(preview.p1, 0)
    assert.equal(Buffer.from(preview.data).toString('hex'), expected)
  }
  assert.throws(() => ledgerNearIncognitoPath("m/44'/397'/1000000'/1'/0'"), /range/)
  assert.throws(() => ledgerNearIncognitoPath("m/44'/397'/0/1'/0'"), /path/)
  assert.equal(
    Buffer.from(ledgerNearPublicKeyParameters("m/44'/397'/0'/0'/2147483647'", false).data).toString(
      'hex'
    ),
    '8000002c8000018d8000000080000000ffffffff'
  )
  assert.throws(
    () => ledgerNearPublicKeyParameters("m/44'/397'/0'/0'/2147483648'", true),
    /canonical/
  )
  assert.throws(() => ledgerNearPublicKeyParameters("m/44'/397'/0'/0'/1", true), /path/)
})

it('requires Ledger NEAR app 2.0.0 for delegate actions and a NEP-366 payload prefix', async () => {
  assert.equal(supportsLedgerNearDelegateAction('2.0.0'), true)
  assert.equal(supportsLedgerNearDelegateAction('2.7.0'), true)
  assert.equal(supportsLedgerNearDelegateAction('1.9.9'), false)
  assert.equal(supportsLedgerNearDelegateAction('2.0.0-rc1'), false)
  assert.equal(supportsLedgerNearDelegateAction('unknown'), false)
  const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
  const address = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
  const built = await buildNearDelegateActionPayload(
    {
      kind: 'near-delegate-action',
      chainId: 'near:mainnet',
      accountIndex: 0,
      delegateAction: {
        chainId: 'near:mainnet',
        accountIndex: 0,
        signerId: address,
        receiverId: 'alice.near',
        nonce: '1',
        maxBlockHeight: '2000',
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    },
    publicKey,
    address
  )
  assert.deepEqual(
    Buffer.from(built.payloadBase64, 'base64').subarray(0, 4),
    Buffer.from([0x6e, 1, 0, 0x40])
  )
})
