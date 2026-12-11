import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { base58 } from '@scure/base'

import { NEAR_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../../../src/core/chains/near/index.ts'
import { sanitizeDiagnosticMessage } from '../../../../src/lib/logger.ts'

const publicKey = `ml-dsa-65:${base58.encode(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(4))}`
const publicKeyHash = 'ml-dsa-65-hash:DqsWVBCyq9kAUSTvPEsPtLSEwaRddtsGoYbdPLdS1guR'
const meteorHash = 'ml-dsa-65-hash:8NtJ5Pmbx86JK8ix2v72ZFB7XqWD6vxauCP5cioPNHkW'

describe('NEAR diagnostic redaction', () => {
  it('redacts a one-character account and a nested subaccount', () => {
    const message = sanitizeDiagnosticMessage(
      'send a.near and a.testnet via team.alice.near plus sub.bob.testnet'
    )
    for (const accountId of [
      'a.near',
      'a.testnet',
      'team.alice.near',
      'sub.bob.testnet',
      'alice.near'
    ]) {
      assert.equal(message.includes(accountId), false)
    }
    assert.match(message, /\[Redacted address\]/)
    assert.match(message, /send \[Redacted address\] and \[Redacted address\]/)
  })

  it('masks ML-DSA public keys and public key hashes', () => {
    const message = sanitizeDiagnosticMessage(
      `key ${publicKey} hash ${publicKeyHash} meteor ${meteorHash}`
    )
    assert.equal(message.includes('ml-dsa-65:'), false)
    assert.equal(message.includes('ml-dsa-65-hash:'), false)
    assert.equal(
      message.includes(publicKey.slice('ml-dsa-65:'.length, 'ml-dsa-65:'.length + 24)),
      false
    )
    assert.equal(message.includes('DqsWVBCyq9kAUSTvPEsPtLSEwaRddtsGoYbdPLdS1guR'), false)
    assert.equal(message.includes('8NtJ5Pmbx86JK8ix2v72ZFB7XqWD6vxauCP5cioPNHkW'), false)
    assert.match(message, /\[Redacted identifier\]/)
  })

  it('still redacts a 64-character implicit account id', () => {
    const implicit = 'ab'.repeat(32)
    const message = sanitizeDiagnosticMessage(`implicit ${implicit}`)
    assert.equal(message.includes(implicit), false)
    assert.match(message, /\[Redacted identifier\]/)
  })
})
