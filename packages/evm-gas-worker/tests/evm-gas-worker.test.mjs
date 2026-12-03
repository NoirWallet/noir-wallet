import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { SPONSORED_CALL_SELECTORS } from '../src/calldata.ts'
import { handleEvmGasRequest } from '../src/index.ts'
import { EVM_GAS_POLICY_CHAINS, EVM_GAS_POLICY_PROTOCOL } from '../src/policy.ts'

const KEY = 'test-pimlico-key-do-not-leak'
const ORIGIN = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const CHAIN = '84532'
const ENTRY = EVM_GAS_POLICY_PROTOCOL.entryPoint
const DELEGATE = EVM_GAS_POLICY_PROTOCOL.delegate
const PAYMASTER = EVM_GAS_POLICY_PROTOCOL.paymaster
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const SENDER = '0x2222222222222222222222222222222222222222'
const HASH = `0x${'ab'.repeat(32)}`
const SIGNATURE = `0x${'11'.repeat(65)}`

const TRANSFER_CALL = `0xb61d27f6000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000`
const NATIVE_CALL = `0xb61d27f60000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000000`
const APPROVE_AND_TRANSFER = `0x34fcd5be0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000120000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044095ea7b3000000000000000000000000888888888888ec68a58ab8094cc1ad20ba3d240200000000000000000000000000000000000000000000000000000000000003e800000000000000000000000000000000000000000000000000000000000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000`
const RESET_AND_TRANSFER = `0x34fcd5be00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000001400000000000000000000000000000000000000000000000000000000000000220000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044095ea7b3000000000000000000000000888888888888ec68a58ab8094cc1ad20ba3d2402000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044095ea7b3000000000000000000000000888888888888ec68a58ab8094cc1ad20ba3d240200000000000000000000000000000000000000000000000000000000000003e800000000000000000000000000000000000000000000000000000000000000000000000000000000036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000`

function userOp(overrides = {}) {
  return {
    sender: SENDER,
    nonce: '0x1',
    callData: TRANSFER_CALL,
    callGasLimit: '0x10000',
    verificationGasLimit: '0x20000',
    preVerificationGas: '0x3000',
    maxFeePerGas: '0x10',
    maxPriorityFeePerGas: '0x1',
    paymaster: PAYMASTER,
    paymasterVerificationGasLimit: '0x4000',
    paymasterPostOpGasLimit: '0x5000',
    paymasterData: '0xabcd',
    signature: SIGNATURE,
    ...overrides
  }
}

function rpc(method, params, id = 1) {
  return { jsonrpc: '2.0', id, method, params }
}

function env(overrides = {}) {
  return {
    PIMLICO_API_KEY: KEY,
    ALLOWED_ORIGINS: ORIGIN,
    GAS_RATE_LIMITER: { limit: async () => ({ success: true }) },
    GAS_SEND_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides
  }
}

