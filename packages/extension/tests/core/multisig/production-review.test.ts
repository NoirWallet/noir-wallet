import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  getVerifiedMultisigChainTip,
  readMultisigChainTip,
  assertFreshMultisigReview,
  prepareProductionMultisigPayment
} from '../../../src/core/multisig/production-review'
import { classifyMultisigPrepareFailure } from '../../../src/core/multisig/prepare-failure'
import { loadWalletWasm } from './helpers/vault-wasm'
import { readFile } from 'node:fs/promises'
import { hexToBytes } from '../../../src/lib/bytes'

const MAIN = 0x37a5165b
const bestblockhash = 'a'.repeat(64)
const valid = {
  chain: 'main',
  blocks: 3_428_200,
  headers: 3_428_200,
  estimatedheight: 3_428_201,
  verificationprogress: 0.9999997,
  bestblockhash,
  consensus: { nextblock: '37a5165b' }
}
const validHeader = () => ({
  hash: bestblockhash,
  height: valid.blocks,
  time: Math.floor(Date.now() / 1000) - 30
})
const node =
  (info: object, header: object = validHeader()) =>
  async (_url: unknown, options: RequestInit) => {
    const method = JSON.parse(String(options.body)).method
    return Response.json({ result: method === 'getblockheader' ? header : info })
  }

test('chain tip uses the node network identity and next-block consensus', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = node(valid)
    assert.deepEqual(await getVerifiedMultisigChainTip('mainnet', 'https://node.example'), {
      height: valid.blocks,
      consensusBranchId: MAIN
    })
    for (const [patch, reason] of [
      [{ chain: 'test' }, 'unverified'],
      [{ blocks: '3428200' }, 'unverified'],
      [{ blocks: -1 }, 'unverified'],
      [{ headers: 3_428_199 }, 'unverified'],
      [{ estimatedheight: -1 }, 'unverified'],
      [{ verificationprogress: 0.5 }, 'unverified'],
      [{ initial_block_download_complete: false }, 'unverified'],
      [{ consensus: { nextblock: 'ffffffff' } }, 'unsupported']
    ] as const) {
      globalThis.fetch = node({ ...valid, ...patch })
      await assert.rejects(getVerifiedMultisigChainTip('mainnet', 'https://node.example'), {
        reason
      })
    }
    for (const fetch of [
      async () => {
        throw new TypeError('fetch failed')
      },
      async () => new Response('unavailable', { status: 503 })
    ]) {
      globalThis.fetch = fetch
      await assert.rejects(
        getVerifiedMultisigChainTip('mainnet', 'https://node.example'),
        error => classifyMultisigPrepareFailure('chain', error).code === 'chain_node_unreachable'
      )
    }
    for (const header of [
      { ...validHeader(), hash: 'b'.repeat(64) },
      { ...validHeader(), height: valid.blocks - 1 },
      { ...validHeader(), time: Math.floor(Date.now() / 1000) - 1801 },
      { ...validHeader(), time: Math.floor(Date.now() / 1000) + 121 }
    ]) {
      globalThis.fetch = node(valid, header)
      await assert.rejects(getVerifiedMultisigChainTip('mainnet', 'https://node.example'))
    }
    globalThis.fetch = async (_url, options) => {
      const method = JSON.parse(String(options.body)).method
      return Response.json(
        method === 'getblockheader'
          ? { error: { code: -5, message: 'Missing header' } }
          : { result: valid }
      )
    }
    await assert.rejects(getVerifiedMultisigChainTip('mainnet', 'https://node.example'), {
      reason: 'unverified'
    })
  } finally {
    globalThis.fetch = original
  }
})

