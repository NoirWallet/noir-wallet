import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  activeAccountSelectionAfterRemoval,
  decideWalletRemoval,
  removeAccountMetadata,
  removeWalletMetadata
} from '../../../src/core/wallet/wallet-metadata-cleanup.ts'

function account(id, derivationIndex) {
  return {
    id,
    name: id,
    addresses: {
      transparent: `t-${id}`,
      shielded: `u-${id}`,
      fullUnified: `u-full-${id}`
    },
    derivationIndex,
    birthdayHeight: 3_000_000,
    isPinned: false,
    isHidden: false
  }
}

function wallet(id, accounts) {
  return {
    id,
    name: id,
    seedPhraseKey: `seed_${id}`,
    accounts,
    createdAt: 1_700_000_000_000,
    isPinned: false
  }
}

test.describe('wallet metadata cleanup', () => {
  test('removes one account, its display name, and advances the active pointer', () => {
    const result = removeAccountMetadata(
      {
        wallets: [wallet('wallet-1', [account('account-1', 0), account('account-2', 1)])],
        currentWalletId: 'wallet-1',
        currentAccountId: 'account-1',
        accountDisplayNames: {
          'wallet-1_account-1': 'Primary',
          'wallet-1_account-2': 'Secondary'
        }
      },
      'wallet-1',
      'account-1'
    )

    expect(result.wallets[0].accounts.map(item => item.id)).toEqual(['account-2'])
    expect(result.currentWalletId).toBe('wallet-1')
    expect(result.currentAccountId).toBe('account-2')
    expect(result.accountDisplayNames).toEqual({
      'wallet-1_account-2': 'Secondary'
    })
  })

  test('removing a non-current account preserves active pointers', () => {
    const source = {
      wallets: [wallet('wallet-1', [account('account-1', 0), account('account-2', 1)])],
      currentWalletId: 'wallet-1',
      currentAccountId: 'account-1',
      accountDisplayNames: {}
    }
    const result = removeAccountMetadata(source, 'wallet-1', 'account-2')

    expect(result.currentWalletId).toBe('wallet-1')
    expect(result.currentAccountId).toBe('account-1')
    expect(source.wallets[0].accounts).toHaveLength(2)
  })

  test('removing the active wallet selects the first account available on this network', () => {
    const result = removeWalletMetadata(
      {
        wallets: [
          wallet('wallet-1', [account('account-1', 0)]),
          {
            ...wallet('hardware', [
              { ...account('mainnet', 0), addresses: { transparent: '', shielded: '' } }
            ]),
            keySource: 'ledger'
          },
          wallet('wallet-2', [account('account-2', 0)])
        ],
        currentWalletId: 'wallet-1',
        currentAccountId: 'account-1',
        accountDisplayNames: {
          'wallet-1_account-1': 'Removed',
          'wallet-2_account-2': 'Kept'
        }
      },
      'wallet-1'
    )

    expect(result.wallets.map(item => item.id)).toEqual(['hardware', 'wallet-2'])
    expect(result.currentWalletId).toBe('wallet-2')
    expect(result.currentAccountId).toBe('account-2')
    expect(result.accountDisplayNames).toEqual({
      'wallet-2_account-2': 'Kept'
    })
  })

  test('selects the first hot wallet instead of the cold wallet above it', () => {
    const ledger = {
      ...wallet('ledger', [
        { ...account('ledger-account', 0), addresses: { transparent: '', shielded: '' } }
      ]),
      keySource: 'ledger'
    }
    const previous = { currentWalletId: 'deleted', currentAccountId: 'deleted-account' }
    const removed = removeWalletMetadata(
      {
        wallets: [
          ledger,
          wallet('wallet-1', [account('hot-1', 0)]),
          wallet('wallet-2', [account('hot-2', 0)]),
          wallet('deleted', [account('deleted-account', 0)])
        ],
        ...previous,
        accountDisplayNames: {}
      },
      'deleted'
    )
    const retainedAccounts = [
      { keyDomainId: 'ledger', accountId: 'ledger-account' },
      { keyDomainId: 'wallet-1', accountId: 'hot-1' },
      { keyDomainId: 'wallet-2', accountId: 'hot-2' }
    ]

    expect(removed.currentWalletId).toBe('wallet-1')
    expect(removed.currentAccountId).toBe('hot-1')
    expect(activeAccountSelectionAfterRemoval(previous, removed, retainedAccounts)).toEqual({
      walletId: 'wallet-1',
      accountId: 'hot-1'
    })
    expect(activeAccountSelectionAfterRemoval(previous, removed, [retainedAccounts[0]])).toBeNull()
    expect(activeAccountSelectionAfterRemoval(removed, removed, retainedAccounts)).toBeNull()
  })

  test('wipes when the target is the only wallet', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1'],
        snapshot: {
          keyDomainIds: ['wallet-1'],
          accountKeyDomainIds: ['wallet-1']
        }
      })
    ).toBe('wipe')
  })

  test('keeps incremental removal when another key domain still has an account', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1'],
        snapshot: {
          keyDomainIds: ['wallet-1', 'wallet-2'],
          accountKeyDomainIds: ['wallet-1', 'wallet-2']
        }
      })
    ).toBe('incremental')
  })

  test('keeps incremental removal when another V1 wallet remains and the snapshot would be empty', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1', 'wallet-2'],
        snapshot: {
          keyDomainIds: ['wallet-1'],
          accountKeyDomainIds: ['wallet-1']
        }
      })
    ).toBe('incremental')
  })

  test('wipes when the snapshot is missing and only the target remains', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1'],
        snapshot: null
      })
    ).toBe('wipe')
  })

  test('keeps incremental removal when the snapshot is missing and another V1 wallet remains', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1', 'wallet-2'],
        snapshot: null
      })
    ).toBe('incremental')
  })

  test('keeps incremental removal when an unprojected hardware key domain still has an account', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: [],
        snapshot: {
          keyDomainIds: ['wallet-1', 'hardware'],
          accountKeyDomainIds: ['wallet-1', 'hardware']
        }
      })
    ).toBe('incremental')
  })

  test('wipes when a remaining key domain has no account', () => {
    expect(
      decideWalletRemoval({
        targetWalletId: 'wallet-1',
        retainedWalletIds: ['wallet-1'],
        snapshot: {
          keyDomainIds: ['wallet-1', 'hardware'],
          accountKeyDomainIds: ['wallet-1']
        }
      })
    ).toBe('wipe')
  })
})
