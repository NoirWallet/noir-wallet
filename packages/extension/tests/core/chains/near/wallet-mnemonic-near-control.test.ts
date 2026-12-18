import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/keys/public-key.ts'
import { walletMnemonicHasNearFullAccess } from '../../../../src/core/chains/near/wallet-mnemonic-near-control.ts'

const ED25519 = `ed25519:${base58.encode(new Uint8Array(32).fill(7))}`
const OTHER_ED25519 = `ed25519:${base58.encode(new Uint8Array(32).fill(8))}`
const ML_DSA_BYTES = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9)
const ML_DSA_KEY = `ml-dsa-65:${base58.encode(ML_DSA_BYTES)}`
const ML_DSA_HASH = mlDsa65PublicKeyHash(ML_DSA_BYTES)

describe('wallet mnemonic NEAR control', () => {
  it('returns true when the ed25519 key is FullAccess', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess({ wordCount: 12, ed25519PublicKey: ED25519 }, [
        { publicKey: ED25519, permission: 'full-access' }
      ]),
      true
    )
  })

  it('returns false when that key has only function-call permission', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess({ wordCount: 12, ed25519PublicKey: ED25519 }, [
        { publicKey: ED25519, permission: 'function-call' }
      ]),
      false
    )
  })

  it('returns true when a 24-word ML-DSA key is FullAccess in hash form', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess(
        { wordCount: 24, ed25519PublicKey: ED25519, mlDsaPublicKey: ML_DSA_KEY },
        [{ publicKey: ML_DSA_HASH, permission: 'full-access' }]
      ),
      true
    )
  })

  it('returns false when both expected keys are absent', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess(
        { wordCount: 24, ed25519PublicKey: ED25519, mlDsaPublicKey: ML_DSA_KEY },
        [{ publicKey: OTHER_ED25519, permission: 'full-access' }]
      ),
      false
    )
  })

  it('returns false for a 12-word phrase when its ed25519 key is absent', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess({ wordCount: 12, ed25519PublicKey: ED25519 }, [
        { publicKey: ML_DSA_HASH, permission: 'full-access' }
      ]),
      false
    )
  })

  it('returns false for an empty chain list', () => {
    assert.equal(
      walletMnemonicHasNearFullAccess(
        { wordCount: 24, ed25519PublicKey: ED25519, mlDsaPublicKey: ML_DSA_KEY },
        []
      ),
      false
    )
  })
})