test('only testnet without a node takes the chain tip from its sync server', async () => {
  const original = globalThis.fetch
  const varint = (value: number): number[] =>
    value < 128 ? [value] : [(value % 128) | 0x80, ...varint(Math.floor(value / 128))]
  const uint = (field: number, value: number) => [field << 3, ...varint(value)]
  const text = (field: number, value: string) => [
    (field << 3) | 2,
    value.length,
    ...new TextEncoder().encode(value)
  ]
  const height = 4_500_000
  const sync = { nodeRpcUrl: '', syncServerUrl: 'https://sync.example' }
  let requests: string[] = []
  const server =
    (info: { chain?: string; branch?: string; age?: number } = {}) =>
    async (url: unknown) => {
      requests.push(String(url))
      const message = String(url).endsWith('/GetLightdInfo')
        ? [
            ...text(4, info.chain ?? 'test'),
            ...text(6, info.branch ?? '77190ad9'),
            ...uint(7, height)
          ]
        : [...uint(2, height), ...uint(5, Math.floor(Date.now() / 1000) - (info.age ?? 30))]
      const body = new Uint8Array(5 + message.length)
      new DataView(body.buffer).setUint32(1, message.length)
      body.set(message, 5)
      return new Response(body, { headers: { 'content-type': 'application/grpc-web+proto' } })
    }
  try {
    globalThis.fetch = server()
    assert.deepEqual(await readMultisigChainTip('testnet', sync), {
      height,
      consensusBranchId: 0x77190ad9
    })
    assert.equal(
      requests.every(url => url.startsWith('https://sync.example/')),
      true
    )
    for (const [info, reason] of [
      [{ chain: 'main' }, 'unverified'],
      [{ branch: 'ffffffff' }, 'unsupported'],
      [{ age: 1801 }, 'unverified']
    ] as const) {
      globalThis.fetch = server(info)
      await assert.rejects(readMultisigChainTip('testnet', sync), { reason })
    }

    requests = []
    globalThis.fetch = server()
    await assert.rejects(readMultisigChainTip('mainnet', sync), { reason: 'unreachable' })
    assert.deepEqual(requests, [])
    await assert.rejects(
      readMultisigChainTip('testnet', { ...sync, nodeRpcUrl: 'https://node.example' })
    )
    assert.deepEqual(requests, ['https://node.example'])
  } finally {
    globalThis.fetch = original
  }
})

test('fresh validation rejects a reviewed transaction once its expiry reaches the chain tip', async () => {
  const original = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async (_url, options) => {
      const method = JSON.parse(String(options.body)).method
      if (method === 'getblockheader')
        return Response.json({
          result: { ...validHeader(), height: calls === 1 ? 3_428_200 : 3_428_241 }
        })
      calls++
      const height = calls === 1 ? 3_428_200 : 3_428_241
      return Response.json({
        result: { ...valid, blocks: height, headers: height, estimatedheight: height + 1 }
      })
    }
    const reviewed = { expiryHeight: 3_428_241, consensusBranchId: MAIN }
    const endpoints = { nodeRpcUrl: 'https://node.example', syncServerUrl: '' }
    await assertFreshMultisigReview('mainnet', endpoints, reviewed)
    await assert.rejects(assertFreshMultisigReview('mainnet', endpoints, reviewed))
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('production preparation reviews builder-returned PCZT bytes with real WASM', async () => {
  const wasm = await loadWalletWasm()
  const pczt = new Uint8Array(
    await readFile(new URL('./fixtures/ironwood_payment_change.pczt', import.meta.url))
  )
  const fvk = hexToBytes(
    '1111111111111111111111111111111111111111111111111111111111111111' +
      'f226a3f879ebe21abfafccb6c521ca749e63ac17fd2cd17870aa72de12d8330d' +
      '047c00ab5e0feca61a461858bb0b15d55f29763a0a282825acebd58698937d24'
  )
  const expectedRecipientRaw = hexToBytes(
    'cee87779926d17b1d3de99a6386bb76677b45939ede36b5e253314c1da24b9642d8474b8de3764accdb63b'
  )
  let freed = 0
  const wallet = {
    estimate_pczt_transfer_fee: async () => 15000n,
    pczt_create: async () => ({
      serialize: () => pczt.slice(),
      free: () => {
        freed++
      }
    })
  }
  const input = {
    accountId: 7,
    network: 'testnet' as const,
    recipient: 'synthetic-fixture-recipient',
    expectedRecipientRaw,
    amountZats: '100000',
    memo: '',
    marginalFeeZats: 5000,
    fvk,
    groupVerifyingKey: fvk.subarray(0, 32),
    chainTip: { height: 4_134_000, consensusBranchId: MAIN },
    assertAuthorized: () => {}
  }
  const result = await prepareProductionMultisigPayment(
    { PcztTools: wasm.PcztTools },
    wallet,
    input
  )
  assert.equal(result.summary.fee, '10000')
  assert.equal(result.reviewedChainPolicy.expiryHeight, 4_134_041)
  assert.deepEqual(result.pczt, pczt)
  assert.equal(freed, 1)
  await assert.rejects(
    prepareProductionMultisigPayment({ PcztTools: wasm.PcztTools }, wallet, {
      ...input,
      expectedRecipientRaw: new Uint8Array(43)
    })
  )
  assert.equal(freed, 2)
})
