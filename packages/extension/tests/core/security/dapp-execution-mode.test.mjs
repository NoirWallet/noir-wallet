import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  DAPP_EXECUTION_MODE_STORAGE_KEY,
  DAppExecutionModeConfirmationRequiredError,
  DAppExecutionModeCoordinator,
  DAppExecutionModeRequestGate,
  DAppExecutionModeRequestInvalidatedError,
  DAppExecutionModeTransitionCoordinator,
  PrivateExecutionSetupRequiredError,
  PrivateExecutionUnavailableError,
  accountCanCompleteIncognitoSetup,
  decodePersistedDAppExecutionModes
} from '../../../src/core/dapp/dapp-execution-mode.ts'
import {
  IncognitoSetupRetention,
  decodePersistedIncognitoSetupRetention,
  restoreRetainedIncognitoSetup
} from '../../../src/core/dapp/incognito-setup-retention.ts'
import {
  accountCanUsePrivateDAppExecution,
  ChromeDAppExecutionModeRepository,
  dappExecutionModeCoordinator,
  readAccountIncognitoSetup,
  readDAppExecutionModeState
} from '../../../src/background/dapp/dapp-execution-mode.ts'
import { executionCapabilities } from '../../../src/core/accounts/execution-identity.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { WALLET_STATE_KEY, writeWalletMetadata } from '../../../src/lib/wallet-metadata-storage.ts'
import { SETTINGS_STORAGE_KEY } from '../../../src/infrastructure/persistence/wallet-settings-storage.ts'
import {
  IndexedDbPortfolioCacheRepository,
  IndexedDbStorageV2Repository
} from '../../../src/infrastructure/persistence/repositories/index.ts'

const mainnetAccount = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'wallet-1',
  accountId: 'account-1'
})

test('new Add Account scopes require confirmation while legacy Incognito access survives', async context => {
  const newAccount = { ...mainnetAccount, accountId: 'added-account' }
  const rememberedAccount = { ...mainnetAccount, accountId: 'remembered-account' }
  const network = { chainId: 'eip155:1' }
  const chainAccounts = [mainnetAccount, newAccount, rememberedAccount].map(scope => ({
    scope: { ...scope, chainId: network.chainId }
  }))
  const pointer = { generationId: 'generation:1', sourceFingerprint: 'fingerprint' }
  const storage = {
    [WALLET_STATE_KEY]: {
      state: {
        wallets: [
          {
            id: mainnetAccount.keyDomainId,
            createdAt: 1_000,
            seedPhraseKey: 'fixture-key',
            accounts: [
              { id: mainnetAccount.accountId },
              { id: newAccount.accountId, requiresExplicitIncognitoSetup: true },
              { id: rememberedAccount.accountId }
            ]
          }
        ]
      }
    },
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      state: {
        incognitoCardScopes: {
          [JSON.stringify(['mainnet', rememberedAccount.keyDomainId, rememberedAccount.accountId])]:
            true
        }
      }
    })
  }
  const globals = {
    chrome: {
      storage: {
        local: {
          get: async keys => Object.fromEntries([keys].flat().map(key => [key, storage[key]])),
          set: async next => Object.assign(storage, next)
        }
      }
    },
    navigator: { locks: { request: async (_name, operation) => operation() } }
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  context.mock.method(
    IndexedDbStorageV2Repository.prototype,
    'getActivePointer',
    async () => pointer
  )
  context.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', async () => ({
    manifest: { status: 'verified', ...pointer },
    keyDomains: [{ id: mainnetAccount.keyDomainId, source: { kind: 'software' } }],
    chainAccounts
  }))
  context.mock.method(
    IndexedDbPortfolioCacheRepository.prototype,
    'getForActiveChainAccount',
    async (_generation, account) => ({
      source: {
        balances: [
          { privateRaw: account.scope.accountId === rememberedAccount.accountId ? '0' : '1' }
        ]
      }
    })
  )

  await expect(readAccountIncognitoSetup(mainnetAccount, [network])).resolves.toBe(true)
  await expect(readAccountIncognitoSetup(rememberedAccount, [network])).resolves.toBe(true)
  await expect(readAccountIncognitoSetup(newAccount, [network])).resolves.toBe(false)
  expect(storage[DAPP_EXECUTION_MODE_STORAGE_KEY]).toBeUndefined()

  const staleSnapshot = structuredClone(storage[WALLET_STATE_KEY])
  const staleAccounts = staleSnapshot.state.wallets[0].accounts
  delete staleAccounts.find(account => account.id === newAccount.accountId)
    .requiresExplicitIncognitoSetup
  await writeWalletMetadata(staleSnapshot)
  await expect(readAccountIncognitoSetup(newAccount, [network])).resolves.toBe(false)

  storage[DAPP_EXECUTION_MODE_STORAGE_KEY] = {
    schemaVersion: 1,
    privateScopes: [],
    privateSetupScopes: [newAccount]
  }
  await expect(readAccountIncognitoSetup(newAccount, [network])).resolves.toBe(true)
})

