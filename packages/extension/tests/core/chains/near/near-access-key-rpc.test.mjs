import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { base58 } from '@scure/base'

import { NEAR_NETWORKS } from '../../../../src/config/networks.ts'
import { NEAR_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../../../src/core/chains/near/index.ts'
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
  return `ml-dsa-65:${base58.encode(bytes)}`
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
  it('queries view_access_key with the full ML-DSA public key', async () => {
    const publicKey = mlDsaPublicKey()
    const state = harness(body =>
      jsonResult(body, {
        block_hash: blockHash,
        block_height: 43,
        nonce: 7,
        permission: 'FullAccess'
      })
    )

    const snapshot = await state.client.getAccessKey('jimmygu2.near', publicKey)
    assert.equal(snapshot.publicKey, publicKey)
    assert.equal(snapshot.permission.kind, 'full-access')
    assert.equal(state.calls[0].params.request_type, 'view_access_key')
    assert.equal(state.calls[0].params.public_key, publicKey)
    assert.equal(state.calls[0].params.public_key.startsWith('ml-dsa-65-hash:'), false)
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
    assert.throws(
      () =>
        parseNearAccessKeyList(
          {
            block_hash: blockHash,
            block_height: 1,
            keys: [
              {
                public_key: mlDsaPublicKey(),
                access_key: { nonce: 0, permission: 'FullAccess' }
              }
            ]
          },
          'jimmygu2.near'
        ),
      error => error instanceof NearRpcError && error.code === 'invalid-response'
    )
  })
})
