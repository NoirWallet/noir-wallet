import { test } from 'node:test'
import { expect } from '@playwright/test'

import { readActiveWorkbenchAccount } from '../../../src/background/dapp/workbench/workbench-account.ts'

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const POINTER = { generationId: 'generation-1', sourceFingerprint: 'fingerprint-1' }

function storage({ source = { kind: 'software', mnemonicWordCount: 12 } } = {}) {
  const snapshot = {
    manifest: {
      status: 'verified',
      generationId: POINTER.generationId,
      sourceFingerprint: POINTER.sourceFingerprint,
      activeAccount: { keyDomainId: 'wallet-1', accountId: 'account-3' }
    },
    keyDomains: [
      {
        id: 'wallet-1',
        credentialRef: 'credential-1',
        source,
        displayName: 'Wallet 1787031492044',
        createdAt: 1
      }
    ],
    accounts: [
      {
        id: 'account-3',
        keyDomainId: 'wallet-1',
        accountIndex: 2,
        displayName: 'Account_2_1788141400000',
        createdAt: 1
      }
    ],
    chainAccounts: [
      {
        id: 'solana-3',
        scope: { keyDomainId: 'wallet-1', accountId: 'account-3', chainId: SOLANA },
        derivation: { scheme: 'slip10', path: "m/44'/501'/2'/0'" },
        identity: {
          kind: 'account-identifier',
          value: 'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu'
        },
        createdAt: 1
      }
    ],
    addresses: []
  }
  return { getActivePointer: async () => POINTER, getSnapshot: async () => snapshot }
}

// Runs the read with the account's enabled networks stored as the wallet stores them.
async function withNetworks(networks, read) {
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const walletState = {
    state: {
      wallets: [
        {
          id: 'wallet-1',
          accounts: [{ id: 'account-3', networkSelections: { mainnet: networks } }]
        }
      ]
    }
  }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      storage: {
        local: {
          get: async keys =>
            Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map(key => [
                key,
                key === 'wallet_state' ? walletState : undefined
              ])
            )
        }
      }
    }
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_name, operation) => operation() } }
  })
  try {
    return await read()
  } finally {
    if (originalChrome) Object.defineProperty(globalThis, 'chrome', originalChrome)
    else Reflect.deleteProperty(globalThis, 'chrome')
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
}

const ACCOUNT = {
  scope: { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-3', accountIndex: 2 },
  walletName: 'Wallet 1',
  accountName: 'Account 3'
}

test('the workbench takes a recovery phrase account with BSC or Solana enabled, in one scope', async () => {
  // Task addresses derive from this scope, so it is the same whichever chain let the account in.
  // Each task then needs its own chain among those enabled.
  for (const [networks, families] of [
    [['evm'], ['evm']],
    [['solana'], ['solana']],
    [
      ['zcash', 'evm', 'solana'],
      ['evm', 'solana']
    ]
  ]) {
    await expect(
      withNetworks(networks, () => readActiveWorkbenchAccount(storage(), SOLANA))
    ).resolves.toEqual({ ...ACCOUNT, families })
  }
  await expect(
    withNetworks(['zcash', 'bitcoin'], () => readActiveWorkbenchAccount(storage(), SOLANA))
  ).resolves.toBeNull()
  // Hardware keys cannot derive task addresses, whatever is enabled.
  await expect(
    withNetworks(['evm', 'solana'], () =>
      readActiveWorkbenchAccount(
        storage({ source: { kind: 'hardware', vendor: 'ledger' } }),
        SOLANA
      )
    )
  ).resolves.toBeNull()
})
