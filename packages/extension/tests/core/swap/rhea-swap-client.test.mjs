import { test } from 'node:test'
import { expect } from '@playwright/test'
import { mapEvmWalletRuntimeError } from '../../../src/background/evm-wallet-runtime-error.ts'
import { EvmTransactionError } from '../../../src/infrastructure/chains/evm/evm-transaction-builder.ts'
import { EvmSequentialSimulationRevertedError } from '../../../src/infrastructure/chains/evm/evm-rpc-client.ts'
import {
  createRheaSwapClient,
  getRheaSwapErrorMessage,
  getRheaSwapQuoteFailure,
  retrySwapRead,
  RheaSwapClientError
} from '../../../src/popup/services/rhea-swap-client.ts'
import { RHEA_SWAP_CHAIN_CATALOG } from '../../../src/core/services/rhea-swap/index.ts'
import {
  createEvmWalletClient,
  EvmWalletClientError
} from '../../../src/popup/services/evm-wallet-client.ts'
import {
  isSwapQuotePriceMoved,
  SWAP_SLIPPAGE_SUGGESTION
} from '../../../src/popup/services/swap-quote-error-message.ts'
import { RheaSwapApi } from '../../../src/services/swap/rhea-swap-api.ts'
import { FetchError } from '../../../src/lib/fetch/errors.ts'

test('does not retry a transport failure at either quote boundary', async () => {
  let attempts = 0
  const failure = FetchError.transport('unknown')
  const api = new RheaSwapApi({
    baseUrl: 'https://example.test',
    retry: { baseDelayMs: 0 },
    fetch: async () => {
      attempts++
      throw failure
    }
  })
  const read = () =>
    api.quote({}).catch(error => {
      expect(error.cause).toBe(failure)
      expect(error.retryable).toBe(false)
      const serialized = new RheaSwapClientError(error.message)
      expect(getRheaSwapQuoteFailure(serialized)).toEqual({
        message: error.message,
        retryable: false
      })
      throw serialized
    })
  await expect(retrySwapRead(read, () => true)).rejects.toBeInstanceOf(RheaSwapClientError)
  expect(attempts).toBe(1)
})

test('stops retrying a transient RHEA API error after the retry budget', async () => {
  let attempts = 0
  const api = new RheaSwapApi({
    baseUrl: 'https://example.test',
    retry: { maxRetries: 1, baseDelayMs: 0 },
    fetch: async () => {
      attempts += 1
      return Response.json({}, { status: 503 })
    }
  })

  await expect(api.quote({})).rejects.toMatchObject({
    code: 'HTTP_ERROR'
  })
  expect(attempts).toBe(2)
})

function token() {
  return {
    assetId: 'nep141:eth.omft.near',
    blockchain: 'eth',
    contractAddress: null,
    decimals: 18,
    icon: null,
    price: 1,
    priceUpdatedAt: '2026-09-02T00:00:00.000Z',
    symbol: 'ETH',
    rheaChainId: '1',
    tokenListChainId: 1,
    rheaAddress: 'nep141:eth.omft.near',
    isNative: true
  }
}

test('shows the useful minimum from RHEA quote and swap errors', () => {
  expect(
    getRheaSwapErrorMessage(new RheaSwapClientError('RHEA Swap returned an invalid response'))
  ).toBe('No route found. Try a different amount or token.')
  expect(
    getRheaSwapErrorMessage(new RheaSwapClientError('RHEA Swap build does not match its quote'))
  ).toBe('The swap details changed. Get a new quote.')
  expect(
    getRheaSwapErrorMessage(
      new RheaSwapClientError('Temporary swap limits: minimum swap amount is $1,000')
    )
  ).toBe('Minimum swap amount is $1,000.')
  expect(getRheaSwapErrorMessage(new Error('Minimum swap amount is $1,000'))).toBe(
    'Minimum swap amount is $1,000.'
  )
  expect(
    getRheaSwapErrorMessage(
      new EvmWalletClientError(
        'quote-expired',
        'RHEA Swap quote expired. Get a new quote and review it again.'
      )
    )
  ).toBe('Quote expired.')
  expect(isSwapQuotePriceMoved(new RheaSwapClientError('Slippage tolerance exceeded'))).toBe(false)
})

test('retries one invalid swap read and keeps a persistent runtime error out of the UI', async () => {
  const error = new EvmWalletClientError('invalid-response', 'Invalid EVM runtime result')
  let attempts = 0
  const read = async () => {
    attempts += 1
    if (attempts !== 2) throw error
    return '1000'
  }
  expect(await retrySwapRead(read, () => true)).toBe('1000')
  expect(attempts).toBe(2)
  await expect(retrySwapRead(read, () => true)).rejects.toBe(error)
  expect(attempts).toBe(4)
  for (const failure of [
    error,
    new RheaSwapClientError(error.message),
    new RheaSwapClientError('RHEA Swap returned an invalid response'),
    new Error('Intents Swap response is invalid'),
    new Error('The message port closed before a response was received.')
  ]) {
    expect(getRheaSwapQuoteFailure(failure)).toEqual({
      message: 'No route found. Try a different amount or token.',
      retryable: true
    })
  }
})

