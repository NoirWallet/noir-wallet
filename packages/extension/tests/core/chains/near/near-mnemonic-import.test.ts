import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { describe, it } from 'node:test'
import ts from 'typescript'

import type { SoftwareWalletPreviewDependencies } from '../../../../src/background/software-wallet-provisioning.ts'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearPublicKey
} from '../../../../src/core/chains/near/identifiers.ts'
import {
  NEAR_IDENTITY_PIN_STORAGE_KEY,
  createNearIdentityPin,
  createNearIdentityPinStore
} from '../../../../src/background/near/near-identity-pin.ts'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  nearMnemonicCreatePath,
  planNearMnemonicCreate
} from '../../../../src/core/chains/near/mnemonic-create.ts'
import {
  applyNearMnemonicImportPlan,
  nearImportContinueIntent,
  nearMnemonicImportOpensAccountPage,
  nearImportDirectIntent,
  nearImportDisplayedAddress,
  nearImportInitialAccountKind,
  nearImportNeedsAccountChoice,
  nearImportPreviewCandidate,
  parseNearImportAccountPage,
  parseNearYoctoBalance,
  planNearImportAccountCommit,
  planNearMnemonicImport,
  resolveNearMnemonicImportChoice,
  shouldSyncImportedSoftwareWallet,
  type NearMnemonicImportInput,
  type NearMnemonicImportSavedKey
} from '../../../../src/core/chains/near/mnemonic-import.ts'

const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = nearImplicitAccountIdFromPublicKey(PUBLIC_KEY)
const ML_DSA_KEY = 'ml-dsa-65:test'
const PHRASE_12 = `${'abandon '.repeat(11)}about`

const base: NearMnemonicImportInput = {
  source: 'mnemonic',
  mode: 'import',
  network: 'mainnet',
  nearSelected: true,
  wordCount: 24,
  duplicate: false,
  accountIndex: 0,
  choice: { kind: 'discovered', accountId: 'alice.near', mlDsaFullAccess: true }
}

