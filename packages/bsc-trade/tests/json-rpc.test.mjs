import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import {
  createEvmJsonRpcReader,
  EvmSimulationUnavailableError,
  EvmTransactionRejectedError
} from '@noir-wallet/bsc-trade'

function evmAddress(label) {
  return `0x${createHash('sha256').update(label).digest('hex').slice(0, 40)}`
}

const word = value => value.toString(16).padStart(64, '0')

// Two nodes answering as `respond(host, request)` says, and the hosts asked, in order.
function fakeNodes(respond, now) {
  const asked = []
  const reader = createEvmJsonRpcReader({
    rpcUrls: ['https://a.test', 'https://b.test'],
    now,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body)
      const host = new URL(url).host
      asked.push(host)
      const answer = respond(host, body)
      if (answer === 'down') throw new TypeError('fetch failed')
      if (answer === 'busy') return { ok: false, status: 429, json: async () => null }
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, ...answer }) }
    }
  })
  return { reader, asked }
}

test('the BSC reader reads the nonces and balances of many addresses in one request', async () => {
  const addresses = [evmAddress('batch:0'), evmAddress('batch:1')]
  const chain = new Map([
    [addresses[0], { nonce: '0x3', balance: '0x0' }],
    [addresses[1], { nonce: '0x0', balance: '0xde0b6b3a7640000' }]
  ])
  const posts = []
  let answer = 'ok'
  const reader = createEvmJsonRpcReader({
    rpcUrls: ['https://a.test', 'https://b.test'],
    fetchImpl: async (url, init) => {
      const host = new URL(url).host
      const body = JSON.parse(init.body)
      posts.push([host, body])
      if (answer === 'a-down' && host === 'a.test') throw new TypeError('fetch failed')
      const answers = body.map(request =>
        answer === 'refused' && request.method === 'eth_getBalance'
          ? { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'no' } }
          : {
              jsonrpc: '2.0',
              id: request.id,
              result:
                request.method === 'eth_getTransactionCount'
                  ? chain.get(request.params[0]).nonce
                  : chain.get(request.params[0]).balance
            }
      )
      // JSON-RPC lets a node answer a batch in any order.
      return { ok: true, json: async () => answers.reverse() }
    }
  })
  expect(await reader.getAccounts(addresses)).toEqual([
    { nonce: 3, balance: '0' },
    { nonce: 0, balance: '1000000000000000000' }
  ])
  expect(posts).toHaveLength(1)
  expect(posts[0][1].map(request => [request.method, request.params])).toEqual([
    ['eth_getTransactionCount', [addresses[0], 'latest']],
    ['eth_getBalance', [addresses[0], 'latest']],
    ['eth_getTransactionCount', [addresses[1], 'latest']],
    ['eth_getBalance', [addresses[1], 'latest']]
  ])
  // A node that cannot answer hands the read to the next one.
  answer = 'a-down'
  posts.length = 0
  expect(await reader.getAccounts(addresses)).toHaveLength(2)
  expect(posts.map(([host]) => host)).toEqual(['a.test', 'b.test'])
  // A node that answers part of it with an error fails the whole read.
  answer = 'refused'
  await expect(reader.getAccounts(addresses)).rejects.toThrow('eth_getBalance failed')
})

test('the BSC reader moves on from a node that cannot answer, and skips it for a minute', async () => {
  let clock = 1_000_000
  let aDown = true
  const { reader, asked } = fakeNodes(
    host => (host === 'a.test' && aDown ? 'down' : { result: '0x10' }),
    () => clock
  )
  expect(await reader.getGasPrice()).toBe('16')
  expect(asked.splice(0)).toEqual(['a.test', 'b.test'])
  clock += 59_000
  await reader.getGasPrice()
  expect(asked.splice(0)).toEqual(['b.test'])
  aDown = false
  clock += 1_000
  await reader.getGasPrice()
  expect(asked.splice(0)).toEqual(['a.test'])
})

test('a non-retryable request failure neither switches nodes nor cools down the first node', async () => {
  const failure = Object.assign(new TypeError('Request blocked'), { retryable: false })
  const { reader, asked } = fakeNodes((_, request) => {
    if (request.method === 'eth_getTransactionReceipt') throw failure
    return { result: '0x10' }
  })
  await expect(reader.getReceipt('0x01')).rejects.toBe(failure)
  expect(asked.splice(0)).toEqual(['a.test'])
  expect(await reader.getGasPrice()).toBe('16')
  expect(asked).toEqual(['a.test'])
})

test('the BSC reader takes a revert as the answer, and a node short of the method or block as its failing', async () => {
  const target = evmAddress('target')
  const failing = [
    { error: { code: -32000, message: 'header not found' } },
    { error: { code: -32601, message: 'the method eth_simulateV1 does not exist' } },
    { error: { code: -32005, message: 'limit exceeded' } },
    'busy'
  ]
  for (const failure of failing) {
    const { reader, asked } = fakeNodes(host => (host === 'a.test' ? failure : { result: '0x' }))
    await expect(reader.call(target, '0x70a08231', 1_000n)).resolves.toBe('0x')
    expect(asked).toEqual(['a.test', 'b.test'])
  }
  const { reader, asked } = fakeNodes(() => ({
    error: { code: 3, message: 'execution reverted: Disabled' }
  }))
  // The revert is the answer, and the error says so without quoting the node.
  const reverted = await reader
    .estimateGas({ from: evmAddress('leg'), to: target, value: '0', data: '0x' })
    .catch(error => error)
  expect(reverted.message).toBe('eth_estimateGas failed')
  expect(asked).toEqual(['a.test'])
  // Every node failing is the node's failure, not the trade's.
  const down = fakeNodes(() => 'down')
  await expect(
    down.reader.simulate({ from: evmAddress('leg'), block: 1n, blocks: [[]] })
  ).rejects.toBeInstanceOf(EvmSimulationUnavailableError)
})

