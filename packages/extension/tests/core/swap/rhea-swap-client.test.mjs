import { test } from 'node:test'
import { createTranslator, english } from '../../../src/i18n/translator.ts'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import { mapEvmWalletRuntimeError } from '../../../src/background/chains/evm/evm-wallet-runtime-error.ts'
import { createEvmTypedDataSummary } from '../../../src/infrastructure/keyring/multichain/evm-typed-data-summary.ts'
import { EvmTransactionError } from '../../../src/infrastructure/chains/evm/evm-transaction-builder.ts'
import { EvmSequentialSimulationRevertedError } from '../../../src/infrastructure/chains/evm/evm-rpc-client.ts'
import { buildSolanaNativeTransfer } from '../../../src/infrastructure/chains/solana/solana-transaction-builder.ts'
import { buildSolanaTransactionSummary } from '../../../src/infrastructure/keyring/multichain/solana-transaction-summary.ts'
import {
  createRheaSwapClient,
  getRheaSwapErrorMessage,
  getRheaSwapQuoteFailure,
  getSwapSubmissionErrorMessage,
  isSwapAwaitingBroadcastMessage,
  retrySwapRead,
  RheaSwapClientError,
  SWAP_AWAITING_BROADCAST_MESSAGE
} from '../../../src/services/swap/rhea/rhea-swap-client.ts'
import { withNearNativeCatalogToken } from '../../../src/services/swap/rhea/rhea-swap-near-wrap.ts'
import { rankTokenSearchFields } from '../../../src/core/tokens/search.ts'
import { createEvmWalletClient } from '../../../src/services/chains/evm/evm-wallet-client.ts'
import { EvmWalletClientError } from '../../../src/core/chains/evm/runtime-response.ts'
import { getSwapQuoteRetryLabel } from '../../../src/services/swap/swap-quote-error-message.ts'
import { prepareQuoteReview } from '../../../src/services/swap/prepare-quote-review.ts'
import { RheaSwapApi } from '../../../src/services/clients/crosschain-dex/api.ts'
import { FetchError } from '../../../src/lib/fetch/errors.ts'
import { parseTrustedExtensionRuntimeMessage } from '../../../src/lib/runtime-message-security.ts'
import { RHEA_SWAP_CHAIN_CATALOG } from '../../../src/core/swap/rhea-swap-request.ts'

function nearReview(quoteHandle, executionId) {
  const sender = 'alice.near'
  const chainId = 'near:mainnet'
  const args = Buffer.from('{}')
  return {
    quoteHandle,
    executionId,
    sender,
    chainId,
    payloadFingerprint: 'b'.repeat(64),
    expiresAt: Date.now() + 60_000,
    networkFeeYocto: '500',
    maximumFeeYocto: '500',
    storageReserveYocto: '1000',
    attachedDepositsYocto: '1',
    summaries: [
      {
        schema: 'near.transaction.v1',
        chainId,
        operation: 'transaction',
        review: { level: 'standard', issues: [] },
        fields: {
          signerId: sender,
          publicKey: `ed25519:${'1'.repeat(32)}`,
          nonce: '42',
          receiverId: 'wrap.near',
          blockHash: '1'.repeat(32),
          actions: [
            {
              kind: 'function-call',
              methodName: 'near_deposit',
              args: {
                encoding: 'base64',
                value: args.toString('base64'),
                byteLength: args.length,
                sha256: createHash('sha256').update(args).digest('hex')
              },
              gas: '50000000000000',
              depositYocto: '1000'
            }
          ]
        }
      }
    ]
  }
}