function request(body, { chain = CHAIN, origin = ORIGIN, method = 'POST', headers = {} } = {}) {
  return new Request(`https://gas.example/v1/chains/${chain}/rpc`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(origin ? { origin } : {}),
      ...headers
    },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

function jsonResult(result, id = 1, status = 200, headers = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

async function capture(t) {
  const lines = []
  const original = console.info
  console.info = line => lines.push(String(line))
  t.after(() => {
    console.info = original
  })
  return lines
}

function assertNoSecret(value, lines = []) {
  const serialized = `${value}\n${lines.join('\n')}`
  assert.equal(serialized.includes(KEY), false)
  assert.equal(serialized.toLowerCase().includes('api.pimlico.io'), false)
}

test('hardcoded selectors match the canonical signatures', () => {
  assert.deepEqual(SPONSORED_CALL_SELECTORS, {
    execute: '0xb61d27f6',
    executeBatch: '0x34fcd5be',
    approve: '0x095ea7b3',
    transfer: '0xa9059cbb'
  })
})

test('production wrangler config has no route, fault injection, or history rate-limit namespace', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.json', import.meta.url), 'utf8'))
  assert.equal(config.name, 'noir-evm-gas-worker')
  assert.equal(config.workers_dev, false)
  assert.equal(config.routes, undefined)
  assert.equal(JSON.stringify(config).includes('zknoir.com'), false)
  assert.equal(config.vars.FAULT_INJECT, undefined)
  assert.equal(config.vars.WORKER_ENV, undefined)
  assert.deepEqual(config.secrets.required, ['PIMLICO_API_KEY'])
  assert.equal(config.env.local.vars.WORKER_ENV, 'local')
  assert.equal(config.env.local.vars.FAULT_INJECT, '')
  assert.equal(config.env.local.vars.ALLOWED_ORIGINS, '')
  assert.equal(JSON.stringify(config).includes('8787'), false)
  const namespaces = config.ratelimits.map(binding => binding.namespace_id)
  assert.deepEqual(namespaces, ['61337011', '61337012'])
  assert.equal(namespaces.includes('61337001'), false)
  assert.deepEqual(
    config.env.local.ratelimits.map(binding => binding.name),
    ['GAS_RATE_LIMITER', 'GAS_SEND_RATE_LIMITER']
  )
})

test('rejects illegal token, delegate, entry point, paymaster, and call data', async t => {
  const lines = await capture(t)
  const calls = []
  const fetchImpl = async () => {
    calls.push('upstream')
    return jsonResult(HASH)
  }
  const cases = [
    {
      name: 'token',
      body: rpc('pm_getPaymasterStubData', [
        userOp(),
        ENTRY,
        '0x14a34',
        { token: `0x${'4'.repeat(40)}` }
      ])
    },
    {
      name: 'delegate',
      body: rpc('eth_sendUserOperation', [
        userOp({
          eip7702Auth: {
            address: SENDER,
            chainId: '0x14a34',
            nonce: '0x1',
            r: `0x${'1'.repeat(64)}`,
            s: `0x${'2'.repeat(64)}`,
            yParity: '0x1'
          }
        }),
        ENTRY
      ])
    },
    {
      name: 'entryPoint',
      body: rpc('eth_sendUserOperation', [userOp(), '0x0000000071727De22E5E9d8BAf0edAc6f37da032'])
    },
    {
      name: 'paymaster',
      body: rpc('eth_sendUserOperation', [
        userOp({ paymaster: '0x777777777777AeC03fd955926DbF81597e66834C' }),
        ENTRY
      ])
    },
    {
      name: 'callData',
      body: rpc('eth_sendUserOperation', [userOp({ callData: '0xdeadbeef' }), ENTRY])
    },
    {
      name: 'chain-zero',
      body: rpc('eth_estimateUserOperationGas', [
        userOp({
          eip7702Auth: {
            address: DELEGATE,
            chainId: '0x0',
            nonce: '0x1',
            r: `0x${'1'.repeat(64)}`,
            s: `0x${'2'.repeat(64)}`
          }
        }),
        ENTRY
      ])
    }
  ]
  for (const entry of cases) {
    const response = await handleEvmGasRequest(request(entry.body), env(), { fetch: fetchImpl })
    const payload = await response.json()
    assert.equal(response.status, 403, entry.name)
    assert.equal(payload.code, 'policy-rejected', entry.name)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assertNoSecret(JSON.stringify(payload), lines)
  }
  assert.equal(calls.length, 0)
})

const INIT_CODE_FACTORY = '0x7702'

function delegation(overrides = {}) {
  return {
    address: DELEGATE,
    chainId: '0x14a34',
    nonce: '0x1',
    r: `0x${'1'.repeat(64)}`,
    s: `0x${'2'.repeat(64)}`,
    yParity: '0x1',
    ...overrides
  }
}

test('accepts a first delegation only when the initCode marker matches the authorization', async () => {
  const seen = []
  const fetchImpl = async (_url, init) => {
    seen.push(JSON.parse(init.body))
    return jsonResult(HASH)
  }
  const accepted = await handleEvmGasRequest(
    request(
      rpc('eth_sendUserOperation', [
        userOp({
          factory: INIT_CODE_FACTORY,
          factoryData: '0x',
          eip7702Auth: delegation()
        }),
        ENTRY
      ])
    ),
    env(),
    { fetch: fetchImpl }
  )
  assert.equal(accepted.status, 200)
  assert.equal(seen[0].params[0].factory, INIT_CODE_FACTORY)
  assert.equal(seen[0].params[0].factoryData, '0x')
  assert.equal(seen[0].params[0].eip7702Auth.address, DELEGATE)

  const rejected = [
    userOp({ eip7702Auth: delegation() }),
    userOp({ factory: INIT_CODE_FACTORY, factoryData: '0x' }),
    userOp({
      factory: '0x7702000000000000000000000000000000000000',
      factoryData: '0x',
      eip7702Auth: delegation()
    }),
    userOp({
      factory: '0x1111111111111111111111111111111111111111',
      factoryData: '0x',
      eip7702Auth: delegation()
    }),
    userOp({
      factory: INIT_CODE_FACTORY,
      factoryData: '0x1234',
      eip7702Auth: delegation()
    })
  ]
  for (const operation of rejected) {
    const response = await handleEvmGasRequest(
      request(rpc('eth_sendUserOperation', [operation, ENTRY])),
      env(),
      { fetch: fetchImpl }
    )
    assert.equal(response.status, 403)
    assert.equal((await response.json()).code, 'policy-rejected')
  }
  assert.equal(seen.length, 1)
})

test('accepts a whitelisted transfer, approve batch, reset batch, and native transfer', async () => {
  const seen = []
  const fetchImpl = async (_url, init) => {
    seen.push(JSON.parse(init.body).method)
    return jsonResult(HASH)
  }
  for (const callData of [TRANSFER_CALL, APPROVE_AND_TRANSFER, RESET_AND_TRANSFER, NATIVE_CALL]) {
    const response = await handleEvmGasRequest(
      request(rpc('eth_sendUserOperation', [userOp({ callData }), ENTRY])),
      env(),
      { fetch: fetchImpl }
    )
    assert.equal(response.status, 200)
    assert.equal((await response.json()).result, HASH)
  }
  assert.equal(seen.length, 4)
})

test('rejects a batch request and an oversized body', async t => {
  const lines = await capture(t)
  const fetchImpl = async () => {
    throw new Error('upstream should not be called')
  }
  const batch = await handleEvmGasRequest(
    request([rpc('eth_sendUserOperation', [userOp(), ENTRY])]),
    env(),
    { fetch: fetchImpl }
  )
  assert.equal(batch.status, 400)
  assert.deepEqual(await batch.json(), {
    code: 'invalid-request',
    message: 'Batch requests are not supported'
  })

  const oversized = await handleEvmGasRequest(request(`{${' '.repeat(32 * 1024)}}`), env(), {
    fetch: fetchImpl
  })
  assert.equal(oversized.status, 413)
  assert.equal((await oversized.json()).code, 'payload-too-large')
  assert.equal(oversized.headers.get('cache-control'), 'no-store')
  assertNoSecret(lines.join('\n'))
})

test('maps upstream failures, timeouts, and rate limits without retrying', async t => {
  const lines = await capture(t)
  let calls = 0
  const rejected = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env(),
    {
      fetch: async () => {
        calls += 1
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: {
              code: -32500,
              message: `AA23 reverted at https://api.pimlico.io/v2/84532/rpc?apikey=${KEY}`
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    }
  )
  const rejectedBody = await rejected.json()
  assert.equal(rejected.status, 400)
  assert.equal(rejectedBody.code, 'upstream-rejected')
  assert.match(rejectedBody.message, /AA23/)
  assertNoSecret(JSON.stringify(rejectedBody), lines)

  calls = 0
  const unavailable = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env(),
    {
      fetch: async () => {
        calls += 1
        return new Response('nope', { status: 500 })
      }
    }
  )
  assert.equal(unavailable.status, 502)
  assert.equal((await unavailable.json()).code, 'upstream-unavailable')
  assert.equal(calls, 1)

  const timedOut = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env(),
    {
      timeouts: { pimlico_getUserOperationGasPrice: 20 },
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          calls += 1
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
        })
    }
  )
  assert.equal(timedOut.status, 504)
  assert.deepEqual(await timedOut.json(), {
    code: 'upstream-timeout',
    message: 'Upstream request timed out'
  })

  const limited = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env(),
    {
      fetch: async () => {
        calls += 1
        return new Response('slow down', { status: 429, headers: { 'retry-after': '7' } })
      }
    }
  )
  const limitedText = await limited.text()
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '7')
  assert.deepEqual(JSON.parse(limitedText), {
    code: 'upstream-rate-limited',
    message: 'Upstream rate limit exceeded'
  })
  assertNoSecret(limitedText, lines)
})