test('does not retry a business failure or a read for outdated swap inputs', async () => {
  const insufficientFunds = new EvmWalletClientError(
    'insufficient-funds',
    'The EVM balance is insufficient',
    '1'
  )
  const invalidResult = new EvmWalletClientError('invalid-response', 'Invalid EVM runtime result')
  let attempts = 0
  let current = true
  const read = error => async () => {
    attempts += 1
    throw error
  }
  await expect(retrySwapRead(read(insufficientFunds), () => current)).rejects.toBe(
    insufficientFunds
  )
  expect(
    getRheaSwapQuoteFailure(insufficientFunds, prepareContext('evm-prepare-contract-call'))
  ).toEqual({
    message: 'Not enough balance to cover the amount and network fee.',
    retryable: false,
    feeShortfall: true
  })
  expect(attempts).toBe(1)
  const pending = retrySwapRead(read(invalidResult), () => current)
  await Promise.resolve()
  current = false
  await expect(pending).rejects.toBe(invalidResult)
  expect(attempts).toBe(2)
})

function prepareContext(stage) {
  return {
    stage,
    ordinarySwap: true,
    quote: { router: 'provider', receivedAt: Date.now(), expiresAt: null },
    quoteKey: 'current',
    requestKey: 'current'
  }
}

test('distinguishes slippage from simulation failures without automatically re-quoting', () => {
  const build = prepareContext('rhea-prepare')
  const slippage = new RheaSwapClientError('Slippage tolerance exceeded')
  const noRoute = 'No route found. Try a different amount or token.'
  expect(getRheaSwapQuoteFailure(slippage, build)).toEqual({
    message: SWAP_SLIPPAGE_SUGGESTION,
    retryable: false
  })
  expect(getRheaSwapQuoteFailure(slippage, { ...build, quoteKey: 'previous' }).message).toBe(
    noRoute
  )
  expect(getRheaSwapQuoteFailure(new Error('route_not_found'), build).message).toBe(noRoute)
  for (const reason of ['fetch failed', 'Unknown build error']) {
    expect(getRheaSwapQuoteFailure(new Error(reason), build)).toEqual({
      message: 'Quote unavailable. Please try again.',
      retryable: true
    })
  }
  const stage = prepareContext('evm-estimate-swap-gas-after-approval')
  const simulation = call =>
    new RheaSwapClientError(new EvmSequentialSimulationRevertedError(undefined, call).message)
  const failed = { message: 'Unable to swap. Get a new quote.', retryable: true }
  expect(getRheaSwapQuoteFailure(simulation('swap'), stage)).toEqual(failed)
  expect(getRheaSwapQuoteFailure(simulation('approval'), stage)).toEqual({
    message: 'Unable to swap.',
    retryable: true
  })
  const error = new EvmWalletClientError(
    'simulation-failed',
    'The EVM transaction failed simulation'
  )
  for (const step of ['evm-estimate-swap', 'evm-prepare-contract-call']) {
    expect(getRheaSwapQuoteFailure(error, prepareContext(step))).toEqual(failed)
  }
})

test('shows the minimum-return failure when preparing a recovered EVM Swap', async () => {
  const error = new EvmTransactionError('minimum-return-not-met', 'RPC revert')
  let attempts = 0
  const client = createEvmWalletClient(async request => {
    attempts += 1
    return { error: mapEvmWalletRuntimeError(error, request.type) }
  })
  const prepare = () =>
    client.prepareContractCall({
      chainId: 'eip155:1',
      contractAddress: `0x${'1'.repeat(40)}`,
      valueRaw: '0',
      calldata: '0xdeadbeef'
    })
  const failure = await retrySwapRead(prepare, () => true).catch(error => error)
  expect(failure).toMatchObject({ code: 'minimum-return-not-met' })
  expect(attempts).toBe(1)
  expect(getRheaSwapErrorMessage(failure)).toBe(SWAP_SLIPPAGE_SUGGESTION)
  const sequentialFailure = new RheaSwapClientError(failure.message)
  expect(
    getRheaSwapQuoteFailure(
      sequentialFailure,
      prepareContext('evm-estimate-swap-gas-after-approval')
    )
  ).toMatchObject({ message: SWAP_SLIPPAGE_SUGGESTION, requote: true })
})

