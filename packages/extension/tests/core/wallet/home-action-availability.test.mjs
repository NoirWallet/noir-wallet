import { test } from 'node:test'
import { expect } from '@playwright/test'

import { DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS } from '../../../src/config/multichain-feature-flags.ts'
import { resolveHomeActionAvailability } from '../../../src/popup/services/home-action-availability.ts'

const PEA = 'ab'.repeat(32)
const FLAGS = DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS

function nearNetwork({ pea = PEA, receive = 'alice.near', includePea = true } = {}) {
  return {
    chain: { id: 'near:mainnet', family: 'near' },
    addresses: [{ value: receive, preferredForReceive: true }],
    ...(includePea ? { privateExecutionAddress: pea } : {})
  }
}

function evmNetwork() {
  return {
    chain: { id: 'eip155:1', family: 'evm' },
    addresses: [{ value: `0x${'1'.repeat(40)}`, preferredForReceive: true }],
    privateExecutionAddress: `0x${'2'.repeat(40)}`
  }
}

function account({ walletSource, accountIndex = 0, networks }) {
  return { accountIndex, walletSource, networks }
}

function availability(accountView, overrides = {}) {
  return resolveHomeActionAvailability({
    account: accountView,
    mainnet: true,
    evmOperationsEnabled: true,
    enabledFlags: FLAGS,
    ...overrides
  })
}

test('keeps EVM private-key and hardware swap availability', () => {
  expect(
    availability(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'eip155' },
        networks: [evmNetwork()]
      })
    )
  ).toEqual({
    canDepositWithdraw: true,
    canDepositWithdrawNear: false,
    canSwapPublic: true,
    canSwapPrivate: true
  })
  expect(
    availability(
      account({
        walletSource: {
          kind: 'hardware',
          hardware: { vendor: 'ledger', capabilities: ['evm'] }
        },
        networks: [evmNetwork()]
      })
    )
  ).toEqual({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPublic: true,
    canSwapPrivate: false
  })
})

test('opens NEAR imported index 0 actions only when a privacy address exists', () => {
  const source = { kind: 'private-key', chainFamily: 'near' }
  expect(availability(account({ walletSource: source, networks: [nearNetwork()] }))).toEqual({
    canDepositWithdraw: true,
    canDepositWithdrawNear: true,
    canSwapPublic: true,
    canSwapPrivate: true
  })
  expect(
    availability(account({ walletSource: source, networks: [nearNetwork({ includePea: false })] }))
  ).toEqual({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPublic: true,
    canSwapPrivate: false
  })
})

test('keeps later NEAR key indexes closed and lets hardware enter public swap', () => {
  expect(
    availability(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'near' },
        accountIndex: 1,
        networks: [nearNetwork()]
      })
    )
  ).toEqual({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPublic: false,
    canSwapPrivate: false
  })
  for (const vendor of ['ledger', 'keystone']) {
    expect(
      availability(
        account({
          walletSource: { kind: 'hardware', hardware: { vendor, capabilities: ['near'] } },
          networks: [nearNetwork()]
        })
      )
    ).toEqual({
      canDepositWithdraw: false,
      canDepositWithdrawNear: false,
      canSwapPublic: true,
      canSwapPrivate: false
    })
  }
})

test('blocks incognito deposit and swap when an ML-DSA-only NEAR key cannot sign intents', () => {
  const blocked = {
    nearAccountId: 'alice.near',
    privateKeyScheme: 'ml-dsa-65',
    primaryScheme: 'ml-dsa-65',
    ed25519FullAccessOnChain: false
  }
  const source = { kind: 'private-key', chainFamily: 'near' }
  expect(
    availability(account({ walletSource: source, networks: [nearNetwork()] }), {
      nearMessageKey: blocked
    })
  ).toEqual({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPublic: true,
    canSwapPrivate: false
  })
  expect(
    availability(account({ walletSource: source, networks: [nearNetwork()] }), {
      nearMessageKey: { ...blocked, ed25519FullAccessOnChain: true }
    })
  ).toMatchObject({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPrivate: false
  })
  expect(
    availability(account({ walletSource: source, networks: [nearNetwork()] }), {
      nearMessageKey: { ...blocked, nearAccountId: 'ab'.repeat(32) }
    })
  ).toMatchObject({
    canDepositWithdraw: false,
    canDepositWithdrawNear: false,
    canSwapPrivate: false
  })
  expect(
    availability(account({ walletSource: source, networks: [nearNetwork()] }), {
      nearMessageKey: {
        ...blocked,
        primaryScheme: 'ed25519',
        privateKeyScheme: 'ed25519'
      }
    })
  ).toMatchObject({
    canDepositWithdraw: true,
    canDepositWithdrawNear: true,
    canSwapPrivate: true
  })
  const evmAccount = availability(
    account({
      walletSource: { kind: 'software' },
      networks: [nearNetwork(), evmNetwork()]
    }),
    { nearMessageKey: blocked }
  )
  expect(evmAccount.canDepositWithdraw).toBe(true)
  expect(evmAccount.canSwapPrivate).toBe(true)
})