test('legacy Incognito setup becomes privateSetupCompleted on the dApp mode read path', async context => {
  const network = { chainId: 'eip155:1' }
  const pointer = { generationId: 'generation:1', sourceFingerprint: 'fingerprint' }
  const storage = {
    [WALLET_STATE_KEY]: {
      state: {
        wallets: [
          {
            id: mainnetAccount.keyDomainId,
            createdAt: 1_000,
            seedPhraseKey: 'fixture-key',
            accounts: [{ id: mainnetAccount.accountId }]
          }
        ]
      }
    }
  }
  const globals = {
    chrome: {
      storage: {
        local: {
          get: async keys => Object.fromEntries([keys].flat().map(key => [key, storage[key]])),
          set: async next => Object.assign(storage, next)
        }
      }
    },
    navigator: { locks: { request: async (_name, operation) => operation() } }
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  context.mock.method(
    IndexedDbStorageV2Repository.prototype,
    'getActivePointer',
    async () => pointer
  )
  context.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', async () => ({
    manifest: { status: 'verified', ...pointer },
    keyDomains: [{ id: mainnetAccount.keyDomainId, source: { kind: 'software' } }],
    chainAccounts: [{ scope: { ...mainnetAccount, chainId: network.chainId } }]
  }))
  context.mock.method(
    IndexedDbPortfolioCacheRepository.prototype,
    'getForActiveChainAccount',
    async () => ({
      source: { balances: [{ privateRaw: '1' }] }
    })
  )

  await expect(readAccountIncognitoSetup(mainnetAccount, [network])).resolves.toBe(true)
  await expect(dappExecutionModeCoordinator.readPrivateSetup(mainnetAccount)).resolves.toBe(false)

  await expect(readDAppExecutionModeState(mainnetAccount, [network])).resolves.toMatchObject({
    privateSetupCompleted: true
  })
  await expect(dappExecutionModeCoordinator.readPrivateSetup(mainnetAccount)).resolves.toBe(true)

  const modes = new DAppExecutionModeCoordinator(new ChromeDAppExecutionModeRepository(), {
    isAvailable: async () => true
  })
  await expect(modes.set(mainnetAccount, 'private')).resolves.toMatchObject({
    mode: 'private',
    privateSetupCompleted: true
  })
})

test('NEAR private execution reports dApp capability for a software account', () => {
  const near = createInitialProductChainRegistry('mainnet')
    .list()
    .find(chain => chain.id === 'near:mainnet')
  expect(near).toBeTruthy()
  expect(
    executionCapabilities(
      { accountIndex: 0, walletSource: { kind: 'software' } },
      near,
      'private',
      'mainnet',
      true
    ).dapp
  ).toBe(true)
  expect(
    executionCapabilities(
      { accountIndex: 0, walletSource: { kind: 'software' } },
      near,
      'main',
      'mainnet',
      true
    ).transaction
  ).toBe(true)
})

