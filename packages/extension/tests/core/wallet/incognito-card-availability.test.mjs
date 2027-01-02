import { test } from 'node:test'
import { expect } from '@playwright/test'
import { AccountNetworksCoordinator } from '../../../src/background/account/account-networks.ts'
import { testDevice } from '../hardware/test-device.mjs'

import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '../../../src/services/account/account-networks-client.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import {
  canSetupEvmPrivateAccount,
  getEvmExecutionCapabilities
} from '../../../src/core/chains/evm/execution-capability.ts'
const registry = createInitialProductChainRegistry('mainnet')
const canCompleteIncognitoSetup = value => getIncognito(value, 'mainnet').canSetup

function account({ walletSource, accountIndex = 0, chainIds }) {
  return {
    accountIndex,
    walletSource,
    networks: chainIds.map(id => ({ chain: registry.get(id), addresses: [] }))
  }
}

test('allows Incognito setup for EVM and NEAR index-0 private keys', () => {
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'eip155' },
        chainIds: ['eip155:1']
      })
    )
  ).toBe(true)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'near' },
        chainIds: ['near:mainnet']
      })
    )
  ).toBe(true)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'software' },
        chainIds: ['eip155:1']
      })
    )
  ).toBe(true)
})

test('allows NEAR-only software setup without suggesting another family', () => {
  const nearOnly = account({ walletSource: { kind: 'software' }, chainIds: ['near:mainnet'] })
  const projection = getIncognito(nearOnly, 'mainnet')
  expect(projection.canSetup).toBe(true)
  expect(projection.addFamily).toBeUndefined()
})

test('rejects later NEAR key indexes and missing accounts', () => {
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'near' },
        accountIndex: 1,
        chainIds: ['near:mainnet']
      })
    )
  ).toBe(false)
  expect(canCompleteIncognitoSetup(null)).toBe(false)
  expect(canCompleteIncognitoSetup(undefined)).toBe(false)
})

test('continues device setup only for missing families after a partial confirmation', context => {
  const previous = globalThis.__BUILD_CHANNEL__
  context.after(() => {
    globalThis.__BUILD_CHANNEL__ = previous
  })
  globalThis.__BUILD_CHANNEL__ = 'development'
  const coordinator = new AccountNetworksCoordinator({ chains: registry })
  const projected = {
    walletSource: { kind: 'hardware', hardware: testDevice },
    accountIndex: 0,
    networks: [
      { chainId: 'near:mainnet' },
      { chainId: 'eip155:1' },
      { chainId: 'bip122:unavailable' }
    ]
  }
  const targets = () =>
    [...coordinator.bindingTargets(projected)]
      .filter(([, ids]) => ids.size)
      .map(([family]) => family)
  expect(targets().sort()).toEqual(['evm', 'near'])
  projected.networks[1].privateExecutionAddress = `0x${'ab'.repeat(20)}`
  expect(targets()).toEqual(['near'])
  projected.networks[0].privateExecutionAddress = 'cd'.repeat(32)
  expect(targets()).toEqual([])
  expect(coordinator.bindingTargets(projected).size).toBe(2)
})

