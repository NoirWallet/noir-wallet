import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { base58 } from '@scure/base'

import {
  mlDsa65PublicKeyHash,
  nearPublicKeyFromImplicitAccountId,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/index.ts'
import { discoverNearAccountCandidates } from '../../../../src/infrastructure/chains/near/discovery/index.ts'
import { FetchTimeoutError } from '../../../../src/lib/fetch/index.ts'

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
  const accountsByLookupKey = new Map()
  for (const [publicKey, accountIds] of accountsByKey) {
    accountsByLookupKey.set(publicKey, accountIds)
    if (publicKey.startsWith('ml-dsa-65:')) {
      accountsByLookupKey.set(fastNearEcho(publicKey), accountIds)
    }
  }
  return {
    urls,
    accessKeyCalls,
    fetchImpl: async url => {
      const lookupKey = decodeURIComponent(String(url).split('/v0/public_key/')[1])
      urls.push(String(url))
      const accountIds = accountsByLookupKey.get(lookupKey)
      if (!accountIds) throw new Error('Unexpected FastNEAR public key')
      return new Response(
        JSON.stringify({
          account_ids: accountIds,
          public_key: lookupKey.startsWith('ml-dsa-65:') ? fastNearEcho(lookupKey) : lookupKey
        }),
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
    assert.deepEqual(result, { candidates: [], truncated: false, namedLookup: 'ready' })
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
          [
            ed.implicitAccountId,
            fullAccessImplicit,
            functionCallImplicit,
            'funded.testnet',
            'nope.tg'
          ]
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

  test('private-key with no named account and missing implicit returns empty candidates', async () => {
    const key = ed25519(0x15)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, []]])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(result, { candidates: [], truncated: false, namedLookup: 'ready' })
  })

  test('ledger lists another Full Access 64-hex account and keeps the derived implicit row', async () => {
    const key = ed25519(0x23)
    const bound = 'd'.repeat(64)
    const limited = 'e'.repeat(64)
    const near = fakeNear({
      accountsByKey: new Map([
        [key.publicKey, [key.implicitAccountId, bound, limited, 'alice.near']]
      ]),
      chain: chainAccounts([
        {
          accountId: key.implicitAccountId,
          amountRaw: '3',
          keys: [[key.publicKey, FULL_ACCESS]]
        },
        { accountId: bound, amountRaw: '8', keys: [[key.publicKey, FULL_ACCESS]] },
        { accountId: limited, amountRaw: '9', keys: [[key.publicKey, FUNCTION_CALL]] },
        { accountId: 'alice.near', amountRaw: '5', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'ledger',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: near.rpc
    })
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['alice.near', bound, key.implicitAccountId]
    )
  })

  test('private-key still drops another Full Access 64-hex account', async () => {
    const key = ed25519(0x24)
    const bound = 'd'.repeat(64)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, [key.implicitAccountId, bound]]]),
      chain: chainAccounts([
        {
          accountId: key.implicitAccountId,
          amountRaw: '3',
          keys: [[key.publicKey, FULL_ACCESS]]
        },
        { accountId: bound, amountRaw: '8', keys: [[key.publicKey, FULL_ACCESS]] }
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

  test('ledger still lists a missing implicit account when no named account exists', async () => {
    const key = ed25519(0x16)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, []]])
    })
    const result = await discover({
      flow: 'ledger',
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
      truncated: false,
      namedLookup: 'ready'
    })
  })

  test('private-key lists an existing implicit account with Full Access', async () => {
    const key = ed25519(0x18)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, []]]),
      chain: chainAccounts([
        {
          accountId: key.implicitAccountId,
          amountRaw: '7',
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
    assert.deepEqual(result.candidates, [
      {
        accountId: key.implicitAccountId,
        kind: 'implicit',
        balanceYocto: '7',
        keySchemes: ['ed25519'],
        fullAccess: true,
        alreadyImported: false
      }
    ])
    assert.equal(result.namedLookup, 'ready')
  })

  test('a function-call named account and missing implicit leave private-key candidates empty', async () => {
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
    assert.deepEqual(result, { candidates: [], truncated: false, namedLookup: 'ready' })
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
    assert.deepEqual(result, { candidates: [], truncated: false, namedLookup: 'ready' })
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
    assert.deepEqual(result, { candidates: [], truncated: false, namedLookup: 'ready' })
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

  for (const flow of ['private-key', 'ledger']) {
    test(`${flow} lists an existing full-access implicit account for an ML-DSA key`, async () => {
      const key = mlDsa(flow === 'ledger' ? 11 : 14)
      const accountId = flow === 'ledger' ? 'cd'.repeat(32) : 'ab'.repeat(32)
      const near = fakeNear({
        accountsByKey: new Map([[key.publicKey, [accountId]]]),
        chain: chainAccounts([{ accountId, amountRaw: '9', keys: [[key.publicKey, FULL_ACCESS]] }])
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
            accountId,
            kind: 'implicit',
            balanceYocto: '9',
            keySchemes: ['ml-dsa-65'],
            fullAccess: true,
            alreadyImported: false
          }
        ],
        truncated: false,
        namedLookup: 'ready'
      })
    })
  }

  test('an ML-DSA private key omits an implicit account without full access', async () => {
    const key = mlDsa(12)
    const accountId = 'ef'.repeat(32)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, [accountId, 'staff.alice.near']]]),
      chain: chainAccounts([
        { accountId, amountRaw: '4', keys: [[key.publicKey, FUNCTION_CALL]] },
        { accountId: 'staff.alice.near', amountRaw: '8', keys: [[key.publicKey, FULL_ACCESS]] }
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
      ['staff.alice.near']
    )
  })

  test('an ML-DSA private key lists the named account before the implicit account', async () => {
    const key = mlDsa(13)
    const accountId = '12'.repeat(32)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, [accountId, 'staff.alice.near']]]),
      chain: chainAccounts([
        { accountId, amountRaw: '40', keys: [[key.publicKey, FULL_ACCESS]] },
        { accountId: 'staff.alice.near', amountRaw: '1', keys: [[key.publicKey, FULL_ACCESS]] }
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
        keySchemes: candidate.keySchemes,
        fullAccess: candidate.fullAccess
      })),
      [
        {
          accountId: 'staff.alice.near',
          kind: 'named',
          balanceYocto: '1',
          keySchemes: ['ml-dsa-65'],
          fullAccess: true
        },
        {
          accountId,
          kind: 'implicit',
          balanceYocto: '40',
          keySchemes: ['ml-dsa-65'],
          fullAccess: true
        }
      ]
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
      `https://api.fastnear.com/v0/public_key/${encodeURIComponent(key.hash)}`
    ])
    assert.equal(near.urls[0].includes(encodeURIComponent(key.publicKey)), false)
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

  test('an ML-DSA FastNEAR response with a different hash is one fetch and an unavailable lookup', async () => {
    const key = mlDsa(7)
    const rpc = { getAccount: async () => null, getAccessKey: async () => null }
    let calls = 0
    const mismatched = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: async () => {
        calls += 1
        return new Response(JSON.stringify({ account_ids: [], public_key: mlDsa(8).hash }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      },
      rpc
    })
    assert.equal(calls, 1)
    assert.equal(mismatched.namedLookup, 'unavailable')
    assert.deepEqual(mismatched.candidates, [])
    const echoedFullKey = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: async () => {
        calls += 1
        return new Response(JSON.stringify({ account_ids: [], public_key: key.publicKey }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      },
      rpc
    })
    assert.equal(calls, 2)
    assert.equal(echoedFullKey.namedLookup, 'unavailable')
    assert.deepEqual(echoedFullKey.candidates, [])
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

  test('an HTTP 503 FastNEAR lookup retries once and the next call is not served from that failure', async () => {
    const key = ed25519(0x1e)
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      if (calls < 3) return new Response('unavailable', { status: 503 })
      return new Response(JSON.stringify({ account_ids: [], public_key: key.publicKey }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    const rpc = {
      getAccount: async () => null,
      getAccessKey: async () => null
    }
    const input = {
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl,
      rpc
    }
    const failed = await discover(input)
    assert.equal(calls, 2)
    assert.equal(failed.namedLookup, 'unavailable')
    assert.deepEqual(failed.candidates, [])
    const result = await discover(input)
    assert.equal(calls, 3)
    assert.equal(result.namedLookup, 'ready')
    assert.deepEqual(result.candidates, [])
  })

  test('a FastNEAR timeout resolves with no named account and an unavailable lookup', async () => {
    const key = ed25519(0x36)
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: async () => {
        throw new FetchTimeoutError(5000)
      },
      rpc: { getAccount: async () => null, getAccessKey: async () => null }
    })
    assert.equal(result.namedLookup, 'unavailable')
    assert.deepEqual(result.candidates, [])
  })

  test('a FastNEAR timeout then a successful lookup returns the confirmed account', async () => {
    const key = ed25519(0x37)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([
        { accountId: 'alice.near', amountRaw: '9', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    let calls = 0
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: async url => {
        calls += 1
        if (calls === 1) throw new FetchTimeoutError(5000)
        return near.fetchImpl(url)
      },
      rpc: near.rpc
    })
    assert.equal(calls, 2)
    assert.equal(result.namedLookup, 'ready')
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['alice.near']
    )
  })

  test('an HTTP 400 or invalid FastNEAR body is one fetch and an unavailable lookup', async () => {
    const badStatus = ed25519(0x34)
    let statusCalls = 0
    const statusResult = await discover({
      flow: 'mnemonic',
      publicKeys: [badStatus.publicKey],
      fetchImpl: async () => {
        statusCalls += 1
        return new Response('no', { status: 400 })
      },
      rpc: { getAccount: async () => null, getAccessKey: async () => null }
    })
    assert.equal(statusCalls, 1)
    assert.equal(statusResult.namedLookup, 'unavailable')
    assert.deepEqual(statusResult.candidates, [])

    const badBody = ed25519(0x35)
    let bodyCalls = 0
    const bodyResult = await discover({
      flow: 'mnemonic',
      publicKeys: [badBody.publicKey],
      fetchImpl: async () => {
        bodyCalls += 1
        return new Response('not-json', {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      },
      rpc: { getAccount: async () => null, getAccessKey: async () => null }
    })
    assert.equal(bodyCalls, 1)
    assert.equal(bodyResult.namedLookup, 'unavailable')
    assert.deepEqual(bodyResult.candidates, [])
  })

  test('one public key failing keeps the other confirmed account and marks the lookup unavailable', async () => {
    const failed = ed25519(0x39)
    const found = ed25519(0x3a)
    const near = fakeNear({
      accountsByKey: new Map([[found.publicKey, ['bob.near']]]),
      chain: chainAccounts([
        { accountId: 'bob.near', amountRaw: '6', keys: [[found.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [failed.publicKey, found.publicKey],
      fetchImpl: async url => {
        const publicKey = decodeURIComponent(String(url).split('/v0/public_key/')[1])
        if (publicKey === failed.publicKey) throw new FetchTimeoutError(5000)
        return near.fetchImpl(url)
      },
      rpc: near.rpc
    })
    assert.equal(result.namedLookup, 'unavailable')
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['bob.near']
    )
  })

  test('one account read throwing keeps the other confirmed account and marks the lookup unavailable', async () => {
    const key = ed25519(0x3b)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near', 'bob.near']]]),
      chain: chainAccounts([
        { accountId: 'alice.near', amountRaw: '4', keys: [[key.publicKey, FULL_ACCESS]] },
        { accountId: 'bob.near', amountRaw: '8', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: {
        getAccount: async accountId => {
          if (accountId === 'alice.near') throw new Error('view_account failed')
          return near.rpc.getAccount(accountId)
        },
        getAccessKey: near.rpc.getAccessKey
      }
    })
    assert.equal(result.namedLookup, 'unavailable')
    assert.deepEqual(
      result.candidates.map(candidate => candidate.accountId),
      ['bob.near']
    )
  })

  test('private-key keeps the implicit candidate when its account read throws', async () => {
    const key = ed25519(0x3c)
    const near = fakeNear({
      accountsByKey: new Map([[key.publicKey, ['alice.near']]]),
      chain: chainAccounts([
        { accountId: 'alice.near', amountRaw: '5', keys: [[key.publicKey, FULL_ACCESS]] }
      ])
    })
    const result = await discover({
      flow: 'private-key',
      publicKeys: [key.publicKey],
      fetchImpl: near.fetchImpl,
      rpc: {
        getAccount: async accountId => {
          if (accountId === key.implicitAccountId) throw new Error('view_account failed')
          return near.rpc.getAccount(accountId)
        },
        getAccessKey: near.rpc.getAccessKey
      }
    })
    const implicit = result.candidates.find(
      candidate => candidate.accountId === key.implicitAccountId
    )
    assert.equal(implicit?.kind, 'implicit')
    assert.equal(implicit?.balanceYocto, null)
    assert.equal(
      result.candidates.some(candidate => candidate.accountId === 'alice.near'),
      true
    )
  })

  test('a failed FastNEAR lookup is not served from the cache', async () => {
    const key = ed25519(0x38)
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      throw new FetchTimeoutError(5000)
    }
    const input = {
      flow: 'mnemonic',
      publicKeys: [key.publicKey],
      fetchImpl,
      rpc: { getAccount: async () => null, getAccessKey: async () => null }
    }
    const first = await discover(input)
    const afterFirst = calls
    const second = await discover(input)
    assert.equal(first.namedLookup, 'unavailable')
    assert.equal(second.namedLookup, 'unavailable')
    assert.equal(afterFirst > 0, true)
    assert.equal(calls > afterFirst, true)
  })
})