describe('NEAR mnemonic import', () => {
  it('keeps one discovered account, shows the implicit address when none exist, and leaves several blank', () => {
    assert.equal(
      nearImportDisplayedAddress({ candidates: [], implicitAddress: IMPLICIT }),
      IMPLICIT
    )
    assert.equal(
      nearImportDisplayedAddress({
        candidates: [{ accountId: 'alice.near' }],
        implicitAddress: IMPLICIT
      }),
      'alice.near'
    )
    assert.equal(
      nearImportDisplayedAddress({
        candidates: [{ accountId: 'alice.near' }, { accountId: 'bob.near' }],
        implicitAddress: IMPLICIT
      }),
      null
    )
    assert.equal(nearImportNeedsAccountChoice({ nearSelected: true, candidateCount: 0 }), true)
    assert.equal(nearImportNeedsAccountChoice({ nearSelected: true, candidateCount: 1 }), true)
    assert.equal(nearImportNeedsAccountChoice({ nearSelected: true, candidateCount: 2 }), true)
    assert.equal(nearImportNeedsAccountChoice({ nearSelected: false, candidateCount: 2 }), false)
    assert.equal(nearImportInitialAccountKind(0), 'implicit')
    assert.equal(nearImportInitialAccountKind(1), 'named')
    assert.equal(nearImportInitialAccountKind(2), 'named')
    const implicit = nearImportDirectIntent([])
    assert.deepEqual(implicit, { type: 'implicit' })
    assert.deepEqual(
      resolveNearMnemonicImportChoice({ nearSelected: true, kind: 'named', intent: implicit }),
      { kind: 'implicit', mlDsaFullAccess: false }
    )
    assert.deepEqual(
      resolveNearMnemonicImportChoice({ nearSelected: true, kind: 'named', intent: null }),
      { kind: 'skip' }
    )
    assert.deepEqual(
      resolveNearMnemonicImportChoice({
        nearSelected: false,
        kind: 'named',
        intent: { type: 'implicit' }
      }),
      { kind: 'skip' }
    )
    assert.deepEqual(
      resolveNearMnemonicImportChoice({
        nearSelected: true,
        kind: 'implicit',
        intent: { type: 'discovered', accountId: 'alice.near', mlDsaFullAccess: false }
      }),
      { kind: 'implicit', mlDsaFullAccess: false }
    )
    const discovered = nearImportDirectIntent([{ accountId: 'alice.near', mlDsaFullAccess: true }])
    assert.deepEqual(discovered, {
      type: 'discovered',
      accountId: 'alice.near',
      mlDsaFullAccess: true
    })
    assert.equal(
      nearImportDirectIntent([
        { accountId: 'alice.near', mlDsaFullAccess: true },
        { accountId: 'bob.near', mlDsaFullAccess: false }
      ]),
      null
    )
  })

  it('skips discovery, key setup, and the network sync for a duplicate import', async () => {
    assert.equal(shouldSyncImportedSoftwareWallet(true), false)
    const outcome = await run({ ...base, duplicate: true })
    assert.equal(outcome.plan.route, 'congratulations')
    assert.deepEqual(outcome.derives, [])
    assert.deepEqual(outcome.saves, [])
    assert.deepEqual(outcome.primaries, [])
    assert.deepEqual(outcome.pins, [])
    assert.equal(outcome.starts, 0)
    assert.equal(outcome.memory.size, 0)
    const created = planNearMnemonicCreate({
      source: 'mnemonic',
      mode: 'import',
      network: 'mainnet',
      nearSelected: true,
      kind: 'named',
      wordCount: 24,
      duplicate: false,
      accountIndex: 0
    })
    assert.deepEqual(created.keys, [])
    assert.equal(created.startImplicit, false)
  })

  it('uses ML-DSA as primary when the selected 24-word account has a Full Access ML-DSA key and pins that account', async () => {
    const outcome = await run(base)
    assert.equal(outcome.routeName, 'congratulations')
    assert.deepEqual(outcome.derives, ['ed25519', 'ml-dsa-65'])
    assert.equal(outcome.saves[0]?.scheme, 'ed25519')
    assert.equal(outcome.saves[0]?.nearAccountId, IMPLICIT)
    assert.equal('addedAt' in (outcome.saves[0] ?? {}), false)
    assert.deepEqual(outcome.saves[0]?.signer, { kind: 'account' })
    assert.equal(outcome.saves[1]?.scheme, 'ml-dsa-65')
    assert.equal(outcome.saves[1]?.nearAccountId, 'alice.near')
    assert.equal(outcome.saves[1]?.addedAt, 1_700_000_000_000)
    assert.equal(outcome.saves[1]?.publicKeyHash, 'hash')
    assert.deepEqual(outcome.saves[1]?.signer, { kind: 'wallet-seed', accountIndex: 0 })
    assert.deepEqual(outcome.primaries, [{ scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY }])
    assert.deepEqual(outcome.pins, [{ address: 'alice.near', implicitAddress: IMPLICIT }])
    assert.equal(outcome.starts, 0)
    const catalog = outcome.memory.get(NEAR_IDENTITY_PIN_STORAGE_KEY) as {
      version: number
      pins: Array<{
        network: string
        address: string
        implicitAddress: string
        accountIds: string[]
        pinned: boolean
      }>
    }
    assert.equal(outcome.memory.size, 1)
    assert.equal(catalog.version, 1)
    assert.equal(catalog.pins.length, 1)
    assert.equal(catalog.pins[0]?.network, 'mainnet')
    assert.equal(catalog.pins[0]?.address, 'alice.near')
    assert.equal(catalog.pins[0]?.implicitAddress, IMPLICIT)
    assert.deepEqual(catalog.pins[0]?.accountIds, ['alice.near', IMPLICIT])
    assert.equal(catalog.pins[0]?.pinned, true)
    assert.equal('kind' in (catalog.pins[0] ?? {}), false)
  })

  it('keeps a 24-word account on ed25519 when the ML-DSA key is not Full Access', async () => {
    const outcome = await run({
      ...base,
      choice: { kind: 'discovered', accountId: 'alice.near', mlDsaFullAccess: false }
    })
    assert.deepEqual(
      outcome.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.equal(outcome.saves[0]?.nearAccountId, 'alice.near')
    assert.equal(outcome.saves[0]?.addedAt, 1_700_000_000_000)
    assert.deepEqual(outcome.primaries, [{ scheme: 'ed25519', publicKey: PUBLIC_KEY }])
    assert.deepEqual(outcome.pins, [{ address: 'alice.near', implicitAddress: IMPLICIT }])
    assert.equal(outcome.starts, 0)
  })

  it('does not write an ML-DSA record for a 12-word import', async () => {
    const outcome = await run({
      ...base,
      wordCount: 12,
      choice: { kind: 'discovered', accountId: 'alice.near', mlDsaFullAccess: true }
    })
    assert.deepEqual(outcome.derives, ['ed25519'])
    assert.deepEqual(
      outcome.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.deepEqual(outcome.primaries, [{ scheme: 'ed25519', publicKey: PUBLIC_KEY }])
  })

  it('saves an empty mainnet list before opening the named-account page', async () => {
    const named = await run({ ...base, choice: { kind: 'create-named' } })
    assert.equal(named.plan.route, 'near-named-account')
    assert.equal(nearMnemonicCreatePath(named.plan.route), NEAR_NAMED_ACCOUNT_PATH)
    assert.equal(named.routeName, 'named')
    assert.deepEqual(
      named.saves.map(record => record.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.equal(named.saves[0]?.nearAccountId, IMPLICIT)
    assert.equal(named.saves[1]?.nearAccountId, IMPLICIT)
    assert.equal('addedAt' in (named.saves[0] ?? {}), false)
    assert.equal('addedAt' in (named.saves[1] ?? {}), false)
    assert.deepEqual(named.primaries, [{ scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY }])
    assert.deepEqual(named.pins, [])
    assert.equal(named.starts, 0)

    const short = await run({ ...base, wordCount: 12, choice: { kind: 'create-named' } })
    assert.equal(nearMnemonicCreatePath(short.plan.route), NEAR_NAMED_ACCOUNT_PATH)
    assert.deepEqual(
      short.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.equal(short.saves[0]?.nearAccountId, IMPLICIT)
    assert.equal('addedAt' in (short.saves[0] ?? {}), false)
    assert.deepEqual(short.primaries, [{ scheme: 'ed25519', publicKey: PUBLIC_KEY }])
    assert.equal(short.starts, 0)
  })

  it('stores a pending import like a named account on both networks and leaves the choice until later', async () => {
    assert.deepEqual(
      resolveNearMnemonicImportChoice({
        nearSelected: true,
        kind: 'named',
        intent: { type: 'pending' }
      }),
      { kind: 'pending' }
    )
    assert.deepEqual(
      resolveNearMnemonicImportChoice({
        nearSelected: false,
        kind: 'named',
        intent: { type: 'pending' }
      }),
      { kind: 'skip' }
    )
    assert.deepEqual(parseNearImportAccountPage({ wordCount: 24 }), { wordCount: 24 })
    assert.deepEqual(parseNearImportAccountPage({ wordCount: 12 }), { wordCount: 12 })
    assert.equal(parseNearImportAccountPage({ wordCount: 18 }), null)
    assert.equal(parseNearImportAccountPage({ wordCount: 24, extra: true }), null)
    assert.equal(parseNearImportAccountPage(null), null)
    assert.deepEqual(
      nearImportContinueIntent({
        network: 'testnet',
        namedCandidateCount: 0,
        mlDsaFullAccess: true
      }),
      { type: 'implicit', mlDsaFullAccess: true }
    )
    assert.deepEqual(
      nearImportContinueIntent({
        network: 'mainnet',
        namedCandidateCount: 0,
        mlDsaFullAccess: false
      }),
      { type: 'pending' }
    )
    assert.deepEqual(
      nearImportContinueIntent({
        network: 'testnet',
        namedCandidateCount: 2,
        mlDsaFullAccess: false
      }),
      { type: 'pending' }
    )

    const pending = await run({ ...base, choice: { kind: 'pending' } })
    assert.equal(pending.plan.route, 'near-named-account')
    assert.deepEqual(
      pending.saves.map(record => record.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.equal(pending.saves[0]?.nearAccountId, IMPLICIT)
    assert.equal('addedAt' in (pending.saves[0] ?? {}), false)
    assert.deepEqual(pending.pins, [])
    assert.equal(pending.starts, 0)

    const short = await run({ ...base, wordCount: 12, choice: { kind: 'pending' } })
    assert.deepEqual(
      short.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.equal(short.starts, 0)

    const testnet = await run({ ...base, network: 'testnet', choice: { kind: 'pending' } })
    assert.equal(testnet.plan.route, 'near-named-account')
    assert.deepEqual(
      testnet.saves.map(record => record.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.deepEqual(testnet.pins, [])
    assert.equal(testnet.starts, 0)

    const created = planNearMnemonicCreate({
      source: 'mnemonic',
      mode: 'create',
      network: 'mainnet',
      nearSelected: true,
      kind: 'named',
      wordCount: 24,
      duplicate: false,
      accountIndex: 0
    })
    assert.equal(created.route, 'near-named-account')
    assert.deepEqual(
      created.keys.map(key => key.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.equal(created.pinImplicit, false)
    assert.equal(created.startImplicit, false)
  })

  it('rewrites a chosen existing account without starting implicit creation', () => {
    const implicit = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'implicit', mlDsaFullAccess: true }
    })
    assert.equal(implicit.startImplicit, false)
    assert.equal(implicit.pin, 'implicit')
    assert.equal(implicit.primary, 'ml-dsa-65')
    assert.deepEqual(
      implicit.keys.map(key => key.scheme),
      ['ed25519', 'ml-dsa-65']
    )

    const freshImplicit = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'implicit', mlDsaFullAccess: false }
    })
    assert.equal(freshImplicit.startImplicit, false)
    assert.deepEqual(
      freshImplicit.keys.map(key => key.scheme),
      ['ed25519']
    )

    const named = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'named', accountId: 'alice.near', mlDsaFullAccess: false }
    })
    assert.equal(named.startImplicit, false)
    assert.equal(named.pin, 'selected')
    assert.deepEqual(
      named.keys.map(key => key.scheme),
      ['ed25519']
    )

    const namedMlDsa = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'named', accountId: 'alice.near', mlDsaFullAccess: true }
    })
    assert.deepEqual(
      namedMlDsa.keys.map(key => key.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.equal(namedMlDsa.primary, 'ml-dsa-65')

    const testnet = planNearImportAccountCommit({
      network: 'testnet',
      wordCount: 12,
      selection: { type: 'named', accountId: 'alice.testnet', mlDsaFullAccess: false }
    })
    assert.equal(testnet.pin, null)
    assert.equal(testnet.startImplicit, false)

    const implicitHex = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'named', accountId: IMPLICIT, mlDsaFullAccess: true }
    })
    assert.deepEqual(implicitHex.keys, [])
    assert.equal(implicitHex.pin, null)

    const removedKey = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 24,
      selection: { type: 'implicit', mlDsaFullAccess: true },
      implicitAccount: { exists: true, ed25519FullAccess: false }
    })
    assert.equal(removedKey.pin, null)
    assert.equal(removedKey.primary, null)
    assert.deepEqual(removedKey.keys, [])

    const liveKey = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 12,
      selection: { type: 'implicit', mlDsaFullAccess: false },
      implicitAccount: { exists: true, ed25519FullAccess: true }
    })
    assert.equal(liveKey.pin, 'implicit')
    assert.equal(liveKey.primary, 'ed25519')

    const missingAccount = planNearImportAccountCommit({
      network: 'mainnet',
      wordCount: 12,
      selection: { type: 'implicit', mlDsaFullAccess: false },
      implicitAccount: { exists: false, ed25519FullAccess: false }
    })
    assert.equal(missingAccount.pin, 'implicit')
    assert.equal(missingAccount.primary, 'ed25519')
  })

  it('opens the account page only when NEAR is selected and the import is still pending', () => {
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: true,
        intent: { type: 'pending' }
      }),
      true
    )
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: false,
        intent: { type: 'pending' }
      }),
      false
    )
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: true,
        intent: { type: 'implicit', mlDsaFullAccess: false }
      }),
      false
    )
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: true,
        intent: null
      }),
      false
    )
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: true,
        intent: { type: 'create-named' }
      }),
      false
    )
    assert.equal(
      nearMnemonicImportOpensAccountPage({
        nearSelected: true,
        intent: { type: 'discovered', accountId: 'alice.near', mlDsaFullAccess: true }
      }),
      false
    )
  })

  it('starts implicit creation once after a mainnet implicit save and does not wait for it', async () => {
    const outcome = await run({ ...base, choice: { kind: 'implicit' } })
    assert.equal(outcome.routeName, 'congratulations')
    assert.deepEqual(
      outcome.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.equal(outcome.saves[0]?.nearAccountId, IMPLICIT)
    assert.deepEqual(outcome.pins, [{ address: IMPLICIT, implicitAddress: IMPLICIT }])
    assert.equal(outcome.starts, 1)
    assert.equal(outcome.startedBeforeReturn, true)
  })

  it('writes the index 0 wallet-seed ML-DSA key when a 24-word implicit account already has it', async () => {
    const outcome = await run({
      ...base,
      choice: { kind: 'implicit', mlDsaFullAccess: true }
    })
    assert.deepEqual(outcome.derives, ['ed25519', 'ml-dsa-65'])
    assert.equal(outcome.saves[1]?.scheme, 'ml-dsa-65')
    assert.equal(outcome.saves[1]?.nearAccountId, IMPLICIT)
    assert.equal(outcome.saves[1]?.addedAt, 1_700_000_000_000)
    assert.deepEqual(outcome.saves[1]?.signer, { kind: 'wallet-seed', accountIndex: 0 })
    assert.deepEqual(outcome.primaries, [{ scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY }])

    const twelve = await run({
      ...base,
      wordCount: 12,
      choice: { kind: 'implicit', mlDsaFullAccess: true }
    })
    assert.deepEqual(
      twelve.saves.map(record => record.scheme),
      ['ed25519']
    )
  })

  it('does not start implicit creation for testnet, a private key, Ledger, or a later account', async () => {
    const cases: readonly NearMnemonicImportInput[] = [
      { ...base, network: 'testnet', choice: { kind: 'implicit' } },
      { ...base, source: 'private-key', choice: { kind: 'implicit' } },
      { ...base, source: 'ledger', choice: { kind: 'implicit' } },
      { ...base, accountIndex: 1, choice: { kind: 'implicit' } },
      { ...base, mode: 'create', choice: { kind: 'implicit' } },
      { ...base, duplicate: true, choice: { kind: 'implicit' } },
      { ...base, network: 'testnet', choice: { kind: 'create-named' } }
    ]
    for (const input of cases) {
      const outcome = await run(input)
      assert.equal(outcome.starts, 0)
      assert.deepEqual(outcome.pins, [])
      if (
        input.network === 'testnet' &&
        input.choice.kind === 'implicit' &&
        input.accountIndex === 0
      ) {
        assert.deepEqual(
          outcome.saves.map(record => record.scheme),
          ['ed25519']
        )
      } else {
        assert.deepEqual(outcome.saves, [])
      }
    }
  })

  it('returns discovered accounts from the address preview without calling FastNEAR or the account API', async () => {
    const runtime = globalThis as { __ENABLED_CHAIN_FEATURE_FLAGS__?: unknown }
    const { previewSoftwareWalletAddresses } = loadPreviewModule()
    const flags = runtime.__ENABLED_CHAIN_FEATURE_FLAGS__
    runtime.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
    try {
      let discoverCalls = 0
      let deriveCalls = 0
      const duplicate = await previewSoftwareWalletAddresses(
        { mnemonic: PHRASE_12, selectedNetworkFamilies: ['near'] },
        {
          matchExistingMnemonic: async () => ({ walletId: 'wallet-1' }),
          deriveNearPreviewKeys: () => {
            deriveCalls += 1
            return Promise.reject(new Error('derive'))
          },
          discoverNearAccountCandidates: () => {
            discoverCalls += 1
            return Promise.reject(new Error('discover'))
          },
          fetchImpl: () => {
            throw new Error('fetch')
          }
        }
      )
      assert.deepEqual(duplicate, { status: 'duplicate', walletId: 'wallet-1' })
      assert.equal(discoverCalls, 0)
      assert.equal(deriveCalls, 0)

      const phrase24 = generateMnemonic(wordlist, 256)
      const seen: string[][] = []
      const ready = await previewSoftwareWalletAddresses(
        { mnemonic: phrase24, selectedNetworkFamilies: ['near'] },
        previewDependencies(seen, phrase24)
      )
      assert.equal(ready.status, 'ready')
      if (ready.status !== 'ready') return
      const near = ready.addresses.find(row => row.family === 'near')
      assert.equal(near?.address, IMPLICIT)
      assert.equal(near?.nearCandidates?.length, 1)
      assert.equal(near?.nearCandidates?.[0]?.accountId, 'alice.near')
      assert.equal(
        near?.nearCandidates?.some(candidate => candidate.accountId === IMPLICIT),
        false
      )
      assert.equal(near?.nearImplicitBalanceYocto, '149980000000000000000000')
      assert.equal(near?.nearCandidates?.[0]?.mlDsaFullAccess, true)
      assert.equal(near?.nearImplicitMlDsaFullAccess, true)
      assert.equal('publicKey' in (near ?? {}), false)
      assert.equal(seen.length, 1)
      assert.equal(seen[0]?.includes(PUBLIC_KEY), true)
      assert.equal(
        seen[0]?.some(key => key.startsWith('ml-dsa-65:')),
        true
      )

      seen.length = 0
      const short = await previewSoftwareWalletAddresses(
        { mnemonic: PHRASE_12, selectedNetworkFamilies: ['near'] },
        previewDependencies(seen, PHRASE_12)
      )
      assert.equal(short.status, 'ready')
      if (short.status !== 'ready') return
      const shortNear = short.addresses.find(row => row.family === 'near')
      assert.equal(shortNear?.nearCandidates?.[0]?.mlDsaFullAccess, false)
      assert.equal(shortNear?.nearImplicitMlDsaFullAccess, false)
      assert.deepEqual(seen[0], [PUBLIC_KEY])
    } finally {
      if (flags === undefined) delete runtime.__ENABLED_CHAIN_FEATURE_FLAGS__
      else runtime.__ENABLED_CHAIN_FEATURE_FLAGS__ = flags
    }
  })

  it('records a missing implicit account as zero and a failed read as null', async () => {
    const runtime = globalThis as { __ENABLED_CHAIN_FEATURE_FLAGS__?: unknown }
    const { previewSoftwareWalletAddresses } = loadPreviewModule()
    const flags = runtime.__ENABLED_CHAIN_FEATURE_FLAGS__
    runtime.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
    try {
      const missing = await previewSoftwareWalletAddresses(
        { mnemonic: PHRASE_12, selectedNetworkFamilies: ['near'] },
        previewDependencies([], PHRASE_12, 'missing')
      )
      assert.equal(missing.status, 'ready')
      if (missing.status !== 'ready') return
      const missingNear = missing.addresses.find(row => row.family === 'near')
      assert.equal(missingNear?.nearCandidates?.[0]?.accountId, 'alice.near')
      assert.equal(missingNear?.nearImplicitBalanceYocto, '0')

      const failed = await previewSoftwareWalletAddresses(
        { mnemonic: PHRASE_12, selectedNetworkFamilies: ['near'] },
        previewDependencies([], PHRASE_12, 'failed')
      )
      assert.equal(failed.status, 'ready')
      if (failed.status !== 'ready') return
      const failedNear = failed.addresses.find(row => row.family === 'near')
      assert.equal(failedNear?.nearCandidates?.[0]?.accountId, 'alice.near')
      assert.equal(failedNear?.nearImplicitBalanceYocto, null)
    } finally {
      if (flags === undefined) delete runtime.__ENABLED_CHAIN_FEATURE_FLAGS__
      else runtime.__ENABLED_CHAIN_FEATURE_FLAGS__ = flags
    }
  })

  it('sends a ready preview as an address list and a duplicate as the duplicate record', () => {
    const { softwareWalletAddressPreviewMessage } = loadPreviewModule()
    const addresses = [{ family: 'near', chainId: 'near:mainnet', address: IMPLICIT }]
    assert.deepEqual(softwareWalletAddressPreviewMessage({ status: 'ready', addresses }), addresses)
    assert.deepEqual(
      softwareWalletAddressPreviewMessage({ status: 'duplicate', walletId: 'wallet-1' }),
      {
        status: 'duplicate',
        walletId: 'wallet-1'
      }
    )
  })
})