test('cancels a signing authorization returned after the quote review was abandoned', async t => {
  const signing = nearReview('rhea-quote:late', 'execution:late')
  const quote = {
    quoteHandle: signing.quoteHandle,
    recipient: signing.sender,
    router: 'nearintents',
    amountIn: '1000',
    estimatedOut: '990',
    minAmountOut: '970',
    receivedAt: Date.now(),
    expiresAt: signing.expiresAt
  }
  const review = {
    ...quote,
    executionId: signing.executionId,
    isCrossChain: false,
    fromChain: 'near',
    toChain: 'near',
    tokenIn: { chain: 'near', address: 'near' },
    tokenOut: { chain: 'near', address: 'wrap.near' },
    execution: {
      kind: 'near-transaction-batch',
      chain: 'near',
      approvalRequired: false,
      amountRaw: null,
      target: 'wrap.near'
    }
  }
  const previousChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  let current = true
  const cancelled = []
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        if (message.type === 'PREPARE_RHEA_SWAP') return { result: review }
        if (message.type === 'PREPARE_RHEA_SWAP_EXECUTION') {
          current = false
          return { result: { kind: 'batch', review: signing } }
        }
        if (message.type === 'CANCEL_RHEA_SWAP_EXECUTION') cancelled.push(message.quoteHandle)
        return { success: true }
      }
    }
  }
  const ready = await prepareQuoteReview({
    previous: { quote, quoteKey: 'current' },
    live: { key: 'current', amount: quote.amountIn, request: { recipient: quote.recipient } },
    policy: { kind: 'swap', formReview: null, onQuote() {}, selectedProvider: () => null },
    purpose: 'wallet-swap',
    source: {
      family: 'near',
      refundAddress: signing.sender,
      chain: { chain: { id: signing.chainId } },
      asset: { asset: { id: 'near:mainnet/slip44:397' } }
    },
    tokenIn: { rheaChainId: 'near', assetId: 'nep141:wrap.near' },
    tokenOut: {
      rheaChainId: 'near',
      assetId: 'nep141:wrap.near',
      rheaAddress: 'wrap.near',
      decimals: 24
    },
    portfolio: null,
    customFee: null,
    isCurrent: () => current,
    onReleased() {},
    onReady() {
      throw new Error('Stale authorization reached the review')
    }
  })
  expect(ready).toBe(false)
  expect(cancelled).toEqual([signing.quoteHandle])
})

test('keeps quoted NEAR batches separate from direct exchanges through confirmation and cancellation', async () => {
  const exchangeId = 'near-wrap:direct'
  const review = nearReview(exchangeId, exchangeId)
  const { sender, chainId, payloadFingerprint } = review
  const exchange = { sender, kind: 'direct-wrap', amountYocto: '1000' }
  const result = { exchangeId, sourceHash: '1'.repeat(32), transactionId: 'tx:near-wrap:direct' }
  const messages = []
  const client = createRheaSwapClient(async message => {
    messages.push(parseTrustedExtensionRuntimeMessage(message))
    if (message.type === 'PREPARE_RHEA_SWAP_EXECUTION')
      return { result: { kind: 'exchange', review } }
    if (message.type === 'CONFIRM_RHEA_SWAP_EXECUTION') return { result }
    return { success: true }
  })
  const prepared = await client.prepareExecution(exchange)
  expect(prepared).toEqual({ kind: 'exchange', review })
  await expect(
    client.confirmExecution(prepared.review.quoteHandle, payloadFingerprint)
  ).resolves.toEqual(result)
  await client.cancelExecution(exchangeId)
  expect(messages).toEqual([
    { type: 'PREPARE_RHEA_SWAP_EXECUTION', exchange },
    { type: 'CONFIRM_RHEA_SWAP_EXECUTION', exchangeId, payloadFingerprint },
    { type: 'CANCEL_RHEA_SWAP_EXECUTION', exchangeId }
  ])

  const quoteHandle = 'rhea-quote:near'
  const executionId = 'execution:near'
  const binding = { quoteHandle, executionId, sender, origin: { chainId } }
  const batch = { kind: 'batch', review: nearReview(quoteHandle, executionId) }
  const quoted = createRheaSwapClient(async () => ({ result: batch }))
  await expect(quoted.prepareExecution(binding)).resolves.toEqual(batch)
  await expect(quoted.prepareExecution(exchange)).rejects.toThrow('invalid response')
  await expect(client.prepareExecution({ ...exchange, sender: 'bob.near' })).rejects.toThrow(
    'invalid response'
  )
  await expect(client.confirmExecution('near-wrap:other', payloadFingerprint)).rejects.toThrow(
    'invalid response'
  )
})