test('NEAR-only software accounts can use private dApp execution', () => {
  expect(
    accountCanUsePrivateDAppExecution({
      evmPrivateDapp: false,
      nearSource: { kind: 'software' },
      nearAccountIndex: 0
    })
  ).toBe(true)
  expect(
    accountCanUsePrivateDAppExecution({
      evmPrivateDapp: true,
      nearSource: null,
      nearAccountIndex: 0
    })
  ).toBe(true)
  expect(
    accountCanUsePrivateDAppExecution({
      evmPrivateDapp: false,
      nearSource: { kind: 'hardware' },
      nearAccountIndex: 0
    })
  ).toBe(false)
  expect(
    accountCanUsePrivateDAppExecution({
      evmPrivateDapp: false,
      nearSource: { kind: 'private-key', chainFamily: 'near', accountIndex: 1 },
      nearAccountIndex: 1
    })
  ).toBe(false)
  expect(
    accountCanUsePrivateDAppExecution({
      evmPrivateDapp: false,
      nearSource: { kind: 'private-key', chainFamily: 'near', accountIndex: 0 },
      nearAccountIndex: 0
    })
  ).toBe(true)
})

function repository(initial) {
  let value = initial
  let writes = 0
  return {
    port: {
      async read() {
        return structuredClone(value)
      },
      async write(next) {
        writes += 1
        await Promise.resolve()
        value = structuredClone(next)
      },
      async clear() {
        writes += 1
        await Promise.resolve()
        value = undefined
      }
    },
    value: () => value,
    writes: () => writes
  }
}