test('local fault injection can force a timeout or 429 and is ignored outside local', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResult({
      slow: { maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1' },
      standard: { maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x2' },
      fast: { maxFeePerGas: '0x3', maxPriorityFeePerGas: '0x3' }
    })
  }
  const timeout = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env({ WORKER_ENV: 'local', FAULT_INJECT: 'timeout' }),
    { fetch: fetchImpl }
  )
  assert.equal(timeout.status, 504)
  assert.equal((await timeout.json()).code, 'upstream-timeout')
  assert.equal(calls, 0)

  const limited = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env({ WORKER_ENV: 'local', FAULT_INJECT: '429' }),
    { fetch: fetchImpl }
  )
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '3')
  assert.equal(calls, 0)

  const ignored = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env({ FAULT_INJECT: 'timeout' }),
    { fetch: fetchImpl }
  )
  assert.equal(ignored.status, 200)
  assert.equal(calls, 1)
})

test('never returns the API key in a body, header, or log', async t => {
  const lines = await capture(t)
  let requestedUrl = ''
  const response = await handleEvmGasRequest(
    request(rpc('eth_getUserOperationReceipt', [HASH])),
    env(),
    {
      fetch: async url => {
        requestedUrl = String(url)
        return jsonResult({
          userOpHash: HASH,
          entryPoint: ENTRY.toLowerCase(),
          sender: SENDER,
          nonce: '0x1',
          paymaster: PAYMASTER,
          actualGasCost: '0x10',
          actualGasUsed: '0x20',
          success: false,
          reason: `boom ${KEY} https://api.pimlico.io/secret`,
          receipt: { transactionHash: HASH, status: '0x0' },
          leaked: KEY
        })
      }
    }
  )
  const text = await response.text()
  assert.equal(response.status, 200)
  assert.match(requestedUrl, /api\.pimlico\.io/)
  assert.equal(requestedUrl.includes(KEY), true)
  assertNoSecret(text, lines)
  assert.equal(
    [...response.headers.values()].some(value => value.includes(KEY)),
    false
  )
  const payload = JSON.parse(text)
  assert.equal(payload.result.paymaster, PAYMASTER)
  assert.equal(payload.result.leaked, undefined)
  assert.equal(payload.result.reason.includes(KEY), false)
})