test('binds each swap execution to its quote, source chain and signing address', async () => {
  const evmSender = `0x${'ab'.repeat(20)}`
  const solanaChainId = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
  const solanaSender = 'Vote111111111111111111111111111111111111111'
  const transfer = buildSolanaNativeTransfer({
    chainId: solanaChainId,
    sender: solanaSender,
    recipient: 'SysvarRent111111111111111111111111111111111',
    recentBlockhash: 'SysvarC1ock11111111111111111111111111111111',
    lamports: '1000'
  })
  const summaries = [
    createEvmTypedDataSummary('eip155:1', evmSender, {
      types: {
        EIP712Domain: [{ name: 'chainId', type: 'uint256' }],
        Order: [{ name: 'amount', type: 'uint256' }]
      },
      primaryType: 'Order',
      domain: { chainId: 1 },
      message: { amount: '1000' }
    }),
    await buildSolanaTransactionSummary(solanaChainId, transfer.transactionBase64, solanaSender)
  ]
  for (const summary of summaries) {
    const { chainId, operation: kind } = summary
    const sender = kind === 'message' ? evmSender : solanaSender
    const executionMode = kind === 'message' ? 'private' : 'main'
    const quoteHandle = `rhea-quote:${kind}`
    const executionId = `execution:${kind}`
    const payloadFingerprint = 'a'.repeat(64)
    const binding = {
      quoteHandle,
      executionId,
      sender: kind === 'message' ? `0x${'AB'.repeat(20)}` : sender,
      origin: { chainId }
    }
    const review = {
      quoteHandle,
      executionId,
      sender,
      chainId,
      summary,
      payloadFingerprint,
      expiresAt: Date.now() + 60_000
    }
    const client = createRheaSwapClient(async message => {
      switch (message.type) {
        case 'PREPARE_RHEA_SWAP_EXECUTION':
          expect(message).toEqual({ type: message.type, quoteHandle, binding, executionMode })
          return { result: { kind, review } }
        case 'CONFIRM_RHEA_SWAP_EXECUTION':
          expect(message).toEqual({ type: message.type, quoteHandle, payloadFingerprint })
          return { error: 'Review revoked' }
        case 'CANCEL_RHEA_SWAP_EXECUTION':
          return { success: message.quoteHandle === quoteHandle }
        default:
          throw new Error('Unexpected execution message')
      }
    })
    const prepared = await client.prepareExecution(binding, executionMode)
    expect(prepared).toEqual({ kind, review })
    await expect(
      client.confirmExecution(quoteHandle, prepared.review.payloadFingerprint)
    ).rejects.toThrow('Review revoked')
    await client.cancelExecution(quoteHandle)

    const stale = createRheaSwapClient(async () => ({ result: { kind, review } }))
    for (const mismatch of [
      { sender: kind === 'message' ? `0x${'cd'.repeat(20)}` : sender.toLowerCase() },
      { executionId: 'other' },
      { quoteHandle: 'other' },
      { origin: { chainId: 'eip155:10' } }
    ]) {
      await expect(
        stale.prepareExecution({ ...binding, ...mismatch }, executionMode)
      ).rejects.toThrow('invalid response')
    }
  }
})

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
        reason: 'other',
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

test('shows native NEAR in the from catalog without storing a second wrap.near row', async () => {
  let sends = 0
  const wrap = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    decimals: 24,
    icon: null,
    price: 5,
    priceUpdatedAt: '2026-09-02T00:00:00.000Z',
    symbol: 'wNEAR',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: 'wrap.near',
    isNative: false,
    sources: ['nearintents']
  }
  const usdt = {
    ...wrap,
    assetId: 'nep141:usdt.tether-token.near',
    contractAddress: 'usdt.tether-token.near',
    decimals: 6,
    symbol: 'USDT',
    rheaAddress: 'usdt.tether-token.near',
    price: 1
  }
  const client = createRheaSwapClient(async () => {
    sends += 1
    return { result: { tokens: [usdt, wrap], failedChainIds: [] } }
  })
  const request = { direction: 'from', tokenListChainIds: [900001] }
  const listed = await client.listTokens(request)
  expect(listed.tokens.map(token => [token.symbol, token.isNative])).toEqual([
    ['USDT', false],
    ['NEAR', true],
    ['wNEAR', false]
  ])
  expect(sends).toBe(1)
  const cached = await client.listTokens(request)
  expect(cached.tokens.map(token => token.symbol)).toEqual(['USDT', 'NEAR', 'wNEAR'])
  expect(sends).toBe(1)
  const destinationRequest = {
    direction: 'cross-chain-to',
    tokenListChainIds: [900001]
  }
  const destinationIdentity = token => [token.symbol, token.isNative, token.contractAddress]
  const destination = await client.listTokens(destinationRequest)
  expect(destination.tokens.map(destinationIdentity)).toEqual([
    ['USDT', false, 'usdt.tether-token.near'],
    ['NEAR', true, null],
    ['wNEAR', false, 'wrap.near']
  ])
  expect(sends).toBe(2)
  const cachedDestination = await client.listTokens(destinationRequest)
  expect(cachedDestination.tokens.map(destinationIdentity)).toEqual([
    ['USDT', false, 'usdt.tether-token.near'],
    ['NEAR', true, null],
    ['wNEAR', false, 'wrap.near']
  ])
  expect(sends).toBe(2)
})