test('a BSC transaction goes to every node and is sent once any node takes it', async () => {
  let respond = () => ({ result: '0x01' })
  const { reader, asked } = fakeNodes((host, body) => {
    expect(body).toMatchObject({ method: 'eth_sendRawTransaction', params: ['0xsigned'] })
    return respond(host)
  })
  await reader.broadcast('0xsigned')
  expect(asked.splice(0).sort()).toEqual(['a.test', 'b.test'])
  // A node that already holds it, as another passed it on, took it.
  respond = host =>
    host === 'b.test' ? { error: { code: -32000, message: 'already known' } } : 'down'
  await reader.broadcast('0xsigned')
  respond = host =>
    host === 'a.test' ? { error: { code: -32000, message: 'nonce too low' } } : { result: '0x01' }
  await reader.broadcast('0xsigned')
  // Every node refused it, so none holds it.
  respond = host => ({
    error: {
      code: -32000,
      message: host === 'a.test' ? 'nonce too low' : 'replacement underpriced'
    }
  })
  await expect(reader.broadcast('0xsigned')).rejects.toBeInstanceOf(EvmTransactionRejectedError)
  // A node that did not answer may have taken it, so that is not a refusal.
  respond = host =>
    host === 'a.test' ? { error: { code: -32000, message: 'insufficient funds' } } : 'down'
  const unsure = await reader.broadcast('0xsigned').catch(error => error)
  expect(unsure).toBeInstanceOf(Error)
  expect(unsure).not.toBeInstanceOf(EvmTransactionRejectedError)
})

test('the BSC reader reuses a head it read less than a second ago', async () => {
  let clock = 0
  let head = 100
  const { reader, asked } = fakeNodes(
    () => ({ result: `0x${head.toString(16)}` }),
    () => clock
  )
  expect(await reader.blockNumber()).toBe(100n)
  head = 101
  clock += 999
  expect(await reader.blockNumber()).toBe(100n)
  clock += 1
  expect(await reader.blockNumber()).toBe(101n)
  expect(asked).toEqual(['a.test', 'a.test'])
})

test('the BSC reader simulates on a pinned block and counts the BNB paid to the sender', async () => {
  const requests = []
  let answer
  const reader = createEvmJsonRpcReader({
    rpcUrls: ['https://bsc.test'],
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, ...answer }) }
    }
  })
  const from = evmAddress('reader-leg')
  const topic = address => `0x${address.slice(2).padStart(64, '0')}`
  const transfer = (to, wei, address = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE') => ({
    address,
    topics: [
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      topic(evmAddress('router')),
      topic(to)
    ],
    data: `0x${word(wei)}`
  })
  answer = {
    result: [
      {
        calls: [
          { status: '0x1', returnData: '0x', gasUsed: '0xb3b0', logs: [] },
          {
            status: '0x1',
            returnData: '0x',
            gasUsed: '0x30d40',
            logs: [
              transfer(from, 700n),
              transfer(from, 50n),
              // BNB to someone else, and a token transfer to the sender, are not the sender's BNB.
              transfer(evmAddress('else'), 9_000n),
              transfer(from, 5_000n, evmAddress('some-token'))
            ]
          }
        ]
      },
      {
        calls: [
          {
            status: '0x0',
            returnData: '0x',
            gasUsed: '0x7530',
            logs: [],
            error: { code: 3, message: 'execution reverted: Slippage' }
          }
        ]
      }
    ]
  }
  const plan = { to: evmAddress('target'), value: '12', data: '0xabcdef' }
  const result = await reader.simulate({ from, block: 1_000n, blocks: [[plan, plan], [plan]] })
  expect(result).toEqual([
    [
      { success: true, returnData: '0x', gasUsed: 46_000n, nativeIn: 0n },
      { success: true, returnData: '0x', gasUsed: 200_000n, nativeIn: 750n }
    ],
    [{ success: false, returnData: '0x', gasUsed: 30_000n, nativeIn: 0n }]
  ])
  expect(requests.at(-1)).toMatchObject({
    method: 'eth_simulateV1',
    params: [
      {
        blockStateCalls: [
          {
            calls: [
              { from, to: plan.to, value: '0xc', data: '0xabcdef', gas: '0x2dc6c0' },
              { from, to: plan.to, value: '0xc', data: '0xabcdef', gas: '0x2dc6c0' }
            ]
          },
          { calls: [{ from, to: plan.to, value: '0xc', data: '0xabcdef', gas: '0x2dc6c0' }] }
        ],
        validation: false,
        traceTransfers: true
      },
      '0x3e8'
    ]
  })

  // Reads in the same plan see the same block.
  answer = { result: '0x' }
  await reader.call(plan.to, '0x70a08231', 1_000n)
  expect(requests.at(-1).params).toEqual([{ to: plan.to, data: '0x70a08231' }, '0x3e8'])

  // A sender short of the value is the trade's failure; anything else is the node's.
  answer = { error: { code: -38014, message: 'insufficient funds for gas * price + value' } }
  await expect(reader.simulate({ from, block: 1_000n, blocks: [[plan]] })).rejects.toThrow(
    'does not hold enough BNB'
  )
  answer = { error: { code: -32601, message: 'the method eth_simulateV1 does not exist' } }
  await expect(reader.simulate({ from, block: 1_000n, blocks: [[plan]] })).rejects.toBeInstanceOf(
    EvmSimulationUnavailableError
  )
  answer = { result: [{ calls: [] }] }
  await expect(reader.simulate({ from, block: 1_000n, blocks: [[plan]] })).rejects.toBeInstanceOf(
    EvmSimulationUnavailableError
  )
})