test.describe('dApp execution mode coordinator', () => {
  test('defaults every account and network to Main mode', async () => {
    const state = repository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => false
    })

    await expect(coordinator.read(mainnetAccount)).resolves.toEqual({
      mode: 'main',
      privateAvailable: false,
      privateSetupCompleted: false
    })
    await expect(coordinator.read({ ...mainnetAccount, network: 'testnet' })).resolves.toEqual({
      mode: 'main',
      privateAvailable: false,
      privateSetupCompleted: false
    })
    expect(state.writes()).toBe(0)
  })

  test('persists Private mode by network and account and removes it when returning to Main', async () => {
    const state = repository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })

    await expect(
      coordinator.set(mainnetAccount, 'private', { confirmPrivateSetup: true })
    ).resolves.toEqual({
      mode: 'private',
      privateAvailable: true,
      privateSetupCompleted: true
    })
    await expect(coordinator.read(mainnetAccount)).resolves.toEqual({
      mode: 'private',
      privateAvailable: true,
      privateSetupCompleted: true
    })
    await expect(coordinator.read({ ...mainnetAccount, accountId: 'account-2' })).resolves.toEqual({
      mode: 'main',
      privateAvailable: true,
      privateSetupCompleted: false
    })

    await coordinator.set(mainnetAccount, 'main')
    expect(state.value()).toEqual({
      schemaVersion: 1,
      privateScopes: [],
      privateSetupScopes: [mainnetAccount]
    })
  })

  test('requires a persisted first-use confirmation before enabling Private mode', async () => {
    const state = repository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })

    await expect(coordinator.set(mainnetAccount, 'private')).rejects.toBeInstanceOf(
      PrivateExecutionSetupRequiredError
    )
    expect(state.writes()).toBe(0)

    await coordinator.set(mainnetAccount, 'private', { confirmPrivateSetup: true })
    await coordinator.set(mainnetAccount, 'main')
    await expect(coordinator.set(mainnetAccount, 'private')).resolves.toMatchObject({
      mode: 'private',
      privateSetupCompleted: true
    })
  })

  test('completes setup only for the selected account and network without changing execution modes', async () => {
    const otherAccount = { ...mainnetAccount, accountId: 'account-2' }
    const testnetAccount = { ...mainnetAccount, network: 'testnet' }
    const state = repository({
      schemaVersion: 1,
      privateScopes: [otherAccount],
      privateSetupScopes: [otherAccount]
    })
    const capability = { isAvailable: async () => true }
    const coordinator = new DAppExecutionModeCoordinator(state.port, capability)

    await Promise.all([
      coordinator.completePrivateSetup(mainnetAccount),
      coordinator.completePrivateSetup(mainnetAccount)
    ])

    const restored = new DAppExecutionModeCoordinator(state.port, capability)
    await expect(restored.read(mainnetAccount)).resolves.toMatchObject({
      mode: 'main',
      privateSetupCompleted: true
    })
    await expect(restored.read(otherAccount)).resolves.toMatchObject({ mode: 'private' })
    await expect(restored.readPrivateSetup(testnetAccount)).resolves.toBe(false)
    expect(state.writes()).toBe(1)

    await restored.removeAccount(mainnetAccount.keyDomainId, mainnetAccount.accountId)
    await expect(restored.readPrivateSetup(mainnetAccount)).resolves.toBe(false)
    await expect(restored.readPrivateSetup(otherAccount)).resolves.toBe(true)
  })

  test('refuses Private mode before the complete PEA capability is installed', async () => {
    const state = repository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => false
    })

    await expect(coordinator.set(mainnetAccount, 'private')).rejects.toBeInstanceOf(
      PrivateExecutionUnavailableError
    )
    expect(state.writes()).toBe(0)
  })

  test('fails closed to Main when persisted mode data is malformed or duplicated', () => {
    expect(decodePersistedDAppExecutionModes({ schemaVersion: 1, privateScopes: [{}] })).toEqual({
      schemaVersion: 1,
      privateScopes: [],
      privateSetupScopes: []
    })
    expect(
      decodePersistedDAppExecutionModes({
        schemaVersion: 1,
        privateScopes: [mainnetAccount, mainnetAccount],
        privateSetupScopes: [mainnetAccount]
      })
    ).toEqual({ schemaVersion: 1, privateScopes: [], privateSetupScopes: [] })
  })

  test('serializes concurrent updates so one account cannot overwrite another', async () => {
    const state = repository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })

    await Promise.all([
      coordinator.set(mainnetAccount, 'private', { confirmPrivateSetup: true }),
      coordinator.set({ ...mainnetAccount, accountId: 'account-2' }, 'private', {
        confirmPrivateSetup: true
      })
    ])

    expect(state.value()).toEqual({
      schemaVersion: 1,
      privateScopes: [mainnetAccount, { ...mainnetAccount, accountId: 'account-2' }],
      privateSetupScopes: [mainnetAccount, { ...mainnetAccount, accountId: 'account-2' }]
    })
  })

  test('removes both network projections for one Account and clears reset state', async () => {
    const testnetAccount = { ...mainnetAccount, network: 'testnet' }
    const retainedAccount = { ...mainnetAccount, accountId: 'account-2' }
    const state = repository({
      schemaVersion: 1,
      privateScopes: [mainnetAccount, testnetAccount, retainedAccount],
      privateSetupScopes: [mainnetAccount, testnetAccount, retainedAccount]
    })
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })

    await coordinator.removeAccount(mainnetAccount.keyDomainId, mainnetAccount.accountId)
    expect(state.value()).toEqual({
      schemaVersion: 1,
      privateScopes: [retainedAccount],
      privateSetupScopes: [retainedAccount]
    })

    await coordinator.clear()
    expect(state.value()).toBeUndefined()
  })

  test('keeps an existing EVM Incognito confirmation without writing it again', async () => {
    const state = repository({
      schemaVersion: 1,
      privateScopes: [],
      privateSetupScopes: [mainnetAccount]
    })
    const coordinator = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })

    await expect(coordinator.readPrivateSetup(mainnetAccount)).resolves.toBe(true)
    await coordinator.completePrivateSetup(mainnetAccount)
    await expect(coordinator.read(mainnetAccount)).resolves.toMatchObject({
      privateSetupCompleted: true
    })
    expect(state.writes()).toBe(0)
  })
})