test('presents an API-native wrap row as NEAR and keeps the on-chain wNEAR row', async () => {
  let sends = 0
  const flagged = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: null,
    decimals: 24,
    icon: null,
    price: 5,
    priceUpdatedAt: '2026-09-02T00:00:00.000Z',
    symbol: 'wNEAR',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: 'nep141:wrap.near',
    isNative: true,
    sources: ['nearintents']
  }
  const wrapped = {
    ...flagged,
    contractAddress: 'wrap.near',
    price: 4,
    symbol: 'wNEAR',
    rheaAddress: 'wrap.near',
    isNative: false
  }
  const stored = [Object.freeze({ ...flagged }), Object.freeze({ ...wrapped })]
  const presented = withNearNativeCatalogToken(stored)
  expect(stored[0].symbol).toBe('wNEAR')
  expect(stored[0].name).toBeUndefined()
  expect(
    presented.map(token => [token.symbol, token.name, token.isNative, token.contractAddress])
  ).toEqual([
    ['NEAR', 'NEAR', true, null],
    ['wNEAR', undefined, false, 'wrap.near']
  ])
  expect(presented[1]).toBe(stored[1])
  expect(presented[0]).not.toBe(stored[0])
  const searchable = query => presented.map(token => rankTokenSearchFields(token, query) < 99)
  expect(searchable('wnear')).toEqual([false, true])
  expect(searchable('near')[0]).toBe(true)
  expect(presented[0].searchTerms ?? []).toEqual([])

  const client = createRheaSwapClient(async () => {
    sends += 1
    return { result: { tokens: [flagged, wrapped], failedChainIds: [] } }
  })
  const request = { direction: 'from', tokenListChainIds: [900001] }
  const listed = await client.listTokens(request)
  expect(
    listed.tokens.map(token => [token.symbol, token.name, token.isNative, token.contractAddress])
  ).toEqual([
    ['NEAR', 'NEAR', true, null],
    ['wNEAR', undefined, false, 'wrap.near']
  ])
  const cached = await client.listTokens(request)
  expect(cached.tokens.map(token => token.symbol)).toEqual(['NEAR', 'wNEAR'])
  expect(sends).toBe(1)
})

