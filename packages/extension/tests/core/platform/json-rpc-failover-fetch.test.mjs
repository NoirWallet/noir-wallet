import { test } from 'node:test'
import { expect } from '@playwright/test'
import { SOLANA_NETWORKS } from '../../../src/config/networks.ts'
import { createJsonRpcFailoverFetch } from '../../../src/infrastructure/chains/json-rpc-failover-fetch.ts'
import { createSolanaRpcClient } from '../../../src/infrastructure/chains/solana/solana-rpc-client.ts'
import { FetchError } from '../../../src/lib/fetch/errors.ts'

const endpoints = [{ url: 'https://primary.example' }, { url: 'https://backup.example' }]
const request = method => ({ jsonrpc: '2.0', id: 1, method, params: [] })
const requestOptions = { timeoutMs: 1000, maxBytes: 1024, decode: response => response }

test('stops failover on transport failures during attestation and reads', async () => {
  const failure = new Error('RPC request failed', { cause: FetchError.transport('unknown') })
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async url => {
      calls.push(url)
      if (calls.length === 1) throw failure
    },
    async url => {
      calls.push(url)
      throw failure
    }
  )
  const read = () => rpcFetch(endpoints[0].url, request('getSignatureStatuses'), requestOptions)
  await expect(read()).rejects.toBe(failure)
  await expect(read()).rejects.toBe(failure)
  expect(calls).toEqual([endpoints[0].url, endpoints[0].url, endpoints[0].url])
})

test('uses an attested backup after an endpoint failure and keeps it active', async () => {
  const calls = []
  const attestations = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async url => {
      attestations.push(url)
    },
    async url => {
      calls.push(url)
      return url === endpoints[0].url
        ? new Response(null, { status: 503 })
        : Response.json({ jsonrpc: '2.0', id: 1, result: 42 })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 42)
  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 42)
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url, endpoints[1].url])
  expect(attestations).toEqual([endpoints[0].url, endpoints[1].url])
})

test('moves past a 200 rate-limit response and a malformed response', async () => {
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async url => {
      calls.push(url)
      return url === endpoints[0].url
        ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limit' } })
        : Response.json({ jsonrpc: '2.0', id: 1, result: null })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', null)
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])

  const malformed = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async url =>
      url === endpoints[0].url
        ? new Response('<html>')
        : Response.json({ jsonrpc: '2.0', id: 1, result: 42 })
  )
  await expect(
    malformed(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 42)
})

test('applies the caller response limit before falling back to the next endpoint', async () => {
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async url => {
      calls.push(url)
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: url === endpoints[0].url ? 'x'.repeat(1024) : 42
      })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 42)
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
})

test('accepts only the matching first signature from concurrent Solana submissions', async () => {
  const bytes = Buffer.alloc(130)
  bytes[0] = 2
  bytes[64] = 1
  bytes[128] = 2
  const signed = bytes.toString('base64')
  const signature = `${'1'.repeat(63)}2`
  const calls = []
  const verified = new Set()
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async url => verified.add(url),
    async (url, init) => {
      expect(verified.has(url)).toBe(true)
      const body = JSON.parse(init.body)
      calls.push(body)
      if (url === endpoints[1].url) await new Promise(resolve => setImmediate(resolve))
      const result = url === endpoints[0].url ? `${'1'.repeat(63)}3` : signature
      return Response.json({ jsonrpc: '2.0', id: body.id, result })
    }
  )
  const client = createSolanaRpcClient(
    { chainId: SOLANA_NETWORKS.devnet.chainId, rpcUrl: endpoints[0].url },
    undefined,
    rpcFetch
  )
  await expect(client.broadcastSignedTransaction(signed)).resolves.toBe(signature)
  expect(calls).toHaveLength(2)
  expect(calls[0].params[0]).toBe(signed)
  expect(calls[1]).toEqual(calls[0])
})

test('skips a wrong-chain node but never repeats a submitted NEAR commit', async () => {
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    [...endpoints, { url: 'https://third.example' }],
    async url => {
      if (url === endpoints[0].url) throw new Error('wrong chain')
    },
    async url => {
      calls.push(url)
      throw new Error('connection lost')
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('broadcast_tx_commit'), requestOptions)
  ).rejects.toThrow('connection lost')
  expect(calls).toEqual([endpoints[1].url])
})
