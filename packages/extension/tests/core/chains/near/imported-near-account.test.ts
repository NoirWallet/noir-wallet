import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  NEAR_IDENTITY_PIN_STORAGE_KEY,
  createNearIdentityPin,
  createNearIdentityPinStore
} from '../../../../src/background/chains/near/near-identity-pin.ts'
import {
  implicitAddressHeldByNearEd25519PrivateKey,
  indexImportedNearAccounts,
  listedNearAccountForWallet,
  nearAccountIdOwnedByWallet,
  preferredImportedNearAccount
} from '../../../../src/core/chains/near/imported-near-account.ts'

const IMPLICIT = 'e'.repeat(64)
const OTHER_IMPLICIT = 'a'.repeat(64)
const NAMED = 'jimmygu.near'
const WALLET = 'wallet:mnemonic:1'
const ACCOUNT = 'account-1'
const DOMAIN = 'wallet:private-key:1'
const CHAIN_ACCOUNT = 'chain-account-1'

function memoryStore() {
  const memory = new Map<string, unknown>()
  return {
    memory,
    store: createNearIdentityPinStore(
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
  }
}

describe('imported NEAR accounts', () => {
  it('treats only the selected named account as imported', () => {
    const index = indexImportedNearAccounts({
      liveAccounts: [{ walletId: WALLET, accountId: ACCOUNT, nearIdentity: IMPLICIT }],
      pins: [{ walletId: WALLET, accountId: ACCOUNT, address: NAMED }]
    })
    assert.deepEqual(index.orphanPins, [])
    assert.equal(index.owners.get(NAMED)?.walletId, WALLET)
    assert.equal(index.owners.get(NAMED)?.accountId, ACCOUNT)
    assert.equal(index.owners.has(IMPLICIT), false)
  })

  it('uses the chain identity when the wallet has no pin', () => {
    const index = indexImportedNearAccounts({
      liveAccounts: [{ walletId: WALLET, accountId: ACCOUNT, nearIdentity: IMPLICIT }],
      pins: []
    })
    assert.equal(index.owners.get(IMPLICIT)?.accountId, ACCOUNT)
    assert.equal(index.owners.has(NAMED), false)
  })

  it('ignores a pin whose wallet is gone', () => {
    const index = indexImportedNearAccounts({
      liveAccounts: [],
      pins: [{ walletId: WALLET, accountId: ACCOUNT, address: NAMED }]
    })
    assert.equal(index.owners.size, 0)
    assert.deepEqual(index.orphanPins, [{ walletId: WALLET, accountId: ACCOUNT }])
  })

  it('keeps the wallet being configured out of the imported set', () => {
    const index = indexImportedNearAccounts({
      liveAccounts: [{ walletId: WALLET, accountId: ACCOUNT, nearIdentity: NAMED }],
      pins: [{ walletId: WALLET, accountId: ACCOUNT, address: NAMED }],
      exclude: { walletId: WALLET, accountId: ACCOUNT }
    })
    assert.equal(index.owners.size, 0)
    assert.deepEqual(index.orphanPins, [])
  })

  it('prefers an already imported named account over its implicit account', () => {
    const owners = indexImportedNearAccounts({
      liveAccounts: [
        { walletId: 'wallet:named', accountId: 'named-account', nearIdentity: NAMED },
        { walletId: 'wallet:implicit', accountId: 'implicit-account', nearIdentity: IMPLICIT }
      ],
      pins: []
    }).owners
    assert.deepEqual(
      preferredImportedNearAccount({
        namedAccountIds: [NAMED],
        implicitAddress: IMPLICIT,
        owners
      }),
      { walletId: 'wallet:named', accountId: 'named-account' }
    )
  })

  it('names the listed account that belongs to the matching wallet', () => {
    const other = 'other.near'
    const owners = indexImportedNearAccounts({
      liveAccounts: [
        { walletId: WALLET, accountId: ACCOUNT, nearIdentity: NAMED },
        { walletId: 'wallet:other', accountId: 'other-account', nearIdentity: other }
      ],
      pins: []
    }).owners
    assert.equal(
      listedNearAccountForWallet({
        walletId: WALLET,
        namedAccountIds: [other, NAMED],
        boundImplicitAccountIds: [],
        implicitAddress: IMPLICIT,
        owners
      }),
      NAMED
    )
    assert.equal(
      listedNearAccountForWallet({
        walletId: 'wallet:missing',
        namedAccountIds: [NAMED],
        boundImplicitAccountIds: [],
        implicitAddress: IMPLICIT,
        owners
      }),
      null
    )
  })

  it('uses the named account a wallet already imported', () => {
    const owners = indexImportedNearAccounts({
      liveAccounts: [
        { walletId: WALLET, accountId: ACCOUNT, nearIdentity: IMPLICIT },
        { walletId: WALLET, accountId: 'named-account', nearIdentity: NAMED }
      ],
      pins: [{ walletId: WALLET, accountId: 'named-account', address: NAMED }]
    }).owners
    assert.equal(nearAccountIdOwnedByWallet(owners, WALLET), NAMED)
  })

  it('uses the implicit account when that is the only imported NEAR account', () => {
    const owners = indexImportedNearAccounts({
      liveAccounts: [{ walletId: WALLET, accountId: ACCOUNT, nearIdentity: IMPLICIT }],
      pins: []
    }).owners
    assert.equal(nearAccountIdOwnedByWallet(owners, WALLET), IMPLICIT)
  })

  it('returns nothing when the wallet has no imported NEAR account', () => {
    const owners = indexImportedNearAccounts({
      liveAccounts: [{ walletId: 'wallet:other', accountId: 'other-account', nearIdentity: NAMED }],
      pins: []
    }).owners
    assert.equal(nearAccountIdOwnedByWallet(owners, WALLET), null)
    assert.equal(nearAccountIdOwnedByWallet(owners, 'wallet:missing'), null)
  })

  it('adopts the implicit account when that is the one already imported', () => {
    const owners = indexImportedNearAccounts({
      liveAccounts: [
        { walletId: 'wallet:implicit', accountId: 'implicit-account', nearIdentity: IMPLICIT }
      ],
      pins: []
    }).owners
    assert.deepEqual(
      preferredImportedNearAccount({
        namedAccountIds: [NAMED],
        implicitAddress: IMPLICIT,
        owners
      }),
      { walletId: 'wallet:implicit', accountId: 'implicit-account' }
    )
  })

  it('deletes one pin and still records both addresses on the pin that remains', async () => {
    const { memory, store } = memoryStore()
    await store.write(
      createNearIdentityPin({
        walletId: WALLET,
        accountId: ACCOUNT,
        address: NAMED,
        implicitAddress: IMPLICIT
      })
    )
    await store.write(
      createNearIdentityPin({
        walletId: 'wallet:other',
        accountId: 'account-2',
        address: 'other.near',
        implicitAddress: null
      })
    )
    await store.delete({ network: 'mainnet', walletId: WALLET, accountId: ACCOUNT })
    await store.delete({ network: 'mainnet', walletId: WALLET, accountId: ACCOUNT })
    const pins = await store.list()
    assert.equal(pins.length, 1)
    assert.equal(pins[0]?.address, 'other.near')
    const catalog = memory.get(NEAR_IDENTITY_PIN_STORAGE_KEY) as {
      pins: Array<{ accountIds: string[] }>
    }
    assert.deepEqual(catalog.pins[0]?.accountIds, ['other.near'])
    const named = createNearIdentityPin({
      walletId: WALLET,
      accountId: ACCOUNT,
      address: NAMED,
      implicitAddress: IMPLICIT
    })
    assert.deepEqual(named.accountIds, [NAMED, IMPLICIT])
  })
})

describe('NEAR ed25519 private-key hold', () => {
  const domain = (source: { kind: string; chainFamily?: string; nearKeyType?: string }) => ({
    id: DOMAIN,
    source
  })
  const chainAccount = {
    id: CHAIN_ACCOUNT,
    scope: { keyDomainId: DOMAIN, accountId: ACCOUNT }
  }
  const nearAddress = (value: string) => ({
    chainAccountId: CHAIN_ACCOUNT,
    scheme: 'near',
    value
  })
  const pin = (implicitAddress: string | null) => ({
    walletId: DOMAIN,
    accountId: ACCOUNT,
    implicitAddress
  })

  it('matches a NEAR private key whose near address is the implicit address', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(IMPLICIT)],
        pins: []
      }),
      true
    )
  })

  it('matches a named near address when the pin implicit address is the same key', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(NAMED)],
        pins: [pin(IMPLICIT)]
      }),
      true
    )
  })

  it('matches an explicit ed25519 near private key', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near', nearKeyType: 'ed25519' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(IMPLICIT)],
        pins: []
      }),
      true
    )
  })

  it('does not match the same implicit address on a software wallet', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'software' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(IMPLICIT)],
        pins: [pin(IMPLICIT)]
      }),
      false
    )
  })

  it('does not match the same implicit address on a hardware wallet', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'hardware' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(IMPLICIT)],
        pins: [pin(IMPLICIT)]
      }),
      false
    )
  })

  it('does not match an ML-DSA NEAR private key', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [
          domain({ kind: 'private-key', chainFamily: 'near', nearKeyType: 'ml-dsa-65' })
        ],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(IMPLICIT)],
        pins: [pin(IMPLICIT)]
      }),
      false
    )
  })

  it('does not match a NEAR ed25519 private key for a different implicit address', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(OTHER_IMPLICIT)],
        pins: [pin(OTHER_IMPLICIT)]
      }),
      false
    )
  })

  it('does not match an added named account whose key is not this implicit address', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near' })],
        chainAccounts: [chainAccount],
        addresses: [nearAddress(NAMED)],
        pins: [pin(OTHER_IMPLICIT)]
      }),
      false
    )
  })

  it('does not match an orphan pin with no chain account on the domain', () => {
    assert.equal(
      implicitAddressHeldByNearEd25519PrivateKey(IMPLICIT, {
        keyDomains: [domain({ kind: 'private-key', chainFamily: 'near' })],
        chainAccounts: [],
        addresses: [],
        pins: [pin(IMPLICIT)]
      }),
      false
    )
  })
})
