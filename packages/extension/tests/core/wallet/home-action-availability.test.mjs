import { test } from 'node:test'
import { expect } from '@playwright/test'

import { DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS } from '../../../src/config/multichain-feature-flags.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { resolveHomeActionAvailability } from '../../../src/popup/pages/home/utils/home-action-availability.ts'

const PEA = 'ab'.repeat(32)
const FLAGS = DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS
const chains = createInitialProductChainRegistry('mainnet')

function nearNetwork({ pea = PEA, receive = 'alice.near', includePea = true } = {}) {
  return {
    chain: chains.resolve('near:mainnet'),
    addresses: [{ value: receive, preferredForReceive: true }],
    ...(includePea ? { privateExecutionAddress: pea } : {})
  }
}

function evmNetwork({ bound = true } = {}) {
  return {
    chain: chains.resolve('eip155:1'),
    addresses: [{ value: `0x${'1'.repeat(40)}`, preferredForReceive: true }],
    ...(bound ? { privateExecutionAddress: `0x${'2'.repeat(40)}` } : {})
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

test('keeps EVM private-key execution and limits unbound hardware to Public swap', () => {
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
        networks: [evmNetwork({ bound: false })]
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

test('requires a supported signer for Public NEAR independently of Private support', () => {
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
    const ledgerPrivate = vendor === 'ledger'
    expect(
      availability(
        account({
          walletSource: { kind: 'hardware', hardware: { vendor, capabilities: ['near'] } },
          networks: [nearNetwork()]
        })
      )
    ).toEqual({
      canDepositWithdraw: ledgerPrivate,
      canDepositWithdrawNear: ledgerPrivate,
      canSwapPublic: vendor === 'ledger',
      canSwapPrivate: ledgerPrivate
    })
  }
})

test('blocks incognito deposit and swap when an ML-DSA-only NEAR key cannot sign intents', () => {
  const blocked = {
    nearAccountId: 'alice.near',
    privateKeyScheme: 'ml-dsa-65',
    primaryScheme: 'ml-dsa-65',
    ed25519FullAccessOnChain: false,
    ed25519KeyOnDevice: false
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

test('requires a distinct enabled Private identity and keeps Public-only networks executable', () => {
  const walletSource = { kind: 'software' }
  const source = network => account({ walletSource, networks: [network] })
  expect(availability(source(nearNetwork({ receive: PEA }))).canSwapPrivate).toBe(false)
  expect(availability(source(nearNetwork()), { enabledFlags: [] }).canSwapPrivate).toBe(false)
  const solana = chains.list().find(chain => chain.family === 'solana')
  expect(
    availability(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'solana' },
        networks: [{ chain: solana, addresses: [{ value: '11111111111111111111111111111111' }] }]
      }),
      { enabledFlags: ['chain.solana'] }
    )
  ).toMatchObject({ canSwapPublic: true, canSwapPrivate: false })
})
