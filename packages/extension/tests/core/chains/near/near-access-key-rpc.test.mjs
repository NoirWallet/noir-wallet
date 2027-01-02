import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { base58 } from '@scure/base'

import { NEAR_NETWORKS } from '../../../../src/config/networks.ts'
import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/index.ts'
import { readNearCreationAccessKey } from '../../../../src/background/chains/near/near-account-access-observation.ts'
import { nearChainAccessKeysFromList } from '../../../../src/infrastructure/chains/near/access-keys/chain-snapshot.ts'
import { parseNearAccessKeyList } from '../../../../src/infrastructure/chains/near/near-rpc-codecs.ts'
import {
  createNearRpcClient,
  NearRpcError
} from '../../../../src/infrastructure/chains/near/near-rpc-client.ts'

const blockHash = '11111111111111111111111111111111'
const ed25519Key = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'
const jimmygu2Hash = 'ml-dsa-65-hash:DqsWVBCyq9kAUSTvPEsPtLSEwaRddtsGoYbdPLdS1guR'
const meteorJimmygujhHash = 'ml-dsa-65-hash:8NtJ5Pmbx86JK8ix2v72ZFB7XqWD6vxauCP5cioPNHkW'

function mlDsaPublicKey() {
  const bytes = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9)
  return {
    publicKey: `ml-dsa-65:${base58.encode(bytes)}`,
    hash: mlDsa65PublicKeyHash(bytes)
  }
}

function accessKeyList(publicKey, permission = 'FullAccess') {
  return {
    block_hash: blockHash,
    block_height: 43,
    keys: [
      {
        public_key: publicKey,
        access_key: { nonce: 7, permission }
      }
    ]
  }
}

function harness(respond) {
  const calls = []
  const client = createNearRpcClient(
    {
      chainId: NEAR_NETWORKS.mainnet.chainId,
      rpcUrl: 'https://near.example'
    },
    async (_input, init) => {
      const body = JSON.parse(init.body)
      calls.push(body)
      return respond(body)
    }
  )
  return { calls, client }
}

function jsonResult(body, result) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