function previewDependencies(
  seen: string[][],
  mnemonic: string,
  implicitAccount: 'balance' | 'missing' | 'failed' = 'balance'
): SoftwareWalletPreviewDependencies {
  const wordCount = mnemonic.split(' ').length
  return {
    matchExistingMnemonic: async () => null,
    deriveNearPreviewKeys: async () => ({
      ed25519PublicKey: PUBLIC_KEY,
      mlDsaPublicKey: 'ml-dsa-65:preview'
    }),
    discoverNearAccountCandidates: async input => {
      seen.push([...input.publicKeys])
      for (const publicKey of input.publicKeys) {
        await input.rpc.getAccessKey('alice.near', publicKey)
      }
      return {
        candidates: [
          {
            accountId: 'alice.near',
            kind: 'named' as const,
            balanceYocto: '1',
            keySchemes: ['ed25519' as const],
            fullAccess: true,
            alreadyImported: false
          },
          {
            accountId: IMPLICIT,
            kind: 'implicit' as const,
            balanceYocto: '0',
            keySchemes: ['ed25519' as const],
            fullAccess: true,
            alreadyImported: false
          }
        ],
        truncated: false
      }
    },
    rpc: {
      async getAccount(accountId: string) {
        if (implicitAccount === 'failed') throw new Error('implicit balance failed')
        if (implicitAccount === 'missing' || accountId !== IMPLICIT) return null
        return {
          accountId,
          amountRaw: '149980000000000000000000',
          lockedRaw: '0',
          storageUsage: 246,
          codeHash: 'hash',
          blockHash: 'hash',
          blockHeight: 1
        }
      },
      async getAccessKey(accountId: string, publicKey: string) {
        return {
          accountId,
          publicKey,
          nonce: '0',
          permission:
            wordCount === 24 && publicKey.startsWith('ml-dsa-65:')
              ? { kind: 'full-access' as const }
              : {
                  kind: 'function-call' as const,
                  allowanceRaw: null,
                  receiverId: 'example.near',
                  methodNames: []
                },
          blockHash: 'hash',
          blockHeight: 1
        }
      }
    },
    fetchImpl: () => {
      throw new Error('fetch')
    }
  }
}