test.describe('dApp execution mode transition coordinator', () => {
  test('requires confirmation before cancelling pending approvals and changing mode', async () => {
    const state = repository(undefined)
    const modes = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })
    let pendingApprovalCount = 2
    let notifications = 0
    const transitions = new DAppExecutionModeTransitionCoordinator(
      modes,
      {
        count: async () => pendingApprovalCount,
        cancel: async () => {
          const cancelled = pendingApprovalCount
          pendingApprovalCount = 0
          return cancelled
        }
      },
      async () => {
        notifications += 1
      }
    )

    await expect(
      transitions.set(mainnetAccount, 'private', { confirmPrivateSetup: true })
    ).rejects.toMatchObject({
      code: 'affected-operations-confirmation-required',
      impact: { pendingApprovalCount: 2 }
    })
    expect(state.writes()).toBe(0)
    expect(pendingApprovalCount).toBe(2)

    await expect(
      transitions.set(mainnetAccount, 'private', {
        confirmPrivateSetup: true,
        confirmAffectedOperations: true
      })
    ).resolves.toMatchObject({ mode: 'private' })
    expect(state.writes()).toBe(1)
    expect(pendingApprovalCount).toBe(0)
    expect(notifications).toBe(1)
  })

  test('does not cancel operations when the requested mode is already active', async () => {
    const state = repository(undefined)
    const modes = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })
    await modes.set(mainnetAccount, 'private', { confirmPrivateSetup: true })
    let cancellations = 0
    const transitions = new DAppExecutionModeTransitionCoordinator(
      modes,
      {
        count: async () => 1,
        cancel: async () => {
          cancellations += 1
          return 1
        }
      },
      async () => {}
    )

    await expect(transitions.set(mainnetAccount, 'private')).resolves.toMatchObject({
      mode: 'private'
    })
    expect(cancellations).toBe(0)
  })

  test('keeps the previous mode when affected approvals cannot all be cancelled', async () => {
    const state = repository(undefined)
    const modes = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })
    const transitions = new DAppExecutionModeTransitionCoordinator(
      modes,
      {
        count: async () => 2,
        cancel: async () => 1
      },
      async () => {}
    )

    await expect(
      transitions.set(mainnetAccount, 'private', {
        confirmPrivateSetup: true,
        confirmAffectedOperations: true
      })
    ).rejects.toThrow('Unable to cancel every affected dApp operation')
    await expect(modes.read(mainnetAccount)).resolves.toMatchObject({ mode: 'main' })
    expect(state.writes()).toBe(0)
  })

  test('exports a stable confirmation error type', () => {
    expect(
      new DAppExecutionModeConfirmationRequiredError({ pendingApprovalCount: 1 })
    ).toMatchObject({
      name: 'DAppExecutionModeConfirmationRequiredError',
      code: 'affected-operations-confirmation-required'
    })
  })

  test('invalidates a captured dApp request only after a mode change commits', async () => {
    const state = repository(undefined)
    const modes = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })
    const gate = new DAppExecutionModeRequestGate()
    const transitions = new DAppExecutionModeTransitionCoordinator(
      modes,
      { count: async () => 0, cancel: async () => 0 },
      async () => {},
      gate
    )
    const token = gate.capture(mainnetAccount)

    await transitions.set(mainnetAccount, 'private', { confirmPrivateSetup: true })

    await expect(gate.waitForStable(token)).rejects.toBeInstanceOf(
      DAppExecutionModeRequestInvalidatedError
    )
  })

  test('releases waiting requests unchanged when a transition only requests confirmation', async () => {
    const state = repository(undefined)
    const modes = new DAppExecutionModeCoordinator(state.port, {
      isAvailable: async () => true
    })
    const gate = new DAppExecutionModeRequestGate()
    let releaseCount
    const countStarted = new Promise(resolve => {
      releaseCount = resolve
    })
    let allowCount
    const countBlocked = new Promise(resolve => {
      allowCount = resolve
    })
    const transitions = new DAppExecutionModeTransitionCoordinator(
      modes,
      {
        count: async () => {
          releaseCount()
          await countBlocked
          return 1
        },
        cancel: async () => 1
      },
      async () => {},
      gate
    )
    const token = gate.capture(mainnetAccount)
    const transition = transitions.set(mainnetAccount, 'private', {
      confirmPrivateSetup: true
    })
    await countStarted

    let requestReleased = false
    const waitingRequest = gate.waitForStable(token).then(() => {
      requestReleased = true
    })
    await Promise.resolve()
    expect(requestReleased).toBe(false)

    allowCount()
    await expect(transition).rejects.toBeInstanceOf(DAppExecutionModeConfirmationRequiredError)
    await waitingRequest
    expect(requestReleased).toBe(true)
  })

  test('does not block a request captured for another Account', async () => {
    const gate = new DAppExecutionModeRequestGate()
    let releaseTransition
    const transitionBlocked = new Promise(resolve => {
      releaseTransition = resolve
    })
    let transitionStarted
    const started = new Promise(resolve => {
      transitionStarted = resolve
    })
    const transition = gate.runTransition(mainnetAccount, async markModeChanged => {
      transitionStarted()
      await transitionBlocked
      markModeChanged()
    })
    await started

    const otherToken = gate.capture({ ...mainnetAccount, accountId: 'account-2' })
    await expect(gate.waitForStable(otherToken)).resolves.toBeUndefined()

    releaseTransition()
    await transition
  })
})