test('offers only missing supported hardware bindings on every build channel', () => {
  const previous = globalThis.__BUILD_CHANNEL__
  try {
    for (const vendor of ['ledger', 'keystone']) {
      const device = { kind: 'hardware', vendor, capabilities: ['evm', 'near'] }
      const projected = account({
        walletSource: { kind: 'hardware', hardware: device },
        chainIds: ['eip155:1', 'near:mainnet']
      })
      projected.active = true
      const [evm, near] = projected.networks
      evm.addresses = [{ value: `0x${'a'.repeat(40)}`, preferredForReceive: true }]
      near.privateExecutionAddress = 'ab'.repeat(32)
      globalThis.__BUILD_CHANNEL__ = 'development'
      const boundNear = vendor === 'ledger' ? [near] : []
      expect(getIncognito(projected, 'mainnet')).toMatchObject({
        canSetup: true,
        canExtend: vendor === 'ledger',
        requiresBinding: true,
        networks: boundNear,
        transferNetworks: []
      })
      expect(
        getNetworkExecutionCapabilities(projected, evm.chain.id, 'private', 'mainnet').transaction
      ).toBe(false)
      expect(canSetupEvmPrivateAccount(device, 'testnet')).toBe(false)
      expect(
        getEvmExecutionCapabilities(device, { mode: 'private', network: 'testnet', bound: true })
          .transaction
      ).toBe(false)
      evm.privateExecutionAddress = `0x${'A'.repeat(40)}`
      expect(getIncognito(projected, 'mainnet').networks).toEqual(boundNear)
      evm.privateExecutionAddress = `0x${'b'.repeat(40)}`
      expect(getIncognito(projected, 'mainnet').canExtend).toBe(false)
      expect(getIncognito(projected, 'mainnet').transactionNetworks).toEqual([evm, ...boundNear])
      const enabled = getNetworkExecutionCapabilities(projected, evm.chain.id, 'private', 'mainnet')
      expect(enabled).toEqual({
        transaction: true,
        personalSign: true,
        typedData: true,
        dapp: true,
        approval: true,
        combinedApproval: false
      })
      expect(
        getEvmExecutionCapabilities(device, { mode: 'private', network: 'mainnet', bound: true })
      ).toEqual(enabled)
      for (const channel of ['beta', 'production']) {
        globalThis.__BUILD_CHANNEL__ = channel
        const retained = getIncognito(projected, 'mainnet')
        expect(retained.canSetup).toBe(true)
        expect(canSetupEvmPrivateAccount(device, 'mainnet')).toBe(true)
        expect(canSetupEvmPrivateAccount(device, 'testnet')).toBe(false)
        expect(retained.networks).toEqual([evm, ...boundNear])
        expect(retained.requiresBinding).toBe(true)
        expect(retained.transferNetworks).toEqual([evm])
        expect(retained.transactionNetworks).toEqual([evm, ...boundNear])
        expect(
          getNetworkExecutionCapabilities(projected, evm.chain.id, 'main', 'mainnet')
        ).toMatchObject({
          transaction: true,
          personalSign: true,
          typedData: vendor === 'ledger',
          approval: vendor === 'ledger'
        })
        expect(
          getNetworkExecutionCapabilities(projected, evm.chain.id, 'private', 'mainnet')
        ).toEqual({
          transaction: true,
          personalSign: true,
          typedData: vendor === 'ledger',
          dapp: vendor === 'ledger',
          approval: vendor === 'ledger',
          combinedApproval: false
        })
        expect(
          getEvmExecutionCapabilities(device, { mode: 'private', network: 'mainnet', bound: true })
        ).toEqual({
          transaction: true,
          personalSign: true,
          typedData: vendor === 'ledger',
          dapp: vendor === 'ledger',
          approval: vendor === 'ledger',
          combinedApproval: false
        })
      }
    }
  } finally {
    if (previous === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = previous
  }
})

test('selects only the bound identity without disabling unrelated Public networks', () => {
  const mixed = account({
    walletSource: { kind: 'software' },
    chainIds: ['near:mainnet', 'eip155:1']
  })
  mixed.networks[0].privateExecutionAddress = 'ab'.repeat(32)
  const solana = registry.list().find(chain => chain.family === 'solana')
  mixed.networks.push({ chain: solana, addresses: [] })
  const projection = getIncognito(mixed, 'mainnet')
  expect(projection.transactionNetworks.map(entry => entry.chain.id)).toEqual(['near:mainnet'])
  expect(getNetworkExecutionCapabilities(mixed, solana.id, 'main', 'mainnet').transaction).toBe(
    true
  )
  expect(getNetworkExecutionCapabilities(mixed, solana.id, 'private', 'mainnet').transaction).toBe(
    false
  )
  expect(getNetworkExecutionCapabilities(mixed, 'eip155:1', 'private', 'mainnet').transaction).toBe(
    false
  )
  expect(getIncognito(mixed, 'testnet').available).toBe(false)
})
