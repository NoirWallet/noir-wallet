import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId
} from '../../../src/core/chains/registry/index.ts'
import { executionCapabilities } from '../../../src/core/accounts/execution-identity.ts'
import { resolveChainAccount } from '../../../src/core/chains/registry/account.ts'
import { createZcashCommands } from '../../../src/background/chains/zcash/account-commands.ts'
import { registerBalanceReaders } from '../../../src/infrastructure/chains/readers.ts'

const network = 'mainnet'
const product = createInitialProductChainRegistry(network)
const chains = createAddressGatedChainRegistry(product, ['chain.zcash', 'chain.evm', 'chain.near'])
const activeAccount = { keyDomainId: 'wallet:1', accountId: 'account:1' }
const pointer = { generationId: 'generation:1', sourceFingerprint: 'a'.repeat(64) }

test('optional families cannot cross release flags, private key namespaces or the Zcash BIP-122 boundary', () => {
  for (const mode of ['mainnet', 'testnet']) {
    const catalog = createInitialProductChainRegistry(mode)
    for (const extra of [[], ['bitcoin'], ['solana'], ['bitcoin', 'solana']]) {
      const enabled = ['evm', 'near', 'zcash', ...extra]
      const registry = createAddressGatedChainRegistry(
        catalog,
        enabled.map(family => `chain.${family}`)
      )
      assert.deepEqual(new Set(registry.list().map(chain => chain.family)), new Set(enabled))
      for (const chain of catalog.list()) {
        for (const [chainFamily, owner] of [
          ['bip122', 'bitcoin'],
          ['solana', 'solana']
        ]) {
          const account = {
            ...activeAccount,
            network: mode,
            chainId: chain.id,
            enabled: true,
            accountIndex: 0,
            source: { kind: 'private-key', chainFamily }
          }
          const capabilities = resolveChainAccount(registry, account, chain.family)
          assert.equal(Boolean(capabilities), enabled.includes(owner) && owner === chain.family)
          const execution = { walletSource: account.source, accountIndex: account.accountIndex }
          assert.equal(
            executionCapabilities(execution, chain, 'main', mode, false).transaction,
            owner === chain.family
          )
          const otherNetwork = mode === 'mainnet' ? 'testnet' : 'mainnet'
          assert.equal(
            executionCapabilities(execution, chain, 'main', otherNetwork, false).transaction,
            false
          )
          assert.equal(
            resolveChainAccount(registry, { ...account, enabled: false }, chain.family),
            undefined
          )
        }
      }
    }
  }
})

function commands({ source = { kind: 'software' }, enabled = true, registry = chains } = {}) {
  const snapshot = {
    manifest: { ...pointer, status: 'verified', activeAccount },
    accounts: [
      { id: activeAccount.accountId, keyDomainId: activeAccount.keyDomainId, accountIndex: 0 }
    ],
    keyDomains: [{ id: activeAccount.keyDomainId, source }]
  }
  return createZcashCommands({
    network,
    chains: registry,
    repository: { getActivePointer: async () => pointer, getSnapshot: async () => snapshot },
    isNetworkEnabled: async scope => {
      assert.deepEqual(scope, { ...activeAccount, network, chainId: getZcashChainId(network) })
      return enabled
    }
  })
}

test('Zcash commands reject disabled chains and unsupported keys before preparation or scheduling', async () => {
  const unexpected = () => assert.fail('Unauthorized operation reached the wallet')
  for (const options of [
    { enabled: false },
    { registry: createAddressGatedChainRegistry(product, ['chain.evm']) },
    { source: { kind: 'private-key', chainFamily: 'eip155' } }
  ]) {
    const wallet = commands(options)
    await assert.rejects(
      wallet.rotate('wallet:1', 'account:1', async () => {}, {
        prepare: unexpected,
        rotate: unexpected
      }),
      /unavailable/
    )
    await assert.rejects(
      wallet.resync({
        recovery: {
          walletId: 'wallet:1',
          accountId: 'account:1',
          network,
          assertCurrent: async () => {}
        },
        birthdayHeight: 100,
        schedule: unexpected,
        resync: unexpected
      }),
      /unavailable/
    )
  }
})

test('rotation and resync bind the operation to the active account and recovery network', async () => {
  const wallet = commands()
  const rotation = { prepare: async () => {}, rotate: async (...ids) => ids }
  const assertActive = async () => {}
  await assert.rejects(
    wallet.rotate('wallet:1', 'account:2', assertActive, rotation),
    /account changed/
  )
  assert.deepEqual(await wallet.rotate('wallet:1', 'account:1', assertActive, rotation), [
    'wallet:1',
    'account:1'
  ])
  const recovery = {
    walletId: 'wallet:1',
    accountId: 'account:1',
    network,
    assertCurrent: async () => {}
  }
  const request = {
    recovery,
    birthdayHeight: 100,
    schedule: async (id, run) => {
      assert.equal(id, recovery.walletId)
      await run()
    },
    resync: async (scope, height) => {
      assert.equal(scope, recovery)
      assert.equal(height, 100)
    }
  }
  await assert.rejects(
    wallet.resync({ ...request, recovery: { ...recovery, network: 'testnet' } }),
    /scope/
  )
  await assert.rejects(
    wallet.resync({
      ...request,
      schedule: async () => {
        throw new Error('Sync is still active')
      },
      resync: () => assert.fail('Cannot reset a wallet while sync is active')
    }),
    /Sync is still active/
  )
  await wallet.resync(request)
})

test('balance reads use only registered sources for the enabled chain and matching network', async () => {
  const registry = createAddressGatedChainRegistry(product, ['chain.bitcoin', 'chain.near'])
  const readers = registerBalanceReaders({
    common: { chains: registry },
    bitcoin: () => ({ portfolio: { readCachedActiveSource: async () => null } }),
    sources: {
      solana: () => assert.fail('Disabled balance source was constructed'),
      near: () => ({ chainId: 'near:testnet', readSource: () => assert.fail('Wrong network') })
    }
  })
  assert.deepEqual(
    readers.map(item => item.chainId),
    [product.list().find(chain => chain.family === 'bitcoin').id]
  )
  assert.equal(await readers[0].reader.readCachedActiveSource(), null)
})

test('family dispatch respects chain identity, account keys and private execution binding', () => {
  const account = {
    ...activeAccount,
    network,
    source: { kind: 'software' },
    accountIndex: 0,
    enabled: true
  }
  for (const family of ['evm', 'near']) {
    const chainId = chains.list().find(chain => chain.family === family).id
    const scope = { ...account, chainId }
    const chain = resolveChainAccount(chains, scope, family)
    const owner = { walletSource: account.source, accountIndex: account.accountIndex }
    assert.equal(executionCapabilities(owner, chain, 'private', network, false).transaction, false)
    assert.equal(executionCapabilities(owner, chain, 'private', network, true).transaction, true)
    assert.equal(resolveChainAccount(chains, scope, 'zcash'), undefined)
    assert.equal(resolveChainAccount(chains, { ...scope, network: 'testnet' }, family), undefined)
  }
})
