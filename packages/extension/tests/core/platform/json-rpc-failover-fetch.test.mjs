import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createJsonRpcFailoverFetch } from '../../../src/infrastructure/chains/json-rpc-failover-fetch.ts'
import { FetchError } from '../../../src/lib/fetch/errors.ts'

const endpoints = [{ url: 'https://primary.example' }, { url: 'https://backup.example' }]
const request = method => ({ jsonrpc: '2.0', id: 1, method, params: [] })
const requestOptions = { timeoutMs: 1000, maxBytes: 1024 }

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

test('skips a wrong-chain node before broadcasting but never retries a submitted broadcast', async () => {
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async url => {
      if (url === endpoints[0].url) throw new Error('wrong chain')
    },
    async url => {
      calls.push(url)
      throw new Error('connection lost')
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('sendTransaction'), requestOptions)
  ).rejects.toThrow('connection lost')
  expect(calls).toEqual([endpoints[1].url])
})
