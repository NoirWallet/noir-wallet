import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MaxTransferEstimateCache } from '../../../src/popup/services/max-transfer-estimate-cache.ts'
import { WalletOperationQueue } from '../../../src/core/worker/wallet-operation-queue.ts'
import {
  estimateNativeTransferMaximum,
  getNu8PaymentDestinationIssue,
  Nu8NativeQuoteRegistry,
  quoteNativeTransferMaximum
} from '../../../src/core/zcash/nu8-payment.ts'

const describe = it.describe
const readSource = relativePath =>
  readFileSync(new URL(`../../../${relativePath}`, import.meta.url), 'utf-8')

const maxContext = overrides => ({
  fundingSource: 'shielded',
  enabled: true,
  walletId: 'wallet-a',
  accountId: 'account-a',
  network: 'mainnet',
  available: '1',
  pending: '0',
  rpcPreference: null,
  rpcScope: 'rpc-a',
  ...overrides
})

const maxEstimate = (quote, maxAmountZats = '90000000') => ({
  maxAmountZats,
  feeZats: '10000',
  marginalFeeZats: '5000',
  feeQuote: quote
})

function deferred() {
  let resolve
  const promise = new Promise(done => {
    resolve = done
  })
  return { promise, resolve }
}

describe('dynamic maximum transfer regressions', () => {
  it('falls back on timeout without using a late native Max estimate', async () => {
    const quote = { id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 }
    const stalled = deferred()
    let requests = 0
    const cache = new MaxTransferEstimateCache(maxContext({ timeoutMs: 50 }), undefined, {
      getFeeQuote: async () => quote,
      estimateMaxTransfer: async () => (++requests === 1 ? stalled.promise : maxEstimate(quote))
    })

    assert.equal(await cache.get('recipient-a', 'standard'), null)
    assert.equal(cache.peek('recipient-a', 'standard').timedOut, true)
    assert.equal(await cache.get('recipient-a', 'standard'), null)
    assert.equal(requests, 1)

    const refreshed = await cache.get('recipient-a', 'standard', true)
    assert.equal(refreshed.maxAmountZats, '90000000')
    stalled.resolve(maxEstimate(quote, '99990000'))
    await stalled.promise
    assert.equal(cache.peek('recipient-a', 'standard').estimate.maxAmountZats, '90000000')
  })

  it('skips empty funding sources and becomes ready when spendable funds arrive', async () => {
    let calls = 0
    const quote = { id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 }
    const cache = new MaxTransferEstimateCache(
      maxContext({ available: '0', pending: '1' }),
      undefined,
      {
        getFeeQuote: async () => {
          calls++
          return quote
        },
        estimateMaxTransfer: async () => maxEstimate(quote)
      }
    )
    assert.equal(cache.canEstimate, false)
    assert.equal(await cache.get('recipient-a', 'standard', true, true), null)
    assert.equal(calls, 0)
    assert.deepEqual(cache.peek('recipient-a', 'standard'), {
      estimate: null,
      pending: false,
      error: false,
      errorMessage: null
    })
    cache.setContext(maxContext())
    assert.equal(cache.canEstimate, true)
    assert.ok(await cache.get('recipient-a', 'standard'))
    assert.equal(calls, 1)
  })

  it('refreshes an invalidated preview fee once without looping or crossing account scope', async () => {
    for (const scenario of ['recovered', 'still-invalid', 'account-changed']) {
      let quoteCalls = 0
      let estimateCalls = 0
      const cache = new MaxTransferEstimateCache(maxContext(), undefined, {
        getFeeQuote: async () => ({
          id: `quote-${++quoteCalls}`,
          standardMarginalFeeZats: 5000,
          expiresAt: Date.now() + 60_000
        }),
        estimateMaxTransfer: async input => {
          estimateCalls++
          if (estimateCalls === 1 || scenario === 'still-invalid') {
            if (scenario === 'account-changed')
              cache.setContext(maxContext({ accountId: 'account-b' }))
            throw new Error(
              'Network fee expired or changed. Review the updated fee before confirming.'
            )
          }
          return maxEstimate({
            id: input.feeQuoteId,
            standardMarginalFeeZats: 5000,
            expiresAt: Date.now() + 60_000
          })
        }
      })
      const result = await cache.get('recipient-a', 'standard')
      if (scenario === 'recovered') {
        assert.equal(result.feeQuote.id, 'quote-2')
        assert.equal(cache.peek('recipient-a', 'standard').error, false)
      } else {
        assert.equal(result, null)
      }
      assert.equal(estimateCalls, scenario === 'account-changed' ? 1 : 2)
      assert.equal(quoteCalls, estimateCalls)
      if (scenario === 'still-invalid') {
        assert.equal(await cache.get('recipient-a', 'standard'), null)
        assert.equal(estimateCalls, 2)
      }
    }
  })

  it('shares in-flight Max and fee quote, then refreshes after quote expiry', async () => {
    let now = 1000
    let quoteCalls = 0
    let estimateCalls = 0
    const client = {
      getFeeQuote: async () => ({
        id: `quote-${++quoteCalls}`,
        standardMarginalFeeZats: 5000,
        expiresAt: now + 1000
      }),
      estimateMaxTransfer: async input => {
        estimateCalls += 1
        return {
          ...maxEstimate({
            id: `quote-${quoteCalls}`,
            standardMarginalFeeZats: 5000,
            expiresAt: now + 1000
          }),
          marginalFeeZats: String(input.marginalFeeZats)
        }
      }
    }
    const cache = new MaxTransferEstimateCache(maxContext(), undefined, client, () => now)
    const first = cache.get('recipient-a', 'standard')
    const concurrent = cache.get('recipient-a', 'standard')
    assert.deepEqual(await first, await concurrent)
    assert.equal(quoteCalls, 1)
    assert.equal(estimateCalls, 1)
    assert.ok(cache.peek('recipient-a', 'standard').estimate)
    assert.ok(await cache.get('recipient-a', 'fast'))
    assert.equal(quoteCalls, 1)
    assert.equal(estimateCalls, 2)

    now = 2001
    assert.equal(cache.peek('recipient-a', 'standard').estimate, null)
    await cache.get('recipient-a', 'standard')
    assert.equal(quoteCalls, 2)
    assert.equal(estimateCalls, 3)
    assert.equal(cache.peek('recipient-a', 'standard').estimate.feeQuote.id, 'quote-2')
  })

  it('discards a pending Max after account scope changes', async () => {
    const started = deferred()
    const oldResult = deferred()
    let quoteCalls = 0
    let estimateCalls = 0
    const client = {
      getFeeQuote: async () => ({
        id: `quote-${++quoteCalls}`,
        standardMarginalFeeZats: 5000,
        expiresAt: Date.now() + 60_000
      }),
      estimateMaxTransfer: async () => {
        estimateCalls += 1
        if (estimateCalls === 1) {
          started.resolve()
          return oldResult.promise
        }
        return maxEstimate(
          { id: 'quote-2', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 },
          '80000000'
        )
      }
    }
    const cache = new MaxTransferEstimateCache(maxContext(), undefined, client)
    const oldRequest = cache.get('recipient-a', 'standard')
    await started.promise
    cache.setContext(maxContext({ accountId: 'account-b' }))
    oldResult.resolve(
      maxEstimate({ id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 })
    )
    assert.equal(await oldRequest, null)
    assert.equal(cache.peek('recipient-a', 'standard').estimate, null)
    assert.equal((await cache.get('recipient-a', 'standard')).maxAmountZats, '80000000')
    assert.equal(quoteCalls, 2)
  })

  it('refreshes an unexpired Max when the reviewed quote has changed', async () => {
    let quoteCalls = 0
    const client = {
      getFeeQuote: async () => ({
        id: `quote-${++quoteCalls}`,
        standardMarginalFeeZats: 5000,
        expiresAt: Date.now() + 60_000
      }),
      estimateMaxTransfer: async input => ({
        ...maxEstimate({
          id: input.feeQuoteId,
          standardMarginalFeeZats: 5000,
          expiresAt: Date.now() + 60_000
        }),
        marginalFeeZats: String(input.marginalFeeZats)
      })
    }
    const cache = new MaxTransferEstimateCache(maxContext(), undefined, client)
    assert.equal((await cache.get('recipient-a', 'standard')).feeQuote.id, 'quote-1')
    assert.equal((await cache.get('recipient-a', 'fast')).feeQuote.id, 'quote-1')
    assert.equal((await cache.get('recipient-a', 'standard')).feeQuote.id, 'quote-1')
    assert.equal((await cache.get('recipient-a', 'standard', true, true)).feeQuote.id, 'quote-2')
    assert.equal(cache.peek('recipient-a', 'fast').estimate, null)
    assert.equal((await cache.get('recipient-a', 'fast')).feeQuote.id, 'quote-2')
    assert.equal(cache.peek('recipient-a', 'standard').estimate.feeQuote.id, 'quote-2')
    assert.equal(quoteCalls, 2)
  })

  it('keeps an externally updated Max when an older request returns late', async () => {
    const started = deferred()
    const oldResult = deferred()
    const quote = { id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 }
    const client = {
      getFeeQuote: async () => quote,
      estimateMaxTransfer: async () => {
        started.resolve()
        return oldResult.promise
      }
    }
    const cache = new MaxTransferEstimateCache(maxContext(), undefined, client)
    const pending = cache.get('recipient-a', 'standard')
    await started.promise
    cache.update('recipient-a', 'standard', maxEstimate(quote, '70000000'))
    oldResult.resolve(maxEstimate(quote, '90000000'))
    assert.equal((await pending).maxAmountZats, '70000000')
    assert.equal(cache.peek('recipient-a', 'standard').estimate.maxAmountZats, '70000000')
  })

  it('does not automatically repeat a failed estimate', async () => {
    const quote = { id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: Date.now() + 60_000 }
    let calls = 0
    const client = {
      getFeeQuote: async () => quote,
      estimateMaxTransfer: async () => {
        calls += 1
        if (calls === 1) throw new Error('RPC unavailable')
        return maxEstimate(quote)
      }
    }
    const cache = new MaxTransferEstimateCache(maxContext(), undefined, client)
    assert.equal(await cache.get('recipient-a', 'standard'), null)
    assert.equal(cache.peek('recipient-a', 'standard').errorMessage, 'RPC unavailable')
    assert.equal(await cache.get('recipient-a', 'standard'), null)
    assert.equal(calls, 1)
    assert.ok(await cache.get('recipient-a', 'standard', true))
    assert.equal(cache.peek('recipient-a', 'standard').errorMessage, null)
    assert.equal(calls, 2)
  })

  it('exposes the parameterized estimate to authorized dApps and the SDK', () => {
    const runtimeMessageSecurity = readSource('src/lib/runtime-message-security.ts')
    const handler = readSource('src/background/dapp-handler.ts')
    const sdkApi = readSource('../sdk/src/chains/zcash/api.ts')
    const sdkTypes = readSource('../sdk/src/chains/zcash/types.ts')

    assert.match(runtimeMessageSecurity, /'zcash_getMaxTransfer'/)
    assert.match(handler, /case 'zcash_getMaxTransfer'/)
    assert.match(handler, /Not authorized\. Call zcash_requestAccounts first\./)
    assert.match(sdkApi, /async getMaxTransfer\(params: MaxTransferParams\)/)
    assert.match(sdkTypes, /feeTier\?: FeeTier/)
    assert.doesNotMatch(sdkTypes, /interface MaxTransferParams\s*\{[^}]*accountId\?: string/)
  })

  it('routes optional dApp funding sources through the existing RPCs', () => {
    const handler = readSource('src/background/dapp-handler.ts')
    const worker = readSource('src/core/worker/zcash.worker.ts')
    const approval = readSource('src/popup/pages/dapp/Approval.tsx')
    const sdkApi = readSource('../sdk/src/chains/zcash/api.ts')
    const sdkTypes = readSource('../sdk/src/chains/zcash/types.ts')

    assert.match(handler, /fromType: fundingSource/)
    assert.match(worker, /w\.estimate_transfer\(/)
    assert.match(worker, /w\.oneclick_transfer\(/)
    assert.doesNotMatch(worker, /w\.estimate_pczt_transparent_transfer_fee\(/)
    assert.doesNotMatch(worker, /w\.oneclick_pczt_transparent_transfer_dynamic_fee\(/)
    assert.match(approval, /Spending transparent funds reveals and may link/)
    assert.match(approval, /feeQuoteId: feeEstimate\.feeQuote\.id/)
    assert.match(approval, /feeZats: feeEstimate\.feeZats/)
    assert.match(handler, /feeZats: extras\?\.feeZats/)
    assert.match(sdkTypes, /export type FundingSource = 'shielded' \| 'transparent'/)
    assert.match(sdkTypes, /fundingSource\?: FundingSource/)
    assert.match(sdkApi, /method: 'zcash_getMaxTransfer'/)
    assert.match(sdkApi, /method: 'zcash_sendTransaction'/)
  })

  it('quotes native Max for the selected source, account, destination and rate', async () => {
    const calls = []
    const transparent = { maxAmountZats: '80000', feeZats: '10000' }
    const shielded = { maxAmountZats: '50000', feeZats: '15000' }
    const wallet = {
      async estimate_pczt_max_transparent_transfer(...args) {
        calls.push(['transparent', ...args])
        return transparent
      },
      async estimate_pczt_max_transfer(...args) {
        calls.push(['shielded', ...args])
        return shielded
      }
    }
    const request = { accountId: 7, to: 'resolved-recipient', feeRate: 5000n }
    assert.deepEqual(
      await estimateNativeTransferMaximum(wallet, { ...request, fundingSource: 'transparent' }),
      transparent
    )
    assert.deepEqual(
      await estimateNativeTransferMaximum(wallet, { ...request, fundingSource: 'shielded' }),
      shielded
    )
    assert.deepEqual(calls, [
      ['transparent', 7, 'resolved-recipient', undefined, 5000n],
      ['shielded', 7, 'resolved-recipient', undefined, 5000n]
    ])
  })

  it('binds native Max to the estimate, account and fee quote until expiry', context => {
    context.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const quotes = new Nu8NativeQuoteRegistry()
    const intent = { intent: 'migration', sourceAddress: 'source', max: true }
    const scope = {
      network: 'testnet',
      walletId: 'wallet',
      accountId: 'account',
      fundingSource: 'transparent',
      to: 'destination',
      amountZats: '50000',
      review: intent
    }
    const review = { ...intent, feeZats: '10000' }
    const binding = {
      ...scope,
      review,
      feeQuoteId: 'rate-quote',
      marginalFeeZats: 5000
    }
    const wasmQuoteId = 'ab'.repeat(32)
    const estimate = {
      ...maxEstimate({ id: 'rate-quote', standardMarginalFeeZats: 5000, expiresAt: 6000 }, '50000'),
      quoteId: wasmQuoteId
    }
    const bound = quotes.bindEstimate(estimate, scope)
    const id = bound.quoteId
    assert.notEqual(id, wasmQuoteId)
    assert.deepEqual(bound, { ...estimate, quoteId: id })
    assert.equal(quotes.assertApproved(id, binding), wasmQuoteId)
    assert.throws(() => quotes.assertApproved(wasmQuoteId, binding), /Review the updated fee/)
    for (const changes of [
      { walletId: 'another-wallet' },
      { accountId: 'another-account' },
      { network: 'mainnet' },
      { to: 'another-destination' },
      { fundingSource: 'shielded' },
      { amountZats: '49999' },
      { feeQuoteId: 'another-rate-quote' },
      { marginalFeeZats: 20000 },
      { review: { ...review, sourceAddress: 'another-source' } },
      { review: { ...review, feeZats: '9999' } },
      { review: { ...review, max: false } },
      { review: { ...review, intent: 'payment' } }
    ]) {
      assert.throws(
        () => quotes.assertApproved(id, { ...binding, ...changes }),
        /Review the updated fee/
      )
    }
    context.mock.timers.tick(5000)
    assert.throws(() => quotes.assertApproved(id, binding), /Review the updated fee/)
  })

  it('separates native NU8 payments from migration to the active account', () => {
    for (const fundingSource of ['shielded', 'transparent']) {
      const request = { fundingSource, sourceAddress: 'native-source', ownBonsaiAddress: 'own-bonsai' }
      assert.equal(getNu8PaymentDestinationIssue({ ...request, intent: 'payment', to: 'external-bonsai' }), undefined)
      assert.equal(getNu8PaymentDestinationIssue({ ...request, intent: 'payment', to: 'own-bonsai' }), 'migration-required')
      assert.equal(getNu8PaymentDestinationIssue({ ...request, intent: 'migration', to: 'own-bonsai' }), undefined)
      assert.equal(getNu8PaymentDestinationIssue({ ...request, intent: 'migration', to: 'external-bonsai' }), 'invalid-migration')
    }
  })

  it('binds the native Max review to the fixed transfer proposal for that amount', async () => {
    const request = { accountId: 7, to: 'bonsai-recipient', feeRate: 5000n, expiryDeltaBlocks: 20 }
    const quoteId = 'ab'.repeat(32)
    const maximum = { maxAmountZats: '80000', feeZats: '15000' }
    const fixed = {
      amountZats: '80000',
      feeZats: '10000',
      marginalFeeZats: '5000',
      transactionCount: 1,
      stepFeesZats: ['10000'],
      quoteId
    }
    const wallet = {
      async estimate_pczt_max_transparent_transfer() {
        return maximum
      },
      async estimate_transfer(accountId, to, amount, source, memo, rate, expiry) {
        assert.deepEqual(
          [accountId, to, amount, source, memo, rate, expiry],
          [7, 'bonsai-recipient', 80000n, 'transparent', undefined, 5000n, 20]
        )
        return fixed
      }
    }
    const quote = () =>
      quoteNativeTransferMaximum(wallet, { ...request, fundingSource: 'transparent' })
    assert.deepEqual(await quote(), { maxAmountZats: '80000', feeZats: '10000', quoteId })
    fixed.amountZats = '79999'
    await assert.rejects(quote, /Invalid native Max quote/)
    fixed.amountZats = maximum.maxAmountZats
    fixed.quoteId = 'plugin-review-uuid'
    await assert.rejects(quote, /Invalid transfer estimate/)
  })

  it('repairs incomplete spendability metadata once instead of returning a false Max', () => {
    const backgroundZcashWalletRuntime = readSource('src/background/zcash-wallet-runtime.ts')
    const handler = readSource('src/background/dapp-handler.ts')

    assert.match(backgroundZcashWalletRuntime, /WALLET_SPENDABILITY_INCONSISTENT/)
    assert.match(backgroundZcashWalletRuntime, /spendabilityRecoveryAttemptedWalletIds/)
    assert.match(
      backgroundZcashWalletRuntime,
      /core\.estimateTransferFee[\s\S]*?recoverSpendabilityMetadata/
    )
    assert.match(handler, /backgroundZcashWalletRuntime\.estimateMaxTransferFor\(/)
  })

  it('signs during a scan but does not sign with an identity pending reset', async () => {
    const queue = new WalletOperationQueue()
    const scanStarted = deferred()
    const finishScan = deferred()
    let identity = 'original'
    const signWithIdentity = () => {
      if (!identity) throw new Error('Wallet reset')
      return identity
    }
    const scan = queue.run('wallet', async () => {
      scanStarted.resolve()
      await finishScan.promise
    })

    try {
      await scanStarted.promise
      assert.equal(await queue.runWithWalletIdentity('wallet', signWithIdentity), 'original')
      const reset = queue.runLifecycle('wallet', async () => {
        identity = null
      })
      const rejected = assert.rejects(
        queue.runWithWalletIdentity('wallet', signWithIdentity),
        /Wallet reset/
      )
      finishScan.resolve()
      await Promise.all([reset, rejected])
    } finally {
      finishScan.resolve()
      await scan
    }
  })
})
