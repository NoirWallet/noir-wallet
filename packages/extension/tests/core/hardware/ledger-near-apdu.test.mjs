import assert from 'node:assert/strict'
import { it } from 'node:test'
import { ledgerNearPublicKeyParameters } from '../../../src/lib/ledger/near-model.ts'
import { ledgerNearIncognitoPath } from '../../../src/core/wallet/ledger-derivation-path.ts'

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