async function run(input: NearMnemonicImportInput) {
  const derives: string[] = []
  const saves: NearMnemonicImportSavedKey[] = []
  const primaries: Array<{ scheme: string; publicKey: string }> = []
  const pins: Array<{ address: string; implicitAddress: string }> = []
  const memory = new Map<string, unknown>()
  const pinStore = createNearIdentityPinStore(
    {
      async get(key) {
        return memory.has(key) ? memory.get(key) : undefined
      },
      async set(key, value) {
        memory.set(key, value)
      }
    },
    operation => operation()
  )
  let startedBeforeReturn = false
  let starts = 0
  let release = () => {}
  const pending = new Promise<void>(resolve => {
    release = resolve
  })
  const plan = planNearMnemonicImport(input)
  const selected = input.choice.kind === 'discovered' ? input.choice.accountId : null
  let routeName: Awaited<ReturnType<typeof applyNearMnemonicImportPlan>>
  try {
    routeName = await Promise.race([
      applyNearMnemonicImportPlan(
        plan,
        {
          async derive(scheme) {
            derives.push(scheme)
            if (scheme === 'ed25519') {
              return { publicKey: PUBLIC_KEY, implicitAddress: IMPLICIT }
            }
            return { publicKey: ML_DSA_KEY, publicKeyHash: 'hash', implicitAddress: '' }
          },
          async save(record) {
            saves.push(record)
          },
          async setPrimary(scheme, publicKey) {
            primaries.push({ scheme, publicKey })
          },
          async pin(address, implicitAddress) {
            pins.push({ address, implicitAddress })
            await pinStore.write(
              createNearIdentityPin({
                walletId: 'wallet-1',
                accountId: 'account-1',
                address,
                implicitAddress
              })
            )
          },
          startImplicit() {
            starts += 1
            startedBeforeReturn = true
            return pending
          },
          now: () => 1_700_000_000_000
        },
        selected
      ),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('implicit creation was awaited')), 50)
      })
    ])
  } finally {
    release()
  }
  const started = starts
  await pending
  return {
    plan,
    routeName,
    derives,
    saves,
    primaries,
    pins,
    starts: started,
    startedBeforeReturn,
    memory
  }
}

