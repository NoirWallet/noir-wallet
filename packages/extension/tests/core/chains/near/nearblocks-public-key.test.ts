import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import {
  nearAccessKeyCreatedBlock,
  parseNearBlocksAccountKeyBlocks
} from '../../../../src/core/chains/near/access-keys/nearblocks-account-keys.ts'
import {
  NearBlocksMlDsaKeyError,
  resolveNearBlocksMlDsaPublicKey
} from '../../../../src/core/chains/near/access-keys/nearblocks-public-key.ts'
import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/keys/public-key.ts'

const ACCOUNT = 'alice.near'
const TX = 'A'.repeat(44)
const BYTES = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(3)
const PUBLIC_KEY = `ml-dsa-65:${base58.encode(BYTES)}`
const HASH = mlDsa65PublicKeyHash(BYTES)
const OTHER = `ml-dsa-65:${base58.encode(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(5))}`

function lookup(bodies: Readonly<Record<string, unknown>>) {
  return resolveNearBlocksMlDsaPublicKey(
    { network: 'testnet', accountId: ACCOUNT, publicKeyHash: HASH },
    async url => {
      const body = bodies[url]
      if (body === undefined) throw new Error('missing')
      return body
    }
  )
}

function keys(accountId = ACCOUNT, deleted: unknown = {}) {
  return {
    data: [
      {
        account_id: accountId,
        public_key: HASH,
        created: { transaction_hash: TX },
        deleted
      }
    ]
  }
}

function transaction(publicKey = PUBLIC_KEY, receiver = ACCOUNT) {
  return {
    data: {
      receiver_account_id: receiver,
      transaction_hash: TX,
      actions: [{ action: 'ADD_KEY', args: { public_key: publicKey } }]
    }
  }
}

function urls() {
  const origin = 'https://api-testnet.nearblocks.io'
  return {
    keys: `${origin}/v3/keys/${encodeURIComponent(HASH)}`,
    tx: `${origin}/v3/txns/${TX}`
  }
}

describe('NEAR ML-DSA public key recovery', () => {
  it('returns the AddKey public key when the hash and account match', async () => {
    const { keys: keyUrl, tx } = urls()
    assert.equal(await lookup({ [keyUrl]: keys(), [tx]: transaction() }), PUBLIC_KEY)
  })

  it('rejects a different account, a deleted key, and a public key with another hash', async () => {
    const { keys: keyUrl, tx } = urls()
    await assert.rejects(
      lookup({ [keyUrl]: keys('bob.near'), [tx]: transaction() }),
      NearBlocksMlDsaKeyError
    )
    await assert.rejects(
      lookup({
        [keyUrl]: keys(ACCOUNT, { transaction_hash: TX }),
        [tx]: transaction()
      }),
      NearBlocksMlDsaKeyError
    )
    await assert.rejects(
      lookup({ [keyUrl]: keys(), [tx]: transaction(OTHER) }),
      NearBlocksMlDsaKeyError
    )
    await assert.rejects(
      lookup({ [keyUrl]: keys(), [tx]: transaction(PUBLIC_KEY, 'bob.near') }),
      NearBlocksMlDsaKeyError
    )
  })
})

describe('NEAR account key created blocks', () => {
  it('reads a live key created block height', () => {
    assert.deepEqual(
      parseNearBlocksAccountKeyBlocks({
        data: [
          {
            public_key: 'ed25519:live',
            created: {
              block: { block_height: '229301813' },
              transaction_hash: TX
            },
            deleted: {}
          },
          {
            public_key: 'ed25519:flat',
            created: { block_height: 120 },
            deleted: null
          },
          { public_key: 'ed25519:also', block_height: '15' }
        ]
      }),
      { 'ed25519:live': 229301813, 'ed25519:flat': 120, 'ed25519:also': 15 }
    )
  })

  it('omits a deleted key', () => {
    assert.deepEqual(
      parseNearBlocksAccountKeyBlocks({
        keys: [
          {
            public_key: 'ed25519:gone',
            created: { block_height: 7 },
            deleted: { transaction_hash: TX }
          },
          {
            public_key: 'ed25519:live',
            created: { block_height: 8 },
            deleted: { transaction_hash: null }
          }
        ]
      }),
      { 'ed25519:live': 8 }
    )
  })

  it('returns an empty record for a bad payload', () => {
    assert.deepEqual(parseNearBlocksAccountKeyBlocks(null), {})
    assert.deepEqual(parseNearBlocksAccountKeyBlocks('keys'), {})
    assert.deepEqual(parseNearBlocksAccountKeyBlocks({ data: { public_key: 'ed25519:nope' } }), {})
  })

  it('prefers the greatest matching NearBlocks height, then the nonce', () => {
    assert.equal(
      nearAccessKeyCreatedBlock({
        publicKey: PUBLIC_KEY,
        blocks: { [HASH]: 10, [PUBLIC_KEY]: 40, 'ed25519:other': 99 },
        chainKeys: [{ publicKey: PUBLIC_KEY, nonce: '0' }]
      }),
      40
    )
    assert.equal(
      nearAccessKeyCreatedBlock({
        publicKey: HASH,
        blocks: {},
        chainKeys: [{ publicKey: PUBLIC_KEY, nonce: '0' }]
      }),
      0
    )
    assert.equal(
      nearAccessKeyCreatedBlock({
        publicKey: 'ed25519:fresh',
        blocks: {},
        chainKeys: [{ publicKey: 'ed25519:fresh', nonce: 'nope' }]
      }),
      null
    )
  })
})