test('uses the stricter limiter for eth_sendUserOperation and requires an allowlisted origin', async () => {
  let general = 0
  let send = 0
  const limited = await handleEvmGasRequest(
    request(rpc('eth_sendUserOperation', [userOp(), ENTRY])),
    env({
      GAS_RATE_LIMITER: {
        limit: async () => {
          general += 1
          return { success: true }
        }
      },
      GAS_SEND_RATE_LIMITER: {
        limit: async () => {
          send += 1
          return { success: false }
        }
      }
    }),
    { fetch: async () => jsonResult(HASH) }
  )
  assert.equal(limited.status, 429)
  assert.equal(general, 1)
  assert.equal(send, 1)

  const missingOrigin = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', []), { origin: '' }),
    env()
  )
  assert.equal(missingOrigin.status, 403)
  assert.equal((await missingOrigin.json()).code, 'origin-rejected')

  const health = await handleEvmGasRequest(new Request('https://gas.example/v1/health'), env())
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { ok: true })
  assert.equal(health.headers.get('cache-control'), 'no-store')
  assert.equal(health.headers.get('access-control-allow-origin'), null)

  const gasPrice = {
    slow: { maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1' },
    standard: { maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1' },
    fast: { maxFeePerGas: '0x3', maxPriorityFeePerGas: '0x1' }
  }
  const localExtension = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env({ WORKER_ENV: 'local', ALLOWED_ORIGINS: '' }),
    { fetch: async () => jsonResult(gasPrice) }
  )
  assert.equal(localExtension.status, 200)
  assert.equal(localExtension.headers.get('access-control-allow-origin'), ORIGIN)

  const localLoopback = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', []), {
      origin: 'http://localhost:8788'
    }),
    env({ WORKER_ENV: 'local', ALLOWED_ORIGINS: '' }),
    { fetch: async () => jsonResult(gasPrice) }
  )
  assert.equal(localLoopback.status, 200)

  const closed = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationGasPrice', [])),
    env({ ALLOWED_ORIGINS: '' })
  )
  assert.equal(closed.status, 503)
  assert.equal((await closed.json()).code, 'unavailable')
})