function loadPreviewModule(): {
  softwareWalletAddressPreviewMessage: (
    result:
      | { readonly status: 'duplicate'; readonly walletId: string }
      | { readonly status: 'ready'; readonly addresses: readonly { readonly family: string }[] }
  ) =>
    | readonly { readonly family: string }[]
    | { readonly status: 'duplicate'; readonly walletId: string }
  previewSoftwareWalletAddresses: (
    input: {
      readonly mnemonic: string
      readonly selectedNetworkFamilies: readonly ('near' | 'zcash')[]
    },
    dependencies?: SoftwareWalletPreviewDependencies
  ) => Promise<
    | { readonly status: 'duplicate'; readonly walletId: string }
    | {
        readonly status: 'ready'
        readonly addresses: readonly {
          readonly family: string
          readonly address: string
          readonly nearCandidates?: readonly {
            readonly accountId: string
            readonly mlDsaFullAccess: boolean
          }[]
          readonly nearImplicitBalanceYocto?: string | null
          readonly nearImplicitMlDsaFullAccess?: boolean
        }[]
      }
  >
} {
  const source = ts.transpileModule(
    readFileSync(
      new URL('../../../../src/background/software-wallet-provisioning.ts', import.meta.url),
      'utf8'
    ),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText
  const dependencies: Record<string, Record<string, unknown>> = {
    '@scure/bip39': { validateMnemonic: () => true },
    '@scure/bip39/wordlists/english': { wordlist: [] },
    '@/core/wallet/account-network-selection': {
      parseSelectedNetworkFamilies(value: unknown) {
        if (!Array.isArray(value) || value.length === 0) throw new Error('Invalid networks')
        return value
      }
    },
    '@/core/chains/feature-runtime-policy': {
      isNewWalletFamilyEnabled(family: string, flags: readonly string[]) {
        return flags.includes(family === 'near' ? 'chain.near' : `chain.${family}`)
      }
    },
    '@/lib/runtime-network': { DEFAULT_NETWORK: 'mainnet' },
    '@/config/networks': {
      getNearNetworkConfig: () => ({ chainId: 'near:mainnet', rpcUrl: 'https://rpc.test' })
    },
    '@/core/chains/near': { nearImplicitAccountIdFromPublicKey, parseNearPublicKey },
    '@/core/chains/near/mnemonic-import': {
      nearImportPreviewCandidate,
      parseNearYoctoBalance,
      shouldSyncImportedSoftwareWallet,
      takeNearMnemonicImportChoice: async () => null
    }
  }
  const module: { exports: Record<string, unknown> } = { exports: {} }
  const evaluate = new Function(
    '__ENABLED_CHAIN_FEATURE_FLAGS__',
    'require',
    'module',
    'exports',
    source
  ) as (
    flags: undefined,
    require: (specifier: string) => unknown,
    module: { exports: Record<string, unknown> },
    exports: Record<string, unknown>
  ) => void
  evaluate(undefined, specifier => dependencies[specifier] ?? {}, module, module.exports)
  return module.exports as ReturnType<typeof loadPreviewModule>
}
