import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  NEAR_IDENTITY_PIN_STORAGE_KEY,
  createNearIdentityPin,
  createNearIdentityPinStore
} from '../../../../src/background/near/near-identity-pin.ts'
import {
  indexImportedNearAccounts,
  preferredImportedNearAccount
} from '../../../../src/core/chains/near/imported-near-account.ts'

const IMPLICIT = 'e'.repeat(64)
const NAMED = 'jimmygu.near'
const WALLET = 'wallet:mnemonic:1'
const ACCOUNT = 'account-1'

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
