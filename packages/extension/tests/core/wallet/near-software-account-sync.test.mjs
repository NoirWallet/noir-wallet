import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveSoftwareNearAccount } from '../../../src/background/wallet/credentials/software-ed25519-metadata.ts'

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