test('shares one catalog request and retains the last complete snapshot after a failed refresh', async () => {
  let sends = 0
  let unavailable = false
  const request = { direction: 'from', tokenListChainIds: [1] }
  const result = { tokens: [{ ...token(), sources: ['nearintents'] }], failedChainIds: [] }
  const client = createRheaSwapClient(async () => {
    sends++
    return { result: unavailable ? { tokens: [], failedChainIds: [1] } : result }
  })
  const [first, second] = await Promise.all([
    client.listTokens(request),
    client.listTokens(request)
  ])
  expect(first).toEqual(result)
  expect(second).toEqual(result)
  expect(await client.listTokens(request)).toEqual(result)
  expect(sends).toBe(1)
  unavailable = true
  expect((await client.listTokens(request, { refresh: true })).failedChainIds).toEqual([1])
  expect(sends).toBe(2)
  expect(client.readCachedTokens(request)).toEqual(result)
})

test('retains both directions for every supported chain without evicting source catalogs', async () => {
  let calls = 0
  const client = createRheaSwapClient(async message => {
    calls += 1
    const chain = RHEA_SWAP_CHAIN_CATALOG.find(
      chain => chain.tokenListChainId === message.tokenListChainIds[0]
    )
    return {
      result: {
        tokens: [
          {
            ...token(),
            rheaChainId: chain.apiChainId,
            tokenListChainId: chain.tokenListChainId,
            blockchain: chain.blockchain
          }
        ],
        failedChainIds: []
      }
    }
  })
  for (const direction of ['from', 'cross-chain-to']) {
    for (const chain of RHEA_SWAP_CHAIN_CATALOG) {
      await client.listTokens({ direction, tokenListChainIds: [chain.tokenListChainId] })
    }
  }
  const initialCalls = calls
  for (const direction of ['from', 'cross-chain-to']) {
    for (const chain of RHEA_SWAP_CHAIN_CATALOG) {
      await client.listTokens({ direction, tokenListChainIds: [chain.tokenListChainId] })
    }
  }
  expect(calls).toBe(initialCalls)
})

test('accepts native rows that share a RHEA address on separate protocol assets', async () => {
  // OKX and NEAR Intents SOL are separate native rows that share the wrapped SOL mint.
  const sol = (assetId, source) => ({
    ...token(),
    assetId,
    blockchain: 'sol',
    decimals: 9,
    symbol: 'SOL',
    rheaChainId: 'solana',
    tokenListChainId: 501,
    rheaAddress: 'So11111111111111111111111111111111111111112',
    sources: [source]
  })
  const result = {
    tokens: [
      sol('So11111111111111111111111111111111111111112', 'okx'),
      sol('nep141:sol.omft.near', 'nearIntents')
    ],
    failedChainIds: []
  }
  const client = createRheaSwapClient(async () => ({ result }))
  expect(await client.listTokens({ direction: 'from', tokenListChainIds: [501] })).toEqual(result)
})

test('reads large multi-chain catalogs while isolating and retrying a failed chain', async () => {
  const calls = new Map()
  let failPolygon = true
  const rows = new Map(
    [
      [1, 'eth'],
      [10, 'op']
    ].map(([chainId, blockchain]) => [
      chainId,
      Array.from({ length: 8_200 }, (_, index) => ({
        ...token(),
        assetId: `asset:${chainId}:${index}`,
        blockchain,
        contractAddress: `0x${index.toString(16).padStart(40, '0')}`,
        rheaChainId: String(chainId),
        tokenListChainId: chainId,
        rheaAddress: `0x${index.toString(16).padStart(40, '0')}`,
        isNative: false,
        sources: ['nearintents']
      }))
    ])
  )
  const client = createRheaSwapClient(async message => {
    const [chainId] = message.tokenListChainIds
    expect(message.tokenListChainIds).toHaveLength(1)
    calls.set(chainId, (calls.get(chainId) ?? 0) + 1)
    if (chainId === 137 && failPolygon) throw new Error('Network unavailable')
    return {
      result: {
        tokens: rows.get(chainId) ?? [
          { ...token(), blockchain: 'pol', rheaChainId: '137', tokenListChainId: 137 }
        ],
        failedChainIds: []
      }
    }
  })
  const request = { direction: 'cross-chain-to', tokenListChainIds: [137, 10, 1] }
  const [first, overlapping] = await Promise.all([
    client.listTokens(request),
    client.listTokens({ direction: request.direction, tokenListChainIds: [10, 1] })
  ])
  expect(first.tokens).toHaveLength(16_400)
  expect(first.failedChainIds).toEqual([137])
  expect(overlapping.tokens).toHaveLength(16_400)
  expect(client.readCachedTokens(request)).toBeNull()
  expect([...calls].sort((left, right) => left[0] - right[0])).toEqual([
    [1, 1],
    [10, 1],
    [137, 1]
  ])

  failPolygon = false
  const retried = await client.listTokens(request)
  expect(retried.tokens).toHaveLength(16_401)
  expect(retried.failedChainIds).toEqual([])
  expect(client.readCachedTokens(request)).toEqual(retried)
  expect([...calls].sort((left, right) => left[0] - right[0])).toEqual([
    [1, 1],
    [10, 1],
    [137, 2]
  ])
})
