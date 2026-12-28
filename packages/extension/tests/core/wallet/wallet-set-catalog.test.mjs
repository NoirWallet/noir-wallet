import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

import {
  createWalletSetCatalog,
  renameAccount,
  renameWalletSet
} from '../../../src/core/accounts/application/index.ts'

function keyDomain(id, overrides = {}) {
  return {
    id,
    credentialRef: `credential:${id}`,
    source: { kind: 'software', mnemonicWordCount: 24 },
    displayName: `Wallet ${id}`,
    createdAt: 1_700_000_000_000,
    ...overrides
  }
}

function account(keyDomainId, id, overrides = {}) {
  return {
    id,
    keyDomainId,
    accountIndex: 0,
    displayName: 'Account 1',
    createdAt: 1_700_000_000_000,
    ...overrides
  }
}

const catalogInput = {
  keyDomains: [keyDomain('key-domain:a'), keyDomain('key-domain:b')],
  accounts: [account('key-domain:a', 'account:a:0'), account('key-domain:b', 'account:b:0')],
  mainKeyDomainId: 'key-domain:a',
  activeAccount: { keyDomainId: 'key-domain:b', accountId: 'account:b:0' }
}

test.describe('Wallet Set catalog', () => {
  test('rejects a nonempty catalog without a Main Wallet Set', () => {
    expect(() =>
      createWalletSetCatalog({ ...catalogInput, mainKeyDomainId: null })
    ).toThrow(/Main Wallet Set/)
  })

  test('rejects a credential shared by two Wallet Sets', () => {
    expect(() =>
      createWalletSetCatalog({
        ...catalogInput,
        keyDomains: [
          catalogInput.keyDomains[0],
          keyDomain('key-domain:b', { credentialRef: 'credential:key-domain:a' })
        ]
      })
    ).toThrow(/CredentialRef/)
  })

  test('renames immutable metadata without using display names as identity', () => {
    const original = createWalletSetCatalog(catalogInput)
    const renamedWallet = renameWalletSet(original, 'key-domain:a', 'Daily Wallet')
    const renamed = renameAccount(renamedWallet, 'account:b:0', 'Daily Wallet')

    expect(original.keyDomains[0].displayName).not.toBe('Daily Wallet')
    expect(renamed.keyDomains[0].displayName).toBe('Daily Wallet')
    expect(renamed.accounts[1].displayName).toBe('Daily Wallet')
    expect(renamed.accounts[1]).toMatchObject({ id: 'account:b:0', keyDomainId: 'key-domain:b' })
    expect(renamed.activeAccount).toEqual(original.activeAccount)
    expect(() => renameWalletSet(renamed, 'key-domain:a', 'Unsafe\u202eName')).toThrow(
      /displayName/
    )
  })

  test('does not couple account semantics to Zcash, WASM, Chrome, or dApp permissions', () => {
    const source = readFileSync(
      new URL('../../../src/core/accounts/application/wallet-set-catalog.ts', import.meta.url),
      'utf8'
    )

    expect(source).not.toMatch(
      /zcash|wasm|chrome\.|dapp|permission|ChainAccountId|zcash-wallet-runtime/i
    )
  })
})
