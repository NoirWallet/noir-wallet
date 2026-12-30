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
  await expect(read()).rejects.toBe(failure)
  expect(calls).toEqual(Array(4).fill(endpoints[0].url))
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

test('a broadcast keeps the full timeout instead of splitting it across endpoints', async () => {
  const endpoints = [
    { url: 'https://one.example' },
    { url: 'https://two.example' },
    { url: 'https://three.example' }
  ]
  const started = Date.now()
  let answeredAt = 0
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async (_url, init) => {
      const signal = init?.signal
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          answeredAt = Date.now()
          resolve(undefined)
        }, 500)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(signal.reason)
          },
          { once: true }
        )
      })
      return Response.json({ jsonrpc: '2.0', id: 1, result: { hash: 'ok' } })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('broadcast_tx_commit'), {
      ...requestOptions,
      timeoutMs: 900
    })
  ).resolves.toHaveProperty('body.result.hash', 'ok')
  expect(answeredAt - started).toBeGreaterThan(400)
})

test('a hung endpoint yields before the overall deadline so the next endpoint can answer', async () => {
  const calls = []
  const started = Date.now()
  let secondRequestedAt = 0
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async (url, init) => {
      calls.push(url)
      if (url === endpoints[0].url) {
        const signal = init?.signal
        await new Promise((resolve, reject) => {
          if (!signal) {
            reject(new Error('missing abort signal'))
            return
          }
          if (signal.aborted) {
            reject(signal.reason)
            return
          }
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        return new Response(null, { status: 500 })
      }
      secondRequestedAt = Date.now()
      return Response.json({ jsonrpc: '2.0', id: 1, result: 7 })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), { ...requestOptions, timeoutMs: 400 })
  ).resolves.toHaveProperty('body.result', 7)
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
  expect(secondRequestedAt - started).toBeLessThan(400)
})

test('shares a cooldown across clients and returns to the primary when it ends', async () => {
  const calls = []
  let now = 1_000_000
  let primaryLimited = true
  const health = { blockedUntil: new Map(), now: () => now }
  const fetcher = async url => {
    calls.push(url)
    if (url === endpoints[0].url && primaryLimited) {
      return new Response(null, { status: 429, headers: { 'Retry-After': '15' } })
    }
    return Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
  }
  const first = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)
  const second = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)

  await expect(
    first(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])

  calls.length = 0
  await expect(
    second(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls).toEqual([endpoints[1].url])

  now += 15_000
  primaryLimited = false
  calls.length = 0
  await expect(
    second(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls).toEqual([endpoints[0].url])
})

test('a JSON-RPC rate limit cools that endpoint for the next client', async () => {
  const calls = []
  const health = { blockedUntil: new Map(), now: () => 0 }
  const fetcher = async url => {
    calls.push(url)
    return url === endpoints[0].url
      ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limit' } })
      : Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
  }
  const first = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)
  const second = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)

  await expect(
    first(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  calls.length = 0
  await expect(
    second(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls).toEqual([endpoints[1].url])
})

test('caps Retry-After and uses the default cooldown when it is unparseable', async () => {
  const calls = []
  let now = 5_000_000
  const health = { blockedUntil: new Map(), now: () => now }
  const fetcher = async url => {
    calls.push(url)
    const retryAfter = url === endpoints[0].url ? '1000' : 'soon'
    return new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } })
  }
  const rpcFetch = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)
  const again = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)

  await expect(rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'RPC endpoint returned an invalid or unavailable response'
  )
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])

  calls.length = 0
  now += 60_000
  await expect(again(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'RPC endpoint returned an invalid or unavailable response'
  )
  expect(calls).toEqual([endpoints[1].url])

  calls.length = 0
  now += 240_000
  await expect(again(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'RPC endpoint returned an invalid or unavailable response'
  )
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
})

test('a server error does not cool the endpoint for the next client', async () => {
  const calls = []
  const health = { blockedUntil: new Map(), now: () => 0 }
  const fetcher = async url => {
    calls.push(url)
    return url === endpoints[0].url
      ? new Response(null, { status: 500 })
      : Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
  }
  const first = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)
  const second = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)

  await expect(
    first(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  calls.length = 0
  await expect(
    second(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls[0]).toBe(endpoints[0].url)
})

test('reads a live endpoint list so a later backup can take a 429', async () => {
  const calls = []
  let pool = [{ url: 'https://primary.example' }]
  const rpcFetch = createJsonRpcFailoverFetch(
    () => pool,
    async () => {},
    async url => {
      calls.push(url)
      return url === 'https://primary.example'
        ? new Response(null, { status: 429 })
        : Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
    },
    { blockedUntil: new Map(), now: () => 0 }
  )

  await expect(
    rpcFetch('https://primary.example', request('getBalance'), requestOptions)
  ).rejects.toThrow('RPC endpoint returned an invalid or unavailable response')
  expect(calls).toEqual(['https://primary.example'])

  pool = [{ url: 'https://primary.example' }, { url: 'https://backup.example' }]
  calls.length = 0
  await expect(
    rpcFetch('https://primary.example', request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(calls).toEqual(['https://backup.example'])
})

test('does not send when every endpoint is cooling down', async () => {
  const calls = []
  let now = 0
  const health = { blockedUntil: new Map(), now: () => now }
  const fetcher = async url => {
    calls.push(url)
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
  }
  const rpcFetch = createJsonRpcFailoverFetch(endpoints, async () => {}, fetcher, health)

  await expect(rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'RPC endpoint returned an invalid or unavailable response'
  )
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
  calls.length = 0
  await expect(rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'All RPC endpoints are unavailable'
  )
  expect(calls).toEqual([])
  now = 60_000
  calls.length = 0
  await expect(rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'RPC endpoint returned an invalid or unavailable response'
  )
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
})

test('attests one URL once while calls overlap', async () => {
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const attestations = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async url => {
      attestations.push(url)
      await gate
    },
    async () => Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
  )

  const pending = Promise.all([
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions),
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ])
  expect(attestations).toEqual([endpoints[0].url])
  release()
  await expect(pending).resolves.toHaveLength(2)
})

test('retries attestation after a failure', async () => {
  let fail = true
  const attestations = []
  const rpcFetch = createJsonRpcFailoverFetch(
    [endpoints[0]],
    async url => {
      attestations.push(url)
      if (fail) throw new Error('wrong chain')
    },
    async () => Response.json({ jsonrpc: '2.0', id: 1, result: 1 })
  )

  await expect(rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)).rejects.toThrow(
    'wrong chain'
  )
  fail = false
  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), requestOptions)
  ).resolves.toHaveProperty('body.result', 1)
  expect(attestations).toEqual([endpoints[0].url, endpoints[0].url])
})

test('every hung endpoint still reports the caller deadline', async () => {
  const calls = []
  const rpcFetch = createJsonRpcFailoverFetch(
    endpoints,
    async () => {},
    async (url, init) => {
      calls.push(url)
      const signal = init?.signal
      await new Promise((resolve, reject) => {
        if (!signal) {
          reject(new Error('missing abort signal'))
          return
        }
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      return new Response(null, { status: 500 })
    }
  )

  await expect(
    rpcFetch(endpoints[0].url, request('getBalance'), { ...requestOptions, timeoutMs: 400 })
  ).rejects.toThrow('Request timed out after 400ms')
  expect(calls).toEqual([endpoints[0].url, endpoints[1].url])
})