describe('NEAR access key RPC', () => {
  it('reads an ML-DSA full-access key from view_access_key_list by its hash', async () => {
    const key = mlDsaPublicKey()
    const state = harness(body => jsonResult(body, accessKeyList(key.hash)))

    const snapshot = await state.client.getAccessKey('alice.near', key.publicKey)
    assert.equal(snapshot.publicKey, key.publicKey)
    assert.equal(snapshot.nonce, '7')
    assert.equal(snapshot.permission.kind, 'full-access')
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].params.request_type, 'view_access_key_list')
    assert.equal(state.calls[0].params.account_id, 'alice.near')
    assert.equal('public_key' in state.calls[0].params, false)
    assert.equal(JSON.stringify(state.calls[0].params).includes('ml-dsa-65:'), false)
    assert.equal(
      await readNearCreationAccessKey(state.client, 'alice.near', key.publicKey),
      'full-access'
    )
  })

  it('reads an ML-DSA full-access key from view_access_key_list by its full public key', async () => {
    const key = mlDsaPublicKey()
    const state = harness(body => jsonResult(body, accessKeyList(key.publicKey)))
    const snapshot = await state.client.getAccessKey('alice.near', key.publicKey)
    assert.equal(snapshot.publicKey, key.publicKey)
    assert.equal(snapshot.permission.kind, 'full-access')
    assert.equal(
      await readNearCreationAccessKey(state.client, 'alice.near', key.publicKey),
      'full-access'
    )
  })

  it('returns null when the ML-DSA hash is not on the account', async () => {
    const key = mlDsaPublicKey()
    const state = harness(body => jsonResult(body, accessKeyList(jimmygu2Hash)))
    assert.equal(await state.client.getAccessKey('alice.near', key.publicKey), null)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].params.request_type, 'view_access_key_list')
  })

  it('returns null when view_access_key_list says the account does not exist', async () => {
    const key = mlDsaPublicKey()
    const state = harness(
      body =>
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            error: {
              name: 'HANDLER_ERROR',
              cause: { name: 'UNKNOWN_ACCOUNT', info: {} },
              code: -32000,
              message: 'Server error',
              data: 'account does not exist while viewing'
            }
          })
        )
    )
    assert.equal(await state.client.getAccessKey('alice.near', key.publicKey), null)
    assert.equal(state.calls[0].params.request_type, 'view_access_key_list')
  })

  it('returns null when view_access_key says the ed25519 account does not exist', async () => {
    const state = harness(
      body =>
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            error: {
              name: 'HANDLER_ERROR',
              cause: { name: 'UNKNOWN_ACCOUNT', info: {} },
              code: -32000,
              message: 'Server error',
              data: 'account does not exist while viewing'
            }
          })
        )
    )
    assert.equal(await state.client.getAccessKey('alice.near', ed25519Key), null)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].params.request_type, 'view_access_key')
    assert.equal(state.calls[0].params.public_key, ed25519Key)
  })

  it('keeps an ed25519 view_access_key query on the ed25519 key', async () => {
    const state = harness(body =>
      jsonResult(body, {
        block_hash: blockHash,
        block_height: 1,
        nonce: '4',
        permission: 'FullAccess'
      })
    )
    const snapshot = await state.client.getAccessKey('alice.near', ed25519Key)
    assert.equal(snapshot.publicKey, ed25519Key)
    assert.equal(state.calls[0].params.public_key, ed25519Key)
  })

  it('rejects an ML-DSA hash before view_access_key is sent', async () => {
    const state = harness(() => {
      throw new Error('view_access_key should not be called')
    })
    await assert.rejects(
      state.client.getAccessKey('jimmygu2.near', jimmygu2Hash),
      error => error instanceof NearRpcError && error.code === 'invalid-response'
    )
    assert.equal(state.calls.length, 0)
  })

  it('parses view_access_key_list entries that use ml-dsa-65-hash', () => {
    const parsed = parseNearAccessKeyList(
      {
        block_hash: blockHash,
        block_height: 228218783,
        keys: [
          {
            public_key: jimmygu2Hash,
            access_key: { nonce: 228205596000000, permission: 'FullAccess' }
          },
          {
            public_key: meteorJimmygujhHash,
            access_key: { nonce: '1', permission: 'FullAccess' }
          },
          {
            public_key: ed25519Key,
            access_key: {
              nonce: 0,
              permission: {
                FunctionCall: {
                  allowance: null,
                  method_names: ['set'],
                  receiver_id: 'contract.near'
                }
              }
            }
          }
        ]
      },
      'jimmygu2.near'
    )

    assert.deepEqual(
      parsed.keys.map(key => key.publicKey),
      [jimmygu2Hash, meteorJimmygujhHash, ed25519Key]
    )
    assert.equal(parsed.keys[0].nonce, '228205596000000')
    assert.equal(parsed.keys[2].permission.kind, 'function-call')
    const fullKey = mlDsaPublicKey().publicKey
    const fullList = parseNearAccessKeyList(
      {
        block_hash: blockHash,
        block_height: 1,
        keys: [
          {
            public_key: fullKey,
            access_key: { nonce: 0, permission: 'FullAccess' }
          }
        ]
      },
      'jimmygu2.near'
    )
    assert.deepEqual(
      fullList.keys.map(key => key.publicKey),
      [fullKey]
    )
  })

  it('lists access keys and keeps a hash-only key as a hash', async () => {
    const secp256k1Key = `secp256k1:${base58.encode(new Uint8Array(64).fill(4))}`
    const state = harness(body =>
      jsonResult(body, {
        block_hash: blockHash,
        block_height: 9,
        keys: [
          {
            public_key: jimmygu2Hash,
            access_key: { nonce: 1, permission: 'FullAccess' }
          },
          {
            public_key: ed25519Key,
            access_key: { nonce: 2, permission: 'FullAccess' }
          },
          {
            public_key: secp256k1Key,
            access_key: {
              nonce: 3,
              permission: {
                FunctionCall: {
                  allowance: null,
                  method_names: ['set'],
                  receiver_id: 'app.near'
                }
              }
            }
          }
        ]
      })
    )

    const listed = await state.client.listAccessKeys('alice.near')
    assert.deepEqual(
      listed.keys.map(key => key.publicKey),
      [jimmygu2Hash, ed25519Key, secp256k1Key]
    )
    assert.deepEqual(nearChainAccessKeysFromList(listed), [
      { publicKey: jimmygu2Hash, permission: 'full-access', nonce: '1' },
      { publicKey: ed25519Key, permission: 'full-access', nonce: '2' },
      { publicKey: secp256k1Key, permission: 'function-call', nonce: '3' }
    ])
    assert.equal(state.calls[0].params.request_type, 'view_access_key_list')
    assert.equal(state.calls[0].params.account_id, 'alice.near')
  })

  it('parses a paginated access key list that includes last_key', () => {
    const parsed = parseNearAccessKeyList(
      {
        block_hash: blockHash,
        block_height: 9,
        last_key: ed25519Key,
        keys: [
          {
            public_key: ed25519Key,
            access_key: { nonce: 2, permission: 'FullAccess' }
          }
        ]
      },
      'alice.near'
    )
    assert.equal(parsed.keys.length, 1)
    assert.equal(parsed.lastKey, ed25519Key)
  })

  it('pages view_access_key_list until last_key is absent', async () => {
    const secondKey = `ed25519:${base58.encode(new Uint8Array(32).fill(3))}`
    const state = harness(body => {
      if (body.params.after_key) {
        return jsonResult(body, {
          block_hash: blockHash,
          block_height: 9,
          keys: [
            {
              public_key: secondKey,
              access_key: { nonce: 3, permission: 'FullAccess' }
            }
          ]
        })
      }
      return jsonResult(body, {
        block_hash: blockHash,
        block_height: 9,
        last_key: ed25519Key,
        keys: [
          {
            public_key: ed25519Key,
            access_key: { nonce: 2, permission: 'FullAccess' }
          }
        ]
      })
    })

    const listed = await state.client.listAccessKeys('alice.near')
    assert.deepEqual(
      listed.keys.map(key => key.publicKey),
      [ed25519Key, secondKey]
    )
    assert.equal(state.calls.length, 2)
    assert.equal(state.calls[0].params.limit, 100)
    assert.equal(state.calls[0].params.finality, 'final')
    assert.equal(state.calls[1].params.after_key, ed25519Key)
    assert.equal(state.calls[1].params.block_id, blockHash)
    assert.equal(state.calls[1].params.limit, 100)
  })
})
