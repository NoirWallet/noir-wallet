import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MultichainCommandClient } from '../../../src/infrastructure/keyring/multichain/command-client.ts'
import { credentialSession } from '../../../src/background/wallet/credential-session.ts'
import {
  deriveSoftwareEd25519NetworkMetadata,
  resolveSoftwareNearAccount
} from '../../../src/background/wallet/software-ed25519-metadata.ts'

const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const implicitAccountId = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
const chainId = 'near:mainnet'

function derivedAccount() {
  return Object.freeze({
    chainId,
    address: implicitAccountId,
    publicKey,
    derivationPath: "m/44'/397'/0'"
  })
}

function response(accountIds) {
  return new Response(
    JSON.stringify({
      account_ids: accountIds,
      public_key: publicKey
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

function rpc() {
  return {
    getAccount: async accountId => ({
      accountId,
      amountRaw: '10',
      lockedRaw: '0',
      storageUsage: 0,
      codeHash: '1'.repeat(32),
      blockHash: '1'.repeat(32),
      blockHeight: 1
    }),
    getAccessKey: async accountId => ({
      accountId,
      publicKey,
      nonce: '1',
      permission: { kind: 'full-access' },
      blockHash: '1'.repeat(32),
      blockHeight: 1
    })
  }
}

async function resolveAll(accounts) {
  const calls = []
  const resolved = []
  for (const account of accounts) {
    resolved.push(
      await resolveSoftwareNearAccount({
        network: 'mainnet',
        chainId,
        presence: account.presence,
        derived: derivedAccount(),
        pin: account.pin,
        fetchImpl: async url => {
          calls.push(String(url))
          return response(['funded.near', implicitAccountId])
        },
        rpc: rpc()
      })
    )
  }
  return { calls, resolved }
}

test('adding software wallet N calls FastNEAR once', async () => {
  const { calls, resolved } = await resolveAll([
    { presence: 'current', pin: null },
    { presence: 'current', pin: null },
    { presence: 'current', pin: { address: 'bob.near', implicitAddress: implicitAccountId } },
    { presence: 'other-network', pin: null },
    { presence: 'new', pin: null }
  ])

  assert.equal(calls.length, 1)
  assert.equal(calls[0], `https://api.fastnear.com/v0/public_key/${encodeURIComponent(publicKey)}`)
  assert.equal(resolved[0], undefined)
  assert.equal(resolved[1], undefined)
  assert.equal(resolved[2].address, 'bob.near')
  assert.equal(resolved[2].implicitAddress, implicitAccountId)
  assert.equal(resolved[3].address, implicitAccountId)
  assert.equal(resolved[3].namedAccountDiscovery, 'unavailable')
  assert.equal(resolved[4].address, 'funded.near')
  assert.equal(resolved[4].implicitAddress, implicitAccountId)
})

test('a new pinned NEAR account does not call FastNEAR', async () => {
  const { calls, resolved } = await resolveAll([
    { presence: 'new', pin: { address: 'carol.near', implicitAddress: implicitAccountId } }
  ])
  assert.equal(calls.length, 0)
  assert.equal(resolved[0].address, 'carol.near')
  assert.equal(resolved[0].implicitAddress, implicitAccountId)
  assert.deepEqual(resolved[0].accountIds, ['carol.near', implicitAccountId])
})

test('a failed Solana derivation waits for the NEAR derivation before closing the client', async ({
  mock
}) => {
  let nearFinished = false
  const binding = mock.method(credentialSession, 'getCredentialBinding', async () => ({
    kind: 'credential',
    keyDomainId: 'wallet-1'
  }))
  const clients = new Set()
  mock.method(MultichainCommandClient.prototype, 'execute', async function (request) {
    clients.add(this)
    if (request.payload.family === 'solana') {
      assert.equal(nearFinished, false)
      throw new Error('solana failed')
    }
    assert.equal(request.payload.family, 'near')
    await new Promise(resolve => setImmediate(resolve))
    nearFinished = true
    return derivedAccount()
  })
  const destroy = mock.method(MultichainCommandClient.prototype, 'destroy', async function () {
    assert.equal(nearFinished, true)
    assert.ok(clients.has(this))
  })

  await assert.rejects(
    deriveSoftwareEd25519NetworkMetadata({
      keyDomainId: 'wallet-1',
      accountIndex: 0,
      network: 'mainnet',
      publicFamilies: ['solana'],
      nearEnabled: true
    }),
    /solana failed/
  )
  assert.equal(nearFinished, true)
  assert.equal(destroy.mock.callCount(), 1)
  assert.equal(clients.size, 1)
  assert.equal(binding.mock.callCount(), 1)
})