test.describe('Incognito setup eligibility', () => {
  function setupAccount({ walletSource, accountIndex = 0, chainIds }) {
    return {
      accountIndex,
      walletSource,
      networks: chainIds.map(chainId => ({ chainId }))
    }
  }

  test('accepts an account with any current Incognito chain', () => {
    const software = { kind: 'software' }
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({ walletSource: software, chainIds: ['eip155:1'] })
      )
    ).toBe(true)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({ walletSource: software, chainIds: ['near:mainnet'] })
      )
    ).toBe(true)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({ walletSource: software, chainIds: ['eip155:1', 'near:mainnet'] })
      )
    ).toBe(true)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({
          walletSource: { kind: 'private-key', chainFamily: 'eip155' },
          chainIds: ['eip155:1']
        })
      )
    ).toBe(true)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({
          walletSource: { kind: 'private-key', chainFamily: 'near' },
          chainIds: ['near:mainnet']
        })
      )
    ).toBe(true)
  })

  test('rejects accounts that cannot open an Incognito chain', () => {
    expect(accountCanCompleteIncognitoSetup(null)).toBe(false)
    expect(accountCanCompleteIncognitoSetup(undefined)).toBe(false)
    const software = { kind: 'software' }
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({ walletSource: software, chainIds: ['zcash:main'] })
      )
    ).toBe(false)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({
          walletSource: { kind: 'hardware' },
          chainIds: ['eip155:1', 'near:mainnet']
        })
      )
    ).toBe(false)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({
          walletSource: { kind: 'private-key', chainFamily: 'near' },
          accountIndex: 1,
          chainIds: ['near:mainnet']
        })
      )
    ).toBe(false)
    expect(
      accountCanCompleteIncognitoSetup(
        setupAccount({
          walletSource: { kind: 'private-key', chainFamily: 'near' },
          chainIds: ['eip155:1']
        })
      )
    ).toBe(false)
  })
})

const INCOGNITO_ADDRESS = '0xabcdef1111111111111111111111111111111111'
const OTHER_INCOGNITO_ADDRESS = '0x2222222222222222222222222222222222222222'

function retentionRepository(initial) {
  let value = initial
  let writes = 0
  return {
    port: {
      async read() {
        return structuredClone(value)
      },
      async write(next) {
        writes += 1
        await Promise.resolve()
        value = structuredClone(next)
      },
      async clear() {
        writes += 1
        await Promise.resolve()
        value = undefined
      }
    },
    value: () => value,
    writes: () => writes
  }
}

