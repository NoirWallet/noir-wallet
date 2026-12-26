import { retainLedgerConfidentialPrincipal } from '../../../src/core/keyring/domain/hardware-credential.ts'
import assert from 'node:assert/strict'
import { testDevice } from '../hardware/test-device.mjs'
import { describe, it } from 'node:test'

import {
  resolveConfidentialIdentity,
  resolveShieldLoginKind
} from '../../../src/core/accounts/confidential-identity.ts'

function identity(walletSource, accountIndex = 0) {
  return resolveConfidentialIdentity({ walletSource, accountIndex }).kind
}

describe('Confidential identity dispatch', () => {
  it('prefers an EVM software key, then a NEAR software key, then a NEAR Ledger account', () => {
    assert.equal(identity({ kind: 'software' }), 'evm')
    assert.equal(identity({ kind: 'software', mnemonicWordCount: 24 }, 3), 'evm')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'eip155' }, 0), 'evm')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'eip155' }, 4), 'evm')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'near' }, 0), 'near')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'near', accountIndex: 4 }, 0), 'near')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'near' }, 1), 'unavailable')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'bip122' }, 0), 'unavailable')
    assert.equal(identity({ kind: 'private-key', chainFamily: 'solana' }, 0), 'unavailable')
    assert.equal(
      identity({
        kind: 'hardware',
        vendor: 'ledger',
        firmwareProfile: 'multi-app',
        capabilities: ['evm', 'near']
      }),
      'near'
    )
    assert.equal(
      identity(
        {
          kind: 'hardware',
          hardware: { vendor: 'ledger', capabilities: ['near'] }
        },
        2
      ),
      'near'
    )
    assert.equal(
      identity({
        kind: 'hardware',
        vendor: 'ledger',
        firmwareProfile: 'zcash',
        capabilities: ['zcash']
      }),
      'unavailable'
    )
    assert.equal(
      identity({
        kind: 'hardware',
        vendor: 'keystone',
        firmwareProfile: 'multi-coin',
        capabilities: ['near']
      }),
      'unavailable'
    )
    assert.equal(identity({ kind: 'hardware' }), 'unavailable')
    assert.equal(resolveConfidentialIdentity(null).kind, 'unavailable')
    assert.equal(resolveConfidentialIdentity(undefined).kind, 'unavailable')
  })

  it('keeps EVM-only hardware on the EVM Shield account and NEAR Ledger on the NEAR account', () => {
    const login = (walletSource, accountIndex = 0) =>
      resolveShieldLoginKind({ walletSource, accountIndex })
    assert.equal(login({ kind: 'software' }), 'evm')
    assert.equal(login({ kind: 'private-key', chainFamily: 'eip155' }, 4), 'evm')
    assert.equal(login({ kind: 'private-key', chainFamily: 'near' }, 0), 'near')
    assert.equal(login({ kind: 'private-key', chainFamily: 'near' }, 1), 'unavailable')
    assert.equal(
      login({
        kind: 'hardware',
        vendor: 'ledger',
        firmwareProfile: 'multi-app',
        capabilities: ['evm', 'near']
      }),
      'near'
    )
    assert.equal(
      login({
        kind: 'hardware',
        vendor: 'ledger',
        firmwareProfile: 'multi-app',
        capabilities: ['evm']
      }),
      'evm'
    )
    assert.equal(
      login({
        kind: 'hardware',
        vendor: 'keystone',
        firmwareProfile: 'multi-coin',
        capabilities: ['evm']
      }),
      'evm'
    )
    assert.equal(
      login({
        kind: 'hardware',
        vendor: 'keystone',
        firmwareProfile: 'multi-coin',
        capabilities: ['near']
      }),
      'unavailable'
    )
    assert.equal(
      login({
        kind: 'hardware',
        hardware: { vendor: 'keystone', capabilities: ['evm'] }
      }),
      'evm'
    )
    assert.equal(resolveShieldLoginKind(null), 'unavailable')
  })

  it('keeps an authenticated hardware principal ahead of appended network capabilities', () => {
    for (const principal of ['near', 'evm']) {
      const account = { kind: 'hardware', ...testDevice, confidentialPrincipal: principal }
      assert.equal(identity(account), principal)
      assert.equal(
        identity({ kind: 'hardware', hardware: testDevice, confidentialPrincipal: principal }),
        principal
      )
    }
    const frozenEvm = {
      kind: 'hardware',
      vendor: 'ledger',
      firmwareProfile: 'multi-app',
      capabilities: ['evm', 'near'],
      confidentialPrincipal: 'evm'
    }
    const frozenNear = { ...frozenEvm, confidentialPrincipal: 'near' }
    const wrappedEvm = {
      kind: 'hardware',
      hardware: { vendor: 'ledger', capabilities: ['evm', 'near'] },
      confidentialPrincipal: 'evm'
    }
    assert.equal(identity(frozenEvm), 'evm')
    assert.equal(resolveShieldLoginKind({ walletSource: frozenEvm, accountIndex: 0 }), 'evm')
    assert.equal(identity(frozenNear), 'near')
    assert.equal(resolveShieldLoginKind({ walletSource: frozenNear, accountIndex: 0 }), 'near')
    assert.equal(identity(wrappedEvm), 'evm')
    assert.equal(resolveShieldLoginKind({ walletSource: wrappedEvm, accountIndex: 0 }), 'evm')
    assert.equal(identity({ kind: 'hardware', confidentialPrincipal: 'evm' }), 'evm')
    assert.equal(identity({ kind: 'hardware', confidentialPrincipal: 'near' }), 'near')
    const keystone = {
      kind: 'hardware',
      vendor: 'keystone',
      firmwareProfile: 'multi-coin',
      capabilities: ['evm'],
      confidentialPrincipal: 'near'
    }
    assert.equal(identity(keystone), 'unavailable')
    assert.equal(resolveShieldLoginKind({ walletSource: keystone, accountIndex: 0 }), 'evm')
  })

  it('retains a Ledger Confidential principal across create and append', () => {
    assert.equal(retainLedgerConfidentialPrincipal(null, null, ['evm', 'near']), 'evm')
    assert.equal(retainLedgerConfidentialPrincipal(null, null, ['near']), 'near')
    assert.equal(retainLedgerConfidentialPrincipal(null, null, ['evm']), 'evm')
    assert.equal(retainLedgerConfidentialPrincipal(null, null, ['solana']), null)
    assert.equal(retainLedgerConfidentialPrincipal('evm', ['evm'], ['evm', 'near']), 'evm')
    assert.equal(retainLedgerConfidentialPrincipal('near', ['near'], ['evm', 'near']), 'near')
    assert.equal(retainLedgerConfidentialPrincipal(null, ['evm'], ['evm', 'near']), 'evm')
    assert.equal(retainLedgerConfidentialPrincipal(null, ['near'], ['evm', 'near']), 'near')
    assert.equal(retainLedgerConfidentialPrincipal(null, ['zcash'], ['evm', 'near']), 'evm')
    assert.equal(retainLedgerConfidentialPrincipal(null, ['solana'], ['solana', 'near']), 'near')
  })

  it('keeps an ML-DSA-only NEAR principal from starting Shield login', () => {
    const blocked = {
      nearAccountId: 'alice.near',
      privateKeyScheme: 'ml-dsa-65',
      primaryScheme: 'ml-dsa-65',
      ed25519FullAccessOnChain: false,
      ed25519KeyOnDevice: false
    }
    const nearKey = { kind: 'private-key', chainFamily: 'near' }
    const ledger = {
      kind: 'hardware',
      vendor: 'ledger',
      firmwareProfile: 'multi-app',
      capabilities: ['near']
    }
    assert.equal(
      resolveShieldLoginKind({ walletSource: nearKey, accountIndex: 0 }, blocked),
      'near-key-unsupported'
    )
    assert.equal(
      resolveShieldLoginKind({ walletSource: ledger, accountIndex: 0 }, blocked),
      'near-key-unsupported'
    )
    assert.equal(
      resolveShieldLoginKind({ walletSource: { kind: 'software' }, accountIndex: 0 }, blocked),
      'evm'
    )
    assert.equal(
      resolveShieldLoginKind(
        { walletSource: nearKey, accountIndex: 0 },
        { ...blocked, ed25519FullAccessOnChain: true }
      ),
      'near-key-unsupported'
    )
    assert.equal(
      resolveShieldLoginKind(
        { walletSource: nearKey, accountIndex: 0 },
        { ...blocked, nearAccountId: 'ab'.repeat(32) }
      ),
      'near-key-unsupported'
    )
    assert.equal(
      resolveShieldLoginKind(
        { walletSource: nearKey, accountIndex: 0 },
        { ...blocked, primaryScheme: 'ed25519', privateKeyScheme: 'ed25519' }
      ),
      'near'
    )
  })
})