test('does not expose pimlico_getSupportedTokens and checks quote tokens and user operation hashes', async () => {
  const hidden = await handleEvmGasRequest(request(rpc('pimlico_getSupportedTokens', [])), env(), {
    fetch: async () => jsonResult([])
  })
  assert.equal(hidden.status, 400)
  assert.equal((await hidden.json()).code, 'method-not-allowed')

  const quotes = await handleEvmGasRequest(
    request(
      rpc('pimlico_getTokenQuotes', [{ tokens: [USDC, `0x${'5'.repeat(40)}`] }, ENTRY, '0x14a34'])
    ),
    env(),
    { fetch: async () => jsonResult({ quotes: [] }) }
  )
  assert.equal(quotes.status, 403)

  const hash = await handleEvmGasRequest(
    request(rpc('pimlico_getUserOperationStatus', ['0x1234'])),
    env(),
    { fetch: async () => jsonResult({ status: 'not_found', transactionHash: null }) }
  )
  assert.equal(hash.status, 403)
  assert.equal((await hash.json()).message, 'User operation hash is not allowed')
})

test('paymaster stub gas limits are optional and malformed quantities are rejected', async () => {
  const body = rpc('pm_getPaymasterStubData', [
    userOp(),
    ENTRY,
    '0x14a34',
    { token: USDC }
  ])
  const stub = await handleEvmGasRequest(request(body), env(), {
    fetch: async () =>
      jsonResult({
        paymaster: PAYMASTER,
        paymasterData: '0x0300',
        paymasterPostOpGasLimit: '0x10d7e'
      })
  })
  assert.equal(stub.status, 200)
  assert.deepEqual((await stub.json()).result, {
    paymaster: PAYMASTER,
    paymasterData: '0x0300',
    paymasterPostOpGasLimit: '0x10d7e'
  })

  const malformed = await handleEvmGasRequest(request(body), env(), {
    fetch: async () =>
      jsonResult({
        paymaster: PAYMASTER,
        paymasterData: '0x0300',
        paymasterVerificationGasLimit: 'fast'
      })
  })
  assert.equal(malformed.status, 502)
  assert.equal((await malformed.json()).code, 'upstream-unavailable')
})

test('policy token addresses stay grouped by chain', () => {
  const chainIds = [...EVM_GAS_POLICY_CHAINS.mainnet, ...EVM_GAS_POLICY_CHAINS.testnet].map(
    chain => chain.chainId
  )
  assert.deepEqual(chainIds, [
    'eip155:1',
    'eip155:8453',
    'eip155:42161',
    'eip155:137',
    'eip155:56',
    'eip155:84532',
    'eip155:11155111',
    'eip155:421614',
    'eip155:80002'
  ])
  assert.equal(
    EVM_GAS_POLICY_CHAINS.testnet.some(chain => chain.numericChainId === '97'),
    false
  )
  const base = EVM_GAS_POLICY_CHAINS.mainnet.find(chain => chain.chainId === 'eip155:8453')
  assert.equal(base.tokens[1].address, '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2')
  const bnb = EVM_GAS_POLICY_CHAINS.mainnet.find(chain => chain.chainId === 'eip155:56')
  assert.deepEqual(
    bnb.tokens.map(token => ({ symbol: token.symbol, decimals: token.decimals })),
    [{ symbol: 'USDT', decimals: 18 }]
  )
})