test.describe('Incognito setup retention', () => {
  test('stores a public-address digest when Incognito setup completes', async () => {
    const state = retentionRepository(undefined)
    const retention = new IncognitoSetupRetention(state.port)

    await retention.remember('mainnet', [INCOGNITO_ADDRESS])
    await retention.remember('mainnet', [INCOGNITO_ADDRESS.toUpperCase().replace('0X', '0x')])

    const stored = state.value()
    expect(stored.schemaVersion).toBe(1)
    expect(stored.fingerprints).toHaveLength(1)
    expect(stored.fingerprints[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(stored)).not.toContain('0x')
    expect(state.writes()).toBe(1)
    await expect(retention.matches('mainnet', [INCOGNITO_ADDRESS])).resolves.toBe(true)
  })

  test('keeps the fingerprint after account removal and restores it on reimport', async () => {
    const modes = repository(undefined)
    const retained = retentionRepository(undefined)
    const coordinator = new DAppExecutionModeCoordinator(modes.port, {
      isAvailable: async () => true
    })
    const retention = new IncognitoSetupRetention(retained.port)
    const importedAccount = { ...mainnetAccount, keyDomainId: 'wallet-2', accountId: 'account-2' }

    await coordinator.completePrivateSetup(mainnetAccount)
    await retention.remember('mainnet', [INCOGNITO_ADDRESS])
    await coordinator.removeAccount(mainnetAccount.keyDomainId, mainnetAccount.accountId)

    await expect(coordinator.readPrivateSetup(mainnetAccount)).resolves.toBe(false)
    await expect(retention.matches('mainnet', [INCOGNITO_ADDRESS])).resolves.toBe(true)
    await expect(
      restoreRetainedIncognitoSetup({
        scope: importedAccount,
        addresses: [INCOGNITO_ADDRESS],
        retention,
        completePrivateSetup: scope => coordinator.completePrivateSetup(scope)
      })
    ).resolves.toBe(true)
    await expect(coordinator.readPrivateSetup(importedAccount)).resolves.toBe(true)
    expect(retained.value().fingerprints).toHaveLength(1)
  })

  test('does not restore a different key or the other network', async () => {
    const modes = repository(undefined)
    const retention = new IncognitoSetupRetention(retentionRepository(undefined).port)
    const coordinator = new DAppExecutionModeCoordinator(modes.port, {
      isAvailable: async () => true
    })
    await retention.remember('mainnet', [INCOGNITO_ADDRESS])

    await expect(retention.matches('testnet', [INCOGNITO_ADDRESS])).resolves.toBe(false)
    await expect(
      restoreRetainedIncognitoSetup({
        scope: { ...mainnetAccount, network: 'testnet' },
        addresses: [INCOGNITO_ADDRESS],
        retention,
        completePrivateSetup: scope => coordinator.completePrivateSetup(scope)
      })
    ).resolves.toBe(false)
    await expect(
      restoreRetainedIncognitoSetup({
        scope: mainnetAccount,
        addresses: [OTHER_INCOGNITO_ADDRESS],
        retention,
        completePrivateSetup: scope => coordinator.completePrivateSetup(scope)
      })
    ).resolves.toBe(false)
    await expect(coordinator.readPrivateSetup(mainnetAccount)).resolves.toBe(false)
  })

  test('drops fingerprints on full reset and ignores malformed retention', async () => {
    const state = retentionRepository({
      schemaVersion: 1,
      fingerprints: ['not-a-fingerprint']
    })
    const retention = new IncognitoSetupRetention(state.port)

    await expect(retention.matches('mainnet', [INCOGNITO_ADDRESS])).resolves.toBe(false)
    expect(decodePersistedIncognitoSetupRetention(state.value())).toEqual({
      schemaVersion: 1,
      fingerprints: []
    })

    await retention.remember('mainnet', [INCOGNITO_ADDRESS])
    await retention.clear()
    expect(state.value()).toBeUndefined()
    await expect(retention.matches('mainnet', [INCOGNITO_ADDRESS])).resolves.toBe(false)
  })
})
