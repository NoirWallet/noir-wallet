import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId
} from '../../../src/core/chains/registry/index.ts'
import {
  createChainAdapters,
  createZcashCommands
} from '../../../src/infrastructure/chains/chain-adapters.ts'

const network = 'mainnet'
const product = createInitialProductChainRegistry(network)
const chains = createAddressGatedChainRegistry(product, ['chain.zcash', 'chain.evm', 'chain.near'])
const activeAccount = { keyDomainId: 'wallet:1', accountId: 'account:1' }
const pointer = { generationId: 'generation:1', sourceFingerprint: 'a'.repeat(64) }

function commands({ source = { kind: 'software' }, enabled = true, registry = chains } = {}) {
  const snapshot = {
    manifest: { ...pointer, status: 'verified', activeAccount },
    accounts: [{ id: activeAccount.accountId, keyDomainId: activeAccount.keyDomainId, accountIndex: 0 }],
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
      wallet.rotate('wallet:1', 'account:1', async () => {}, { prepare: unexpected, rotate: unexpected }),
      /unavailable/
    )
    await assert.rejects(wallet.resync({
      recovery: { walletId: 'wallet:1', accountId: 'account:1', network, assertCurrent: async () => {} },
      birthdayHeight: 100,
      schedule: unexpected,
      resync: unexpected
    }), /unavailable/)
  }
})

test('rotation and resync bind the operation to the active account and recovery network', async () => {
  const wallet = commands()
  const rotation = { prepare: async () => {}, rotate: async (...ids) => ids }
  const assertActive = async () => {}
  await assert.rejects(wallet.rotate('wallet:1', 'account:2', assertActive, rotation), /account changed/)
  assert.deepEqual(await wallet.rotate('wallet:1', 'account:1', assertActive, rotation), ['wallet:1', 'account:1'])
  const recovery = { walletId: 'wallet:1', accountId: 'account:1', network, assertCurrent: async () => {} }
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
  await assert.rejects(wallet.resync({ ...request, recovery: { ...recovery, network: 'testnet' } }), /scope/)
  await assert.rejects(
    wallet.resync({
      ...request,
      schedule: async () => { throw new Error('Sync is still active') },
      resync: () => assert.fail('Cannot reset a wallet while sync is active')
    }),
    /Sync is still active/
  )
  await wallet.resync(request)
})

test('family dispatch respects chain identity, account keys and private execution binding', () => {
  const registry = createChainAdapters(network, chains)
  const account = { ...activeAccount, network, source: { kind: 'software' }, accountIndex: 0, enabled: true }
  for (const family of ['evm', 'near']) {
    const chainId = chains.list().find(chain => chain.family === family).id
    const scope = { ...account, chainId }
    assert.equal(registry.capabilities(scope, family).balance, true)
    assert.equal(registry.capabilities(scope, family, 'private', false).execution.transaction, false)
    assert.equal(registry.capabilities(scope, family, 'private', true).execution.transaction, true)
    assert.equal(registry.capabilities(scope, 'zcash'), undefined)
    assert.equal(registry.capabilities({ ...scope, network: 'testnet' }, family), undefined)
  }
})
