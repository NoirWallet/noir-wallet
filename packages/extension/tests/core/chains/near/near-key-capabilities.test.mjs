import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  nearEd25519MessageBlocked,
  nearMessageKeyFactsFromRecords
} from '../../../../src/core/chains/near/key-capabilities.ts'
import {
  chooseConfidentialOneClickViewer,
  confidentialOneClickViewerError,
  INCOGNITO_VIEWER_UNAUTHORIZED,
  NEAR_ML_DSA_VIEWER_UNAVAILABLE
} from '../../../../src/core/services/rhea-swap/rhea-swap-protocol.ts'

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
    ed25519KeyOnDevice: false,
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
    assert.equal(nearEd25519MessageBlocked(facts({ ed25519KeyOnDevice: true })), true)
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
    const localFacts = nearMessageKeyFactsFromRecords({
      nearAccountId: NAMED,
      records,
      primaryPublicKey: 'ml-dsa-65:key'
    })
    assert.equal(localFacts.ed25519FullAccessOnChain, false)
    assert.equal(localFacts.ed25519KeyOnDevice, true)
    const onChainFacts = nearMessageKeyFactsFromRecords({
      nearAccountId: NAMED,
      records: [{ ...records[0], addedAt: 1 }, records[1]],
      primaryPublicKey: 'ml-dsa-65:key'
    })
    assert.equal(onChainFacts.ed25519KeyOnDevice, true)
    assert.equal(nearEd25519MessageBlocked(onChainFacts), true)
    assert.equal(
      nearMessageKeyFactsFromRecords({
        nearAccountId: NAMED,
        records: [records[1]],
        primaryPublicKey: 'ml-dsa-65:key'
      }).ed25519KeyOnDevice,
      false
    )
  })

  it('moves a blocked named viewer to the public EVM account', () => {
    const named = { chainFamily: 'near', walletAddress: NAMED }
    const choice = {
      blocked: true,
      nearAccountId: NAMED,
      evmViewer: { chainFamily: 'evm', walletAddress: EVM, signingMode: 'public' }
    }
    assert.deepEqual(chooseConfidentialOneClickViewer(named, choice), {
      chainFamily: 'evm',
      walletAddress: EVM,
      signingMode: 'public'
    })
    const privateEvm = {
      ...choice,
      evmViewer: { chainFamily: 'evm', walletAddress: EVM, signingMode: 'private' }
    }
    assert.equal(chooseConfidentialOneClickViewer(named, privateEvm), null)
    assert.equal(confidentialOneClickViewerError(named, privateEvm), NEAR_ML_DSA_VIEWER_UNAVAILABLE)
    const missingEvm = { blocked: true, nearAccountId: NAMED }
    assert.equal(chooseConfidentialOneClickViewer(named, missingEvm), null)
    assert.equal(confidentialOneClickViewerError(named, missingEvm), NEAR_ML_DSA_VIEWER_UNAVAILABLE)
    const implicit = { chainFamily: 'near', walletAddress: IMPLICIT }
    const implicitChoice = {
      blocked: true,
      nearAccountId: IMPLICIT,
      evmViewer: choice.evmViewer
    }
    assert.deepEqual(chooseConfidentialOneClickViewer(implicit, implicitChoice), {
      chainFamily: 'evm',
      walletAddress: EVM,
      signingMode: 'public'
    })
    assert.equal(confidentialOneClickViewerError(implicit, implicitChoice), null)
    assert.equal(
      chooseConfidentialOneClickViewer(implicit, { blocked: true, nearAccountId: IMPLICIT }),
      null
    )
    assert.equal(
      confidentialOneClickViewerError(implicit, { blocked: true, nearAccountId: IMPLICIT }),
      NEAR_ML_DSA_VIEWER_UNAVAILABLE
    )
    const pea = { chainFamily: 'near', walletAddress: PEA }
    const peaChoice = { blocked: true, nearAccountId: NAMED, evmViewer: choice.evmViewer }
    assert.equal(chooseConfidentialOneClickViewer(pea, peaChoice), null)
    assert.equal(confidentialOneClickViewerError(pea, peaChoice), INCOGNITO_VIEWER_UNAUTHORIZED)
    assert.equal(
      chooseConfidentialOneClickViewer(named, { blocked: false, nearAccountId: NAMED }),
      named
    )
  })
})