test('preserves quote binding and expiry failures', () => {
  expect(
    getRheaSwapErrorMessage(new RheaSwapClientError('RHEA Swap build does not match its quote'))
  ).toBe('The swap details changed. Get a new quote.')
  expect(
    getRheaSwapErrorMessage(
      new EvmWalletClientError(
        'quote-expired',
        'RHEA Swap quote expired. Get a new quote and review it again.'
      )
    )
  ).toBe('Quote expired.')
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
      reason: 'unavailable',
      message: 'Quote unavailable',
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
    reason: 'other',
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

test('distinguishes current-route slippage from approval and swap simulation failures', () => {
  const build = prepareContext('rhea-prepare')
  const slippage = new RheaSwapClientError('Slippage tolerance exceeded')
  const noRoute = 'No route found. Try a different amount or token.'
  const suggestion = {
    reason: 'slippage',
    message: english('swap.adjustSlippage'),
    retryable: false
  }
  expect(getRheaSwapQuoteFailure(slippage, build)).toEqual(suggestion)
  expect(getRheaSwapQuoteFailure(slippage, { ...build, quoteKey: 'previous' })).toEqual({
    reason: 'unavailable',
    message: 'Quote unavailable',
    retryable: true
  })
  expect(getRheaSwapQuoteFailure(new Error('route_not_found'), build).message).toBe(noRoute)
  for (const reason of ['fetch failed', 'Unknown build error']) {
    expect(getRheaSwapQuoteFailure(new Error(reason), build)).toEqual({
      reason: 'unavailable',
      message: 'Quote unavailable',
      retryable: true
    })
  }
  const stage = prepareContext('evm-estimate-swap-gas-after-approval')
  const simulation = call =>
    new RheaSwapClientError(new EvmSequentialSimulationRevertedError(undefined, call).message)
  const failed = { reason: 'swap-simulation', message: 'Swap simulation failed.', retryable: true }
  expect(getRheaSwapQuoteFailure(simulation('swap'), stage)).toEqual(failed)
  expect(getRheaSwapQuoteFailure(simulation('approval'), stage)).toEqual({
    reason: 'approval-simulation',
    message: 'Token approval failed during simulation.',
    retryable: true
  })
  for (const locale of ['ko', 'zh-TW']) {
    const translate = createTranslator(locale)
    expect(getRheaSwapQuoteFailure(simulation('approval'), stage, translate)).toEqual({
      reason: 'approval-simulation',
      message: translate('swap.approvalSimulationFailed'),
      retryable: true
    })
    expect(getRheaSwapQuoteFailure(simulation('swap'), stage, translate)).toEqual({
      ...failed,
      message: translate('swap.simulationFailed')
    })
    expect(getSwapQuoteRetryLabel(failed.reason, translate)).toBe(translate('swap.newQuote'))
  }
  const error = new EvmWalletClientError(
    'simulation-failed',
    'The EVM transaction failed simulation'
  )
  for (const step of ['evm-estimate-swap', 'evm-prepare-contract-call']) {
    expect(getRheaSwapQuoteFailure(error, prepareContext(step))).toEqual(failed)
  }
  expect(getRheaSwapQuoteFailure(error, prepareContext('evm-estimate-approval'))).toEqual(
    getRheaSwapQuoteFailure(simulation('approval'), stage)
  )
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
  expect(getRheaSwapErrorMessage(failure)).toBe(english('swap.adjustSlippage'))
  const sequentialFailure = new RheaSwapClientError(failure.message)
  expect(
    getRheaSwapQuoteFailure(
      sequentialFailure,
      prepareContext('evm-estimate-swap-gas-after-approval')
    )
  ).toMatchObject({ message: english('swap.adjustSlippage'), requote: true })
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

test('tells the user they rejected a swap signature', () => {
  expect(getSwapSubmissionErrorMessage(new Error('Ledger request was cancelled'))).toBe(
    'You rejected the signature. Review this action again.'
  )
})

test('tells the user a Ledger confirmation timed out instead of a generic failure', () => {
  const timeout =
    'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'
  expect(
    getSwapSubmissionErrorMessage(new Error('Ledger request expired. Review this action again.'))
  ).toBe(timeout)
  expect(getSwapSubmissionErrorMessage(new Error(timeout))).toBe(timeout)
  expect(
    getSwapSubmissionErrorMessage(new Error('RHEA Swap review is unavailable or expired'))
  ).toBe('The review expired. Review this action again.')
  expect(getSwapSubmissionErrorMessage(new Error('Signing request expired'))).toBe(
    'The review expired. Review this action again.'
  )
  expect(getSwapSubmissionErrorMessage(new Error('RHEA Swap quote expired'))).toBe(
    'Quote expired. Get a new quote.'
  )
})

test('tells the user a signed swap is still being submitted', () => {
  expect(
    getSwapSubmissionErrorMessage(
      new Error('RHEA Swap NEAR transaction 3 is signed and waiting to broadcast')
    )
  ).toBe(SWAP_AWAITING_BROADCAST_MESSAGE)
  expect(SWAP_AWAITING_BROADCAST_MESSAGE).toBe(
    'The swap is signed and still being submitted. Check Activity before starting another swap.'
  )
  expect(isSwapAwaitingBroadcastMessage('This request could not be completed.')).toBe(false)
  expect(
    isSwapAwaitingBroadcastMessage(
      'RHEA Swap NEAR transaction 3 is signed and waiting to broadcast'
    )
  ).toBe(false)
  expect(isSwapAwaitingBroadcastMessage(SWAP_AWAITING_BROADCAST_MESSAGE)).toBe(true)
})
