import { test } from 'node:test'
import { expect } from '@playwright/test'

import { BackgroundNearTransferController } from '../../../../src/background/near-transfer-controller.ts'

const chainId = 'near:testnet'
const signerId = '00'.repeat(32)
const publicKey = `ed25519:${'1'.repeat(32)}`
const recipient = 'alice.testnet'
const chainAccount = Object.freeze({
  id: 'chain-account:near:active',
  scope: { keyDomainId: 'key-domain:active', accountId: 'account:active', chainId },
  derivation: { scheme: 'slip10', path: "m/44'/397'/3'" },
  identity: { kind: 'account-identifier', value: signerId },
  createdAt: 1
})
const activeContext = Object.freeze({
  chainAccount,
  accountIndex: 3,
  publicKey,
  keyDomainSource: { kind: 'software', mnemonicWordCount: 24 }
})

function setup(context = activeContext) {
  const calls = []
  const signing = Object.freeze({
    commandId: 'signing-command:near:review',
    chainId,
    operation: 'transaction',
    summary: { schema: 'near.transaction.v1' },
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    execution: { kind: 'internal' },
    expiresAt: 5_000
  })
  const prepared = Object.freeze({
    graph: { root: { id: 'transaction:near:prepared' } },
    signing,
    debit: { maximumFeeRaw: '10', storageReserveRaw: '20' }
  })
  const orchestrator = {
    prepare: async input => (calls.push(['prepare', input]), prepared),
    getPendingApproval: async input => (calls.push(['get-pending', input]), prepared),
    approve: async input => (calls.push(['approve', input]), { status: 'broadcast', graph: {} }),
    reject: async input => (calls.push(['reject', input]), { root: { status: 'failed' } }),
    resumeBroadcast: async input => (
      calls.push(['resume', input]),
      { status: 'signed-pending-broadcast', graph: {} }
    )
  }
  return {
    calls,
    controller: new BackgroundNearTransferController({
      orchestrator,
      loadActiveContext: async () => context
    })
  }
}

test('binds a strict native transfer intent to the active NEAR account index', async () => {
  const { calls, controller } = setup()
  const intent = {
    assetId: `${chainId}/slip44:397`,
    recipient,
    amountRaw: '1000000000000000000000'
  }
  await expect(controller.prepare(intent)).resolves.toMatchObject({
    graph: { root: { id: 'transaction:near:prepared' } },
    debit: { maximumFeeRaw: '10', storageReserveRaw: '20' },
    review: { chainId, operation: 'transaction' }
  })
  expect(calls).toEqual([
    [
      'prepare',
      {
        chainAccount,
        accountIndex: 3,
        publicKey,
        receiverId: recipient,
        depositYocto: '1000000000000000000000'
      }
    ]
  ])
  await expect(controller.prepare({ ...intent, memo: 'forged' })).rejects.toThrow(/invalid/i)
  await expect(controller.prepare({ ...intent, amountRaw: '0' })).rejects.toThrow(/invalid/i)
  expect(calls).toHaveLength(1)
})

test('rechecks dApp authorization inside the serialized NEAR approval boundary', async () => {
  const { calls, controller } = setup()
  await expect(
    controller.approveForDApp('transaction:near:prepared', 'a'.repeat(64), async context => {
      expect(context).toBe(activeContext)
      throw new Error('authorization revoked')
    })
  ).rejects.toThrow('authorization revoked')
  expect(calls).toEqual([])
})

const mainnetChainId = 'near:mainnet'
const peaAccountId = 'cd'.repeat(32)
const mainnetRecipient = 'bob.near'
const mainnetAccount = Object.freeze({
  ...chainAccount,
  scope: { ...chainAccount.scope, chainId: mainnetChainId }
})
const mainnetContext = Object.freeze({
  ...activeContext,
  chainAccount: mainnetAccount
})

function withBuildChannel(channel, run) {
  const previous = globalThis.__BUILD_CHANNEL__
  globalThis.__BUILD_CHANNEL__ = channel
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete globalThis.__BUILD_CHANNEL__
      else globalThis.__BUILD_CHANNEL__ = previous
    })
}

