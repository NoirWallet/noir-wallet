import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { base58 } from '@scure/base'

import {
  mlDsa65PublicKeyHash,
  nearPublicKeyFromImplicitAccountId,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/index.ts'
import { discoverNearAccountCandidates } from '../../../../src/infrastructure/chains/near/discovery/index.ts'

const FULL_ACCESS = { kind: 'full-access' }
const FUNCTION_CALL = {
  kind: 'function-call',
  allowanceRaw: null,
  receiverId: 'app.near',
  methodNames: []
}

function ed25519(byte) {
  const implicitAccountId = byte.toString(16).padStart(2, '0').repeat(32)
  return {
    implicitAccountId,
    publicKey: nearPublicKeyFromImplicitAccountId(implicitAccountId)
  }
}

function mlDsa(fill) {
  const bytes = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(fill)
  return {
    publicKey: `ml-dsa-65:${base58.encode(bytes)}`,
    hash: mlDsa65PublicKeyHash(bytes)
  }
}

function chainAccounts(rows) {
  return new Map(
    rows.map(row => [
      row.accountId,
      {
        amountRaw: row.amountRaw ?? '0',
        lockedRaw: row.lockedRaw ?? '7',
        keys: new Map(row.keys ?? [])
      }
    ])
  )
}

function fastNearEcho(publicKey) {
  if (!publicKey.startsWith('ml-dsa-65:')) return publicKey
  return mlDsa65PublicKeyHash(base58.decode(publicKey.slice('ml-dsa-65:'.length)))
}

function fakeNear({ accountsByKey, chain = chainAccounts([]) }) {
  const urls = []
  const accessKeyCalls = []
  return {
    urls,
    accessKeyCalls,
    fetchImpl: async url => {
      const publicKey = decodeURIComponent(String(url).split('/v0/public_key/')[1])
      urls.push(String(url))
      const accountIds = accountsByKey.get(publicKey)
      if (!accountIds) throw new Error('Unexpected FastNEAR public key')
      return new Response(
        JSON.stringify({ account_ids: accountIds, public_key: fastNearEcho(publicKey) }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }
      )
    },
    rpc: {
      getAccount: async accountId => {
        const row = chain.get(accountId)
        if (!row) return null
        return {
          accountId,
          amountRaw: row.amountRaw,
          lockedRaw: row.lockedRaw,
          storageUsage: 0,
          codeHash: '1'.repeat(32),
          blockHash: '1'.repeat(32),
          blockHeight: 1
        }
      },
      getAccessKey: async (accountId, publicKey) => {
        accessKeyCalls.push({ accountId, publicKey })
        const permission = chain.get(accountId)?.keys.get(publicKey)
        if (!permission) return null
        return {
          accountId,
          publicKey,
          nonce: '1',
          permission,
          blockHash: '1'.repeat(32),
          blockHeight: 1
        }
      }
    }
  }
}

function discover(input) {
  return discoverNearAccountCandidates({
    network: 'mainnet',
    importedAccountIds: new Set(),
    ...input
  })
}

describe('NEAR account candidate discovery', () => {
  test('mnemonic lists funded named accounts and leaves the implicit account out', async () => {
    const key = ed25519(0x11)
    const near = fakeNear({
      accountsByKey: new Map([
        [key.publicKey, ['empty.testnet', 'funded.testnet', key.implicitAccountId]]
      ]),
      chain: chainAccounts([
        {
          accountId: 'funded.testnet',
          amountRaw: '20',
          keys: [[key.publicKey, FULL_ACCESS]]
        },
        {
          accountId: 'empty.testnet',
          amountRaw: '1',
          keys: [[key.publicKey, FULL_ACCESS]]
        },
        {
          accountId: key.implicitAccountId,
          amountRaw: '100',
          keys: [[key.publicKey, FULL_ACCESS]]
        }
      ])
    })
    const result = await discover({
      network: 'testnet',
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      importedAccountIds: new Set(['funded.testnet']),
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })

    assert.deepEqual(near.urls, [
      `https://test.api.fastnear.com/v0/public_key/${encodeURIComponent(key.publicKey)}`
    ])
    assert.equal(result.truncated, false)
    assert.deepEqual(result.candidates, [
      {
        accountId: 'funded.testnet',
        kind: 'named',
        balanceYocto: '20',
        keySchemes: ['ed25519'],
        fullAccess: true,
        alreadyImported: true
      },
      {
        accountId: 'empty.testnet',
        kind: 'named',
        balanceYocto: '1',
        keySchemes: ['ed25519'],
        fullAccess: true,
        alreadyImported: false
      }
    ])
  })

  test('mnemonic returns no row when the only on-chain account is implicit', async () => {
    const key = ed25519(0x12)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, [key.implicitAccountId]]]),
      chain: chainAccounts([
        {
          accountId: key.implicitAccountId,
          amountRaw: '9',
          keys: [[key.publicKey, FULL_ACCESS]]
        }
      ])
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(result, { candidates: [], truncated: false })
  })

  test('mnemonic keeps another full-access implicit account and drops the derived and function-call rows', async () => {
    const ed = ed25519(0x21)
    const ml = mlDsa(9)
    const fullAccessImplicit = 'a'.repeat(64)
    const mlDsaImplicit = 'b'.repeat(64)
    const functionCallImplicit = 'c'.repeat(64)
    const near = fakeNear({
      accountsByKey: new Map([
        [
          ed.publicKey,
          [ed.implicitAccountId, fullAccessImplicit, functionCallImplicit, 'funded.testnet', 'nope.tg']
        ],
        [ml.publicKey, [mlDsaImplicit]]
      ]),
      chain: chainAccounts([
        {
          accountId: ed.implicitAccountId,
          amountRaw: '100',
          keys: [[ed.publicKey, FULL_ACCESS]]
        },
        {
          accountId: fullAccessImplicit,
          amountRaw: '4',
          keys: [[ed.publicKey, FULL_ACCESS]]
        },
        {
          accountId: mlDsaImplicit,
          amountRaw: '8',
          keys: [[ml.publicKey, FULL_ACCESS]]
        },
        {
          accountId: functionCallImplicit,
          amountRaw: '7',
          keys: [[ed.publicKey, FUNCTION_CALL]]
        },
        {
          accountId: 'funded.testnet',
          amountRaw: '2',
          keys: [[ed.publicKey, FULL_ACCESS]]
        }
      ])
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [ed.publicKey, ml.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.equal(result.truncated, false)
    assert.deepEqual(result.candidates, [
      {
        accountId: 'funded.testnet',
        kind: 'named',
        balanceYocto: '2',
        keySchemes: ['ed25519'],
        fullAccess: true,
        alreadyImported: false
      },
      {
        accountId: mlDsaImplicit,
        kind: 'implicit',
        balanceYocto: '8',
        keySchemes: ['ml-dsa-65'],
        fullAccess: true,
        alreadyImported: false
      },
      {
        accountId: fullAccessImplicit,
        kind: 'implicit',
        balanceYocto: '4',
        keySchemes: ['ed25519'],
        fullAccess: true,
        alreadyImported: false
      }
    ])
    assert.equal(
      result.candidates.some(candidate => candidate.accountId === ed.implicitAccountId),
      false
    )
    assert.equal(
      result.candidates.some(candidate => candidate.accountId === functionCallImplicit),
      false
    )
  })

  test('private-key does not list a different implicit account', async () => {
    const key = ed25519(0x22)
    const other = 'd'.repeat(64)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, [other, 'alice.near']]]),
      chain: chainAccounts([
        { accountId: other, amountRaw: '50', keys: [[key.publicKey, FULL_ACCESS]] },
        { accountId: 'alice.near', amountRaw: '3', keys: [[key.publicKey, FULL_ACCESS]] },
        { accountId: key.implicitAccountId, amountRaw: '1', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['alice.near', key.implicitAccountId]
    )
  })

  test('private-key lists an on-chain implicit account after named accounts', async () => {
    const key = ed25519(0x13)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([
        {
          accountId: 'alice.near',
          amountRaw: '5',
          keys: [[key.publicKey, FULL_ACCESS]]
        },
        {
          accountId: key.implicitAccountId,
          amountRaw: '100',
          keys: [[key.publicKey, FUNCTION_CALL]]
        }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(
      result.candidates.map(candidate => ({
        accountId: candidate.accountId,
        kind: candidate.kind,
        balanceYocto: candidate.balanceYocto,
        fullAccess: candidate.fullAccess,
        keySchemes: candidate.keySchemes
      })),
      [
        {
          accountId: 'alice.near',
          kind: 'named',
          balanceYocto: '5',
          fullAccess: true,
          keySchemes: ['ed25519']
        },
        {
          accountId: key.implicitAccountId,
          kind: 'implicit',
          balanceYocto: '100',
          fullAccess: false,
          keySchemes: ['ed25519']
        }
      ]
    )
    assert.equal(key.implicitAccountId, '13'.repeat(32))
  })

  test('private-key omits a missing implicit account when a named account exists', async () => {
    const key = ed25519(0x14)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([
        { accountId: 'alice.near', amountRaw: '4', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['alice.near']
    )
  })

  for (const flow of ['private-key', 'ledger']) {
    test(`${flow} lists a missing implicit account when no named account exists`, async () => {
      const key = ed25519(flow === 'ledger' ? 0x16 : 0x15)
      const near = fakeNear({
        accountsByKey: new Map([[key.publicKey, []]])
      })
      const result = await discover({
        flow,
        publicKeys: [key.publicKey],
        fetchImpl: near.fetchImpl,
        rpc: near.rpc
      })
      assert.deepEqual(result, {
        candidates: [
          {
            accountId: key.implicitAccountId,
            kind: 'implicit',
            balanceYocto: null,
            keySchemes: ['ed25519'],
            fullAccess: false,
            alreadyImported: false
          }
        ],
        truncated: false
      })
    })
  }

  test('a function-call named account does not count, so private-key lists the implicit account', async () => {
    const key = ed25519(0x17)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['limited.near']]]),
      chain: chainAccounts([
        { accountId: 'limited.near', amountRaw: '8', keys: [[key.publicKey, FUNCTION_CALL]] }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      [key.implicitAccountId]
    )
  })

  test('a named account whose access key snapshot names a different key is not listed', async () => {
    const key = ed25519(0x19)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([{ accountId: 'alice.near', amountRaw: '5', keys: [] }])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: {
        ...near.rpc,
        getAccessKey: async accountId => ({
          accountId,
          publicKey: 'ed25519:not-the-queried-key',
          nonce: '1',
          permission: FULL_ACCESS,
          blockHash: '1'.repeat(32),
          blockHeight: 1
        })
      }
    })
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      [key.implicitAccountId]
    )
  })

  test('an ML-DSA key with no named account returns an empty list', async () => {
    const key = mlDsa(4)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['ab'.repeat(32)]]])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(result, { candidates: [], truncated: false })
    await assert.rejects(
      () =>
        discover({
          flow: 'private-key',
          publicKeys: [key.hash],
          fetchImpl: async () => {
            throw new Error('FastNEAR should not be called for a public key hash')
          },
          rpc: near.rpc
        }),
      /ed25519 or ml-dsa-65/
    )
  })

  test('an ML-DSA named account is checked with the full public key', async () => {
    const key = mlDsa(5)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['staff.alice.near']]]),
      chain: chainAccounts([
        {
          accountId: 'staff.alice.near',
          amountRaw: '12',
          lockedRaw: '9',
          keys: [[key.publicKey, FULL_ACCESS]]
        }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(near.urls, [
      `https://api.fastnear.com/v0/public_key/${encodeURIComponent(key.publicKey)}`
    ])
    assert.equal(near.urls[0].includes(encodeURIComponent(key.hash)), false)
    assert.deepEqual(near.accessKeyCalls, [
      { accountId: 'staff.alice.near', publicKey: key.publicKey }
    ])
    assert.equal(
      near.accessKeyCalls.some(call => call.publicKey === key.hash),
      false
    )
    assert.deepEqual(result.candidates, [
      {
        accountId: 'staff.alice.near',
        kind: 'named',
        balanceYocto: '12',
        keySchemes: ['ml-dsa-65'],
        fullAccess: true,
        alreadyImported: false
      }
    ])
  })

  test('an ML-DSA FastNEAR response with a different hash is rejected', async () => {
    const key = mlDsa(7)
    const rpc = { getAccount: async () => null, getAccessKey: async () => null }
    await assert.rejects(
      () =>
        discover({
          flow: 'mnemonic',
          publicKeys: [key.publicKey],
          fetchImpl: async () =>
            new Response(JSON.stringify({ account_ids: [], public_key: mlDsa(8).hash }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            }),
          rpc
        }),
      /Invalid NEAR account discovery response/
    )
    await assert.rejects(
      () =>
        discover({
          flow: 'mnemonic',
          publicKeys: [key.publicKey],
          fetchImpl: async () =>
            new Response(JSON.stringify({ account_ids: [], public_key: key.publicKey }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            }),
          rpc
        }),
      /Invalid NEAR account discovery response/
    )
  })

  test('the same account found through ed25519 and ML-DSA becomes one candidate', async () => {
    const ed = ed25519(0x1a)
    const ml = mlDsa(6)
    const near = fakeNear({
      accountsByKey: new Map([
        [ed.publicKey, ['alice.near']],
        [ml.publicKey, ['alice.near']]
      ]),
      chain: chainAccounts([
        {
          accountId: 'alice.near',
          amountRaw: '30',
          keys: [
            [ed.publicKey, FULL_ACCESS],
            [ml.publicKey, FUNCTION_CALL]
          ]
        }
      ])
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [ml.publicKey, ed.publicKey, ed.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.equal(near.urls.length, 2)
    assert.deepEqual(
      near.accessKeyCalls.map(call => call.publicKey).sort(),
      [ed.publicKey, ml.publicKey].sort()
    )
    assert.deepEqual(result.candidates, [
      {
        accountId: 'alice.near',
        kind: 'named',
        balanceYocto: '30',
        keySchemes: ['ed25519', 'ml-dsa-65'],
        fullAccess: true,
        alreadyImported: false
      }
    ])
  })

  test('more than 32 FastNEAR account ids keeps the first 32 and marks truncation', async () => {
    const key = ed25519(0x1b)
    const accountIds = Array.from(
      { length: 33 },
      (_, index) => `n${String(index).padStart(2, '0')}.near`
    )
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, accountIds]]),
      chain: chainAccounts(
        accountIds.map(accountId => ({
          accountId,
          amountRaw: '1',
          keys: [[key.publicKey, FULL_ACCESS]]
        }))
      )
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.equal(result.truncated, true)
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      accountIds.slice(0, 32)
    )
  })

  test('concurrent lookups for one public key share one FastNEAR request', async () => {
    const key = ed25519(0x1c)
    let calls = 0
    let release
    const gate = new Promise(resolve => {
      release = resolve
    })
    const fetchImpl = async () => {
      calls += 1
      await gate
      return new Response(
        JSON.stringify({ account_ids: ['alice.near'], public_key: key.publicKey }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    const rpc = {
      getAccount: async accountId => ({
        accountId,
        amountRaw: '3',
        lockedRaw: '7',
        storageUsage: 0,
        codeHash: '1'.repeat(32),
        blockHash: '1'.repeat(32),
        blockHeight: 1
      }),
      getAccessKey: async (accountId, publicKey) => ({
        accountId,
        publicKey,
        nonce: '1',
        permission: FULL_ACCESS,
        blockHash: '1'.repeat(32),
        blockHeight: 1
      })
    }
    const input = {
      network: 'mainnet',
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      importedAccountIds: new Set(),
      fetchImpl,
      rpc
    }
    const first = discoverNearAccountCandidates(input)
    const second = discoverNearAccountCandidates(input)
    release()
    const [left, right] = await Promise.all([first, second])
    assert.equal(calls, 1)
    assert.deepEqual(left, right)
    assert.equal(left.candidates[0].accountId, 'alice.near')
  })

  test('a second lookup for the same public key uses the FastNEAR cache', async () => {
    const key = ed25519(0x1d)
    let calls = 0
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([
        { accountId: 'alice.near', amountRaw: '2', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const fetchImpl = async url => {
      calls += 1
      return near.fetchImpl(url)
    }
    const input = {
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl,
      rpc: near.rpc
    }
    const first = await discover(input)
    const second = await discover(input)
    assert.equal(calls, 1)
    assert.deepEqual(first, second)
  })

  test('a failed FastNEAR lookup rejects and the next call can try again', async () => {
    const key = ed25519(0x1e)
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      if (calls === 1) return new Response('unavailable', { status: 503 })
      return new Response(JSON.stringify({ account_ids: [], public_key: key.publicKey }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    const rpc = {
      getAccount: async () => null,
      getAccessKey: async () => null
    }
    await assert.rejects(
      () =>
        discover({
          flow: 'private-key',
          publicKeys: [key.publicKey],
          fetchImpl,
          rpc
        }),
      /NEAR account discovery failed with HTTP 503/
    )
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl,
      rpc
    })
    assert.equal(calls, 2)
    assert.equal(result.candidates[0].accountId, key.implicitAccountId)
    assert.equal(result.candidates[0].kind, 'implicit')
  })
})
