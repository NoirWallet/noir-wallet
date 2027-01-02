import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { base58 } from '@scure/base'

import {
  mlDsa65PublicKeyHash,
  parseNearAccessKeyListPublicKey,
  parseNearAnyPublicKey,
  parseNearPublicKey,
  NEAR_ED25519_SIGNATURE_BYTES,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES,
  NEAR_ML_DSA_65_PUBLIC_KEY_HASH_DOMAIN,
  NEAR_ML_DSA_65_SIGNATURE_BYTES
} from '../../../../src/core/chains/near/index.ts'

const HASH_DOMAIN = 'near:ml-dsa-65-pubkey-hash:v1'
const ED25519_KEY = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'
const JIMMYGU2_ACCESS_KEY_HASH = 'ml-dsa-65-hash:DqsWVBCyq9kAUSTvPEsPtLSEwaRddtsGoYbdPLdS1guR'
const METEOR_JIMMYGUJH_ACCESS_KEY_HASH =
  'ml-dsa-65-hash:8NtJ5Pmbx86JK8ix2v72ZFB7XqWD6vxauCP5cioPNHkW'

function mlDsaPublicKey(bytes) {
  return `ml-dsa-65:${base58.encode(bytes)}`
}

function independentHash(bytes) {
  const digest = createHash('sha3-256').update(HASH_DOMAIN).update(bytes).digest()
  return `ml-dsa-65-hash:${base58.encode(digest)}`
}

describe('NEAR public keys', () => {
  it('keeps ed25519 parsing on the existing 32-byte path', () => {
    const parsed = parseNearAnyPublicKey(ED25519_KEY)
    assert.equal(parseNearPublicKey(ED25519_KEY), ED25519_KEY)
    assert.equal(parsed.scheme, 'ed25519')
    assert.equal(parsed.publicKey, ED25519_KEY)
    assert.deepEqual(parsed.bytes, base58.decode(ED25519_KEY.slice('ed25519:'.length)))
    assert.equal('publicKeyHash' in parsed, false)
    assert.equal(NEAR_ED25519_SIGNATURE_BYTES, 64)
  })

  it('rejects an ed25519 payload above the 128-character base58 bound', () => {
    const oversized = `ed25519:${'1'.repeat(129)}`
    assert.throws(() => parseNearPublicKey(oversized), /bounded base58/)
    assert.throws(() => parseNearAnyPublicKey(oversized), /bounded base58/)
  })

  it('parses a 1952-byte ML-DSA-65 key and hashes it with the chain-near domain', () => {
    assert.equal(NEAR_ML_DSA_65_PUBLIC_KEY_HASH_DOMAIN, HASH_DOMAIN)
    assert.equal(NEAR_ML_DSA_65_SIGNATURE_BYTES, 3309)
    const bytes = Uint8Array.from(
      { length: NEAR_ML_DSA_65_PUBLIC_KEY_BYTES },
      (_, index) => index & 0xff
    )
    const filled = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(0xff)
    for (const publicKeyBytes of [bytes, filled]) {
      const text = mlDsaPublicKey(publicKeyBytes)
      const parsed = parseNearAnyPublicKey(text)
      assert.equal(parsed.scheme, 'ml-dsa-65')
      assert.equal(parsed.publicKey, text)
      assert.deepEqual(parsed.bytes, publicKeyBytes)
      assert.equal(parsed.publicKeyHash, independentHash(publicKeyBytes))
      assert.equal(mlDsa65PublicKeyHash(publicKeyBytes), parsed.publicKeyHash)
      assert.equal(parseNearAccessKeyListPublicKey(parsed.publicKeyHash), parsed.publicKeyHash)
    }
  })

  it('does not accept an ML-DSA key, its hash, or a short payload as ed25519', () => {
    const bytes = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(7)
    const text = mlDsaPublicKey(bytes)
    assert.throws(() => parseNearPublicKey(text), /ed25519/)
    assert.throws(() => parseNearAnyPublicKey(JIMMYGU2_ACCESS_KEY_HASH), /ed25519 or ml-dsa-65/)
    assert.throws(
      () => parseNearAnyPublicKey(METEOR_JIMMYGUJH_ACCESS_KEY_HASH),
      /ed25519 or ml-dsa-65/
    )
    assert.throws(() => parseNearAnyPublicKey(`ml-dsa-65:${'1'.repeat(129)}`), /1952/)
    assert.throws(() => mlDsa65PublicKeyHash(bytes.slice(0, 32)), /1952/)
    assert.equal(parseNearAccessKeyListPublicKey(text), text)
    assert.throws(() => parseNearAccessKeyListPublicKey('ml-dsa-65:not-a-key'), /ml-dsa-65/)
  })

  it('parses on-chain ML-DSA hashes and leaves ed25519 list keys unchanged', () => {
    assert.equal(
      parseNearAccessKeyListPublicKey(JIMMYGU2_ACCESS_KEY_HASH),
      JIMMYGU2_ACCESS_KEY_HASH
    )
    assert.equal(
      parseNearAccessKeyListPublicKey(METEOR_JIMMYGUJH_ACCESS_KEY_HASH),
      METEOR_JIMMYGUJH_ACCESS_KEY_HASH
    )
    assert.equal(parseNearAccessKeyListPublicKey(ED25519_KEY), ED25519_KEY)
    const secp256k1Key = `secp256k1:${base58.encode(new Uint8Array(64).fill(4))}`
    assert.equal(parseNearAccessKeyListPublicKey(secp256k1Key), secp256k1Key)
    assert.equal(base58.decode(JIMMYGU2_ACCESS_KEY_HASH.slice('ml-dsa-65-hash:'.length)).length, 32)
    assert.equal(
      base58.decode(METEOR_JIMMYGUJH_ACCESS_KEY_HASH.slice('ml-dsa-65-hash:'.length)).length,
      32
    )
  })
})
