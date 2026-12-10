import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isNearIntentsZecSwapSupported,
  isRheaZecSwapSupported
} from '../../../src/services/swap/providers/near-intents/config.ts'

Object.defineProperty(globalThis, '__CONFIDENTIAL_ONE_CLICK_API_URL__', {
  value: '',
  configurable: true
})
const { compareSwapQuotes, quoteBestSwap, resolveSwapQuoteProviders, SwapQuoteUnsupportedError } =
  await import('../../../src/services/swap/quote/index.ts')

const ZEC = { chain: 'zcash', assetId: 'zec', decimals: 8 }
const USDC = { chain: 'near', assetId: 'usdc', decimals: 6 }

function request(overrides = {}) {
  return {
    network: 'mainnet',
    walletId: 'wallet-1',
    accountId: 'account-1',
    tokenIn: ZEC,
    tokenOut: USDC,
    amountIn: '100000000',
    slippageBps: 50,
    sender: 'u1sender',
    recipient: 'recipient.near',
    zcashFundingSource: 'shielded',
    ...overrides
  }
}

function quote(provider, amountOut, overrides = {}) {
  return {
    provider,
    amountIn: '100000000',
    amountOut,
    minAmountOut: amountOut,
    receivedAt: 0,
    expiresAt: Date.now() + 60_000,
    binding: {},
    view: {},
    ...overrides
  }
}

function provider(id, result, options = {}) {
  const released = []
  return {
    id,
    released,
    supports: () => options.supports ?? true,
    quote: async () => {
      if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs))
      if (result instanceof Error) throw result
      return result
    },
    release: async value => {
      released.push(value)
    }
  }
}

test('compareSwapQuotes prefers output, then minimum output, then expiry, then RHEA', () => {
  const expiresAt = Date.now() + 60_000
  assert.ok(compareSwapQuotes(quote('rhea', '10'), quote('near-intents', '11')) > 0)
  assert.ok(
    compareSwapQuotes(
      quote('near-intents', '10', { minAmountOut: '9' }),
      quote('rhea', '10', { minAmountOut: '8' })
    ) < 0
  )
  assert.ok(
    compareSwapQuotes(
      quote('rhea', '10', { expiresAt }),
      quote('near-intents', '10', { expiresAt: expiresAt + 1 })
    ) > 0
  )
  assert.ok(
    compareSwapQuotes(quote('rhea', '10', { expiresAt }), quote('near-intents', '10', { expiresAt })) <
      0
  )
})

test('resolveSwapQuoteProviders rejects requests no provider supports', () => {
  assert.throws(
    () => resolveSwapQuoteProviders(request(), [provider('rhea', null, { supports: false })]),
    SwapQuoteUnsupportedError
  )
})

test('quoteBestSwap returns the best quote and releases the others', async () => {
  const rhea = provider('rhea', quote('rhea', '10'))
  const nearIntents = provider('near-intents', quote('near-intents', '12'))
  const result = await quoteBestSwap(request(), [rhea, nearIntents])
  assert.equal(result.best.provider, 'near-intents')
  assert.equal(result.candidates.length, 2)
  assert.equal(rhea.released.length, 1)
  assert.equal(rhea.released[0].provider, 'rhea')
  assert.equal(nearIntents.released.length, 0)
})

test('quoteBestSwap skips unsupported providers and keeps a successful fallback', async () => {
  const unsupported = provider('near-intents', quote('near-intents', '99'), { supports: false })
  const failed = provider('near-intents', new Error('near-intents down'))
  const rhea = provider('rhea', quote('rhea', '10'))
  assert.equal((await quoteBestSwap(request(), [rhea, unsupported])).best.provider, 'rhea')
  const result = await quoteBestSwap(request(), [rhea, failed])
  assert.equal(result.best.provider, 'rhea')
  assert.equal(result.failures[0].provider, 'near-intents')
})

test('quoteBestSwap releases expired or mismatched quotes', async () => {
  const expired = provider('near-intents', quote('near-intents', '99', { expiresAt: Date.now() - 1 }))
  const wrongAmount = provider('rhea', quote('rhea', '10', { amountIn: '1' }))
  await assert.rejects(quoteBestSwap(request(), [expired, wrongAmount]), /quote changed/)
  assert.equal(expired.released.length, 1)
  assert.equal(wrongAmount.released.length, 1)
})

test('quoteBestSwap reports the highest-priority provider error when all fail', async () => {
  await assert.rejects(
    quoteBestSwap(request(), [
      provider('near-intents', new Error('near-intents down')),
      provider('rhea', new Error('rhea down'))
    ]),
    /rhea down/
  )
})

test('quoteBestSwap releases a quote that arrives after its timeout', async () => {
  const slow = provider('near-intents', quote('near-intents', '99'), { delayMs: 30 })
  const rhea = provider('rhea', quote('rhea', '10'))
  const result = await quoteBestSwap(request(), [rhea, slow], { timeoutMs: 5 })
  assert.equal(result.best.provider, 'rhea')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(slow.released.length, 1)
})

test('quoteBestSwap releases candidates when the caller aborts', async () => {
  const controller = new AbortController()
  const rhea = provider('rhea', quote('rhea', '10'), { delayMs: 5 })
  const pending = quoteBestSwap(request(), [rhea], { signal: controller.signal })
  controller.abort(new Error('cancelled'))
  await assert.rejects(pending, /cancelled/)
  assert.equal(rhea.released.length, 1)
})

test('Near Intents ZEC quotes require a shielded Mainnet ZEC source and a non-ZEC destination', () => {
  assert.equal(isNearIntentsZecSwapSupported(request()), true)
  assert.equal(isNearIntentsZecSwapSupported(request({ network: 'testnet' })), false)
  assert.equal(isNearIntentsZecSwapSupported(request({ tokenOut: ZEC })), false)
  assert.equal(isNearIntentsZecSwapSupported(request({ tokenIn: USDC })), false)
  assert.equal(
    isNearIntentsZecSwapSupported(request({ zcashFundingSource: 'transparent', sender: 't1sender' })),
    false
  )
  assert.equal(isNearIntentsZecSwapSupported(request({ sender: 't1sender' })), false)
  assert.equal(isNearIntentsZecSwapSupported(request({ recipient: '' })), false)
})

test('RHEA ZEC quotes require the sender to match the funding source', () => {
  assert.equal(isRheaZecSwapSupported(request()), true)
  assert.equal(isRheaZecSwapSupported(request({ sender: 't1sender' })), false)
  assert.equal(
    isRheaZecSwapSupported(request({ zcashFundingSource: 'transparent', sender: 't1sender' })),
    true
  )
  assert.equal(isRheaZecSwapSupported(request({ tokenIn: USDC, sender: '0xabc' })), true)
})
