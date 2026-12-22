import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  assertAccountAnchors,
  passwordChangeAccounts
} from '../../../src/infrastructure/keyring/migration/credential-password-change-support.ts'

test('binds password-change proofs to the V2 wallet, account and chain', () => {
  const chains = { zcashChainId: 'zcash', evmChainId: 'evm', bitcoinChainId: 'bitcoin' }
  const accounts = [
    { id: 'other', keyDomainId: 'wallet:other', accountIndex: 3 },
    { id: 'owner', keyDomainId: 'wallet:owner', accountIndex: 3 }
  ]
  const snapshot = {
    accounts,
    chainAccounts: accounts.flatMap(account =>
      Object.values(chains).map(chainId => ({
        id: `${account.id}:${chainId}`,
        scope: { keyDomainId: account.keyDomainId, accountId: account.id, chainId },
        identity: { value: `${account.id}-${chainId}` },
        derivation: { path: 'path:3' }
      }))
    ),
    addresses: [
      { chainAccountId: 'other:zcash', scheme: 'zcash-transparent-p2pkh', value: 'other-t' },
      { chainAccountId: 'owner:zcash', scheme: 'zcash-transparent-p2pkh', value: 'owner-t' },
      { chainAccountId: 'owner:zcash', scheme: 'zcash-shielded-unified', value: 'rotated' }
    ]
  }
  const anchors = passwordChangeAccounts(snapshot, 'wallet:owner', chains)
  expect(anchors.map(account => account.request)).toEqual([
    {
      accountIndex: 3,
      expectedZcash: { transparent: 'owner-t', shielded: 'rotated', fullUnified: 'owner-zcash' }
    }
  ])
  const proof = {
    accountIndex: 3,
    zcash: { chainId: 'zcash', identity: 'owner-zcash', derivationPath: 'path:3' },
    evm: { chainId: 'evm', identity: 'other-evm', derivationPath: 'path:3' },
    bitcoin: { chainId: 'bitcoin', identity: 'owner-bitcoin', derivationPath: 'path:3' }
  }
  expect(() => assertAccountAnchors(anchors, { accounts: [proof] })).toThrow(
    /evm verification anchor mismatch/
  )
})
