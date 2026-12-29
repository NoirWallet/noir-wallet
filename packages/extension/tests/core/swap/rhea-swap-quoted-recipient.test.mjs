import assert from 'node:assert/strict'
import { it } from 'node:test'
import { toRheaSwapProtocolRequest } from '../../../src/services/swap/rhea/rhea-swap-model.ts'
import { MemoryRheaSwapQuoteSessionStore } from '../../helpers/rhea-quote-sessions.ts'
import { RheaSwapSessionCoordinator } from '../../../src/background/swap/rhea/rhea-swap-session-coordinator.ts'
import { parseRheaSwapQuoteView } from '../../../src/services/swap/rhea/rhea-swap-runtime.ts'
import { createRheaSwapBinding } from '../../../src/services/swap/quote-deposit-transfer-client.ts'
import { parseRheaSwapQuoteRequest } from '../../../src/core/swap/rhea-swap-request.ts'
import {
  getSlippageLimitBps,
  parseSlippageDraftBps,
  slippageBpsToPercent
} from '../../../src/core/swap/slippage.ts'

it('converts complete slippage drafts exactly and enforces each quote limit', () => {
  const swapLimit = getSlippageLimitBps('swap')
  const shieldLimit = getSlippageLimitBps('shield')
  assert.equal(parseSlippageDraftBps('0', swapLimit), 0)
  assert.equal(parseSlippageDraftBps('0.29', swapLimit), 29)
  assert.equal(slippageBpsToPercent(29), 0.29)
  for (const draft of ['', '1.', '0.001', '1e1']) {
    assert.equal(parseSlippageDraftBps(draft, swapLimit), null)
  }
  assert.equal(parseSlippageDraftBps('50.00', swapLimit), 5_000)
  assert.equal(parseSlippageDraftBps('50.01', swapLimit), null)
  assert.equal(parseSlippageDraftBps('100', shieldLimit), 10_000)
  assert.equal(parseSlippageDraftBps('100.01', shieldLimit), null)
})

it('returns the requested recipient with the quote and binds transfer activity to it', async () => {
  const request = parseRheaSwapQuoteRequest({
    fromChain: '1',
    toChain: 'near',
    tokenIn: { chain: '1', address: 'native' },
    tokenOut: { chain: 'near', address: 'wrap.near' },
    amountIn: '1000',
    slippageBps: 50,
    sender: '0x1111111111111111111111111111111111111111',
    recipient: 'alice.near'
  })
  const sdkRequest = toRheaSwapProtocolRequest(request)
  assert.equal(sdkRequest.quoteWaitingTimeMs, 6_000)
  assert.equal(sdkRequest.sameChainTimeoutMs, 1_500)
  assert.equal(sdkRequest.crossChainTimeoutMs, 6_000)
  const fastRequest = toRheaSwapProtocolRequest(
    parseRheaSwapQuoteRequest({ ...request, quoteMode: 'fast' })
  )
  assert.equal(fastRequest.quoteWaitingTimeMs, 2_000)
  assert.equal(fastRequest.sameChainTimeoutMs, 1_000)
  assert.equal(fastRequest.crossChainTimeoutMs, 2_000)
  assert.equal('quoteMode' in fastRequest, false)
  assert.throws(() => parseRheaSwapQuoteRequest({ ...request, quoteMode: 'turbo' }), /quote mode/)
  const service = new RheaSwapSessionCoordinator(
    {
      async quote() {
        return {
          fromChain: request.fromChain,
          toChain: request.toChain,
          tokenIn: request.tokenIn,
          tokenOut: request.tokenOut,
          amountIn: request.amountIn,
          estimatedOut: '900',
          minAmountOut: '850',
          route: { router: 'nearintents' },
          alternatives: [],
          receivedAt: 1_000,
          expiresAt: 5_000,
          buildContext: { request: sdkRequest },
          raw: {}
        }
      }
    },
    new MemoryRheaSwapQuoteSessionStore(),
    { now: () => 2_000 }
  )
  const quote = parseRheaSwapQuoteView(await service.quote(request))
  assert.equal(quote.recipient, 'alice.near')
  assert.throws(() => parseRheaSwapQuoteView({ ...quote, recipient: undefined }), /recipient/)

  const source = {
    family: 'evm',
    refundAddress: request.sender,
    chain: { chain: { id: 'eip155:1' } },
    asset: { asset: { id: 'eip155:1/slip44:60' } }
  }
  const binding = createRheaSwapBinding({
    source,
    portfolio: null,
    purpose: 'wallet-swap',
    tokenIn: { rheaChainId: '1', assetId: 'nep141:eth.omft.near' },
    tokenOut: { rheaChainId: 'near', assetId: 'nep141:wrap.near', symbol: 'wNEAR', decimals: 24 },
    quote,
    review: {
      ...quote,
      executionId: 'execution-1',
      router: 'nearintents',
      amountIn: '1000',
      isCrossChain: true,
      execution: { kind: 'evm-signature', target: '0x2222222222222222222222222222222222222222' }
    }
  })
  assert.equal(binding.destination.recipient, 'alice.near')
})