function setupIncognito(context = mainnetContext, pea = peaAccountId) {
  const harness = setup(context)
  harness.controller = new BackgroundNearTransferController({
    orchestrator: {
      prepare: async input => (
        harness.calls.push(['prepare', input]),
        {
          graph: { root: { id: 'transaction:near:prepared' } },
          signing: {
            commandId: 'signing-command:near:review',
            chainId: context.chainAccount.scope.chainId,
            operation: 'transaction',
            summary: { schema: 'near.transaction.v1' },
            payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
            execution: { kind: 'internal' },
            expiresAt: 5_000
          },
          debit: { maximumFeeRaw: '10', storageReserveRaw: '20' }
        }
      ),
      getPendingApproval: async () => null,
      approve: async () => ({ status: 'broadcast', graph: {} }),
      reject: async () => ({ root: { status: 'failed' } }),
      resumeBroadcast: async () => ({ status: 'signed-pending-broadcast', graph: {} })
    },
    loadActiveContext: async () => context,
    deriveNearPea: async () => ({ address: pea })
  })
  return harness
}

test('binds a development Incognito direct transfer to the derived PEA', async () => {
  await withBuildChannel('development', async () => {
    const { calls, controller } = setupIncognito()
    const intent = {
      kind: 'near-incognito-direct-transfer',
      assetId: `${mainnetChainId}/slip44:397`,
      recipient: mainnetRecipient,
      amountRaw: '1000000000000000000000'
    }
    await expect(controller.prepare(intent)).resolves.toMatchObject({
      graph: { root: { id: 'transaction:near:prepared' } }
    })
    expect(calls).toEqual([
      [
        'prepare',
        {
          chainAccount: mainnetAccount,
          accountIndex: 3,
          publicKey,
          receiverId: mainnetRecipient,
          depositYocto: '1000000000000000000000',
          signerId: peaAccountId,
          signingKind: 'pea-near-transaction'
        }
      ]
    ])
    await expect(controller.prepare({ ...intent, memo: 'forged' })).rejects.toThrow(/invalid/i)
  })
})

test('rejects Incognito direct transfers outside development or PEA signing', async () => {
  const intent = {
    kind: 'near-incognito-direct-transfer',
    assetId: `${mainnetChainId}/slip44:397`,
    recipient: mainnetRecipient,
    amountRaw: '1'
  }
  await withBuildChannel('production', async () => {
    const production = setupIncognito()
    await expect(production.controller.prepare(intent)).rejects.toThrow(/could not be prepared/i)
    expect(production.calls).toEqual([])
  })
  await withBuildChannel('development', async () => {
    const token = setupIncognito()
    await expect(
      token.controller.prepare({
        ...intent,
        assetId: `${mainnetChainId}/nep141:wrap.near`
      })
    ).rejects.toThrow(/active network/i)
    expect(token.calls).toEqual([])

    const missingPea = setupIncognito(mainnetContext, mainnetAccount.identity.value)
    await expect(missingPea.controller.prepare(intent)).rejects.toThrow(
      /no Incognito NEAR address/i
    )
    expect(missingPea.calls).toEqual([])

    const imported = setupIncognito({
      ...mainnetContext,
      accountIndex: 1,
      keyDomainSource: { kind: 'private-key', chainFamily: 'near', accountIndex: 1 }
    })
    await expect(imported.controller.prepare(intent)).rejects.toThrow(/cannot sign/i)
    expect(imported.calls).toEqual([])
  })
})

test('rejects cross-network assets and unsupported hardware signing', async () => {
  const { calls, controller } = setup()
  await expect(
    controller.prepare({ assetId: 'near:mainnet/slip44:397', recipient, amountRaw: '1' })
  ).rejects.toThrow(/active network/i)
  expect(calls).toEqual([])

  const hardware = setup({
    ...activeContext,
    keyDomainSource: {
      kind: 'hardware',
      vendor: 'keystone',
      firmwareProfile: 'multi-coin',
      capabilities: ['near']
    }
  })
  await expect(
    hardware.controller.prepare({ assetId: `${chainId}/slip44:397`, recipient, amountRaw: '1' })
  ).rejects.toThrow(/cannot sign/i)
  expect(hardware.calls).toEqual([])
})
