import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  nearEd25519MessageBlocked,
  nearMessageKeyFactsFromRecords
} from '../../../../src/core/chains/near/key-capabilities.ts'
import { chooseConfidentialNearIntentsViewer } from '../../../../src/services/clients/near-intents/private/viewer.ts'

const NAMED = 'alice.near'
const IMPLICIT = 'ab'.repeat(32)
const PEA = 'cd'.repeat(32)
const EVM = `0x${'a'.repeat(40)}`

function facts(overrides = {}) {
  return {
    nearAccountId: NAMED,
    privateKeyScheme: null,
    primaryScheme: 'ml-dsa-65',
    ed25519FullAccessOnChain: false,
    ...overrides
  }
}

describe('NEAR message key gate', () => {
  it('blocks when the effective signing scheme is ML-DSA', () => {
    assert.equal(nearEd25519MessageBlocked(facts()), true)
    assert.equal(
      nearEd25519MessageBlocked(facts({ primaryScheme: null, privateKeyScheme: 'ml-dsa-65' })),
      true
    )
    assert.equal(nearEd25519MessageBlocked(facts({ primaryScheme: 'ed25519' })), false)
    assert.equal(
      nearEd25519MessageBlocked(facts({ primaryScheme: 'ed25519', privateKeyScheme: 'ml-dsa-65' })),
      false
    )
    assert.equal(
      nearEd25519MessageBlocked(facts({ primaryScheme: 'ml-dsa-65', privateKeyScheme: 'ed25519' })),
      true
    )
    assert.equal(nearEd25519MessageBlocked(facts({ ed25519FullAccessOnChain: true })), true)
    assert.equal(nearEd25519MessageBlocked(facts({ nearAccountId: IMPLICIT })), true)
    assert.equal(
      nearEd25519MessageBlocked(
        facts({
          primaryScheme: 'ed25519',
          nearAccountId: IMPLICIT,
          ed25519FullAccessOnChain: true
        })
      ),
      false
    )
    assert.equal(
      nearEd25519MessageBlocked(facts({ primaryScheme: null, privateKeyScheme: null })),
      false
    )
    assert.equal(
      nearEd25519MessageBlocked(facts({ primaryScheme: null, privateKeyScheme: 'ed25519' })),
      false
    )
  })

  it('treats a stored ed25519 key as on chain only after it is confirmed', () => {
    const records = [
      {
        scheme: 'ed25519',
        publicKey: 'ed25519:key',
        walletId: 'wallet',
        accountId: 'account',
        chainId: 'near:mainnet',
        nearAccountId: NAMED,
        signer: { kind: 'account' }
      },
      {
        scheme: 'ml-dsa-65',
        publicKey: 'ml-dsa-65:key',
        publicKeyHash: 'ml-dsa-65-hash:hash',
        walletId: 'wallet',
        accountId: 'account',
        chainId: 'near:mainnet',
        nearAccountId: NAMED,
        signer: { kind: 'account' }
      }
    ]
    assert.equal(
      nearMessageKeyFactsFromRecords({
        nearAccountId: NAMED,
        records,
        primaryPublicKey: 'ml-dsa-65:key'
      }).ed25519FullAccessOnChain,
      false
    )
    assert.equal(
      nearEd25519MessageBlocked(
        nearMessageKeyFactsFromRecords({
          nearAccountId: NAMED,
          records: [{ ...records[0], addedAt: 1 }, records[1]],
          primaryPublicKey: 'ml-dsa-65:key'
        })
      ),
      true
    )
  })

  it('moves a blocked named viewer to the public EVM account', () => {
    const named = { chainFamily: 'near', walletAddress: NAMED }
    const choice = {
      blocked: true,
      nearAccountId: NAMED,
      evmViewer: { chainFamily: 'evm', walletAddress: EVM, signingMode: 'public' }
    }
    assert.deepEqual(chooseConfidentialNearIntentsViewer(named, choice), {
      chainFamily: 'evm',
      walletAddress: EVM,
      signingMode: 'public'
    })
    assert.equal(
      chooseConfidentialNearIntentsViewer(named, {
        ...choice,
        evmViewer: { chainFamily: 'evm', walletAddress: EVM, signingMode: 'private' }
      }),
      null
    )
    assert.equal(
      chooseConfidentialNearIntentsViewer(named, { blocked: true, nearAccountId: NAMED }),
      null
    )
    assert.equal(
      chooseConfidentialNearIntentsViewer(
        { chainFamily: 'near', walletAddress: IMPLICIT },
        { blocked: true, nearAccountId: IMPLICIT, evmViewer: choice.evmViewer }
      ),
      null
    )
    assert.equal(
      chooseConfidentialNearIntentsViewer(
        { chainFamily: 'near', walletAddress: PEA },
        { blocked: true, nearAccountId: NAMED, evmViewer: choice.evmViewer }
      ),
      null
    )
    assert.equal(
      chooseConfidentialNearIntentsViewer(named, { blocked: false, nearAccountId: NAMED }),
      named
    )
  })
})
