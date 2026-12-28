import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ShieldProviderError } from '../../../src/core/dapp/shield-provider.ts'
import { dappSiteKey } from '../../../src/core/dapp/site-scope.ts'
import { marginalFeeForTier } from '../../../src/core/zcash/fee-policy.ts'
import { ConfidentialFundingCoordinator } from '../../../src/background/confidential/confidential-funding-coordinator.ts'
import { fingerprintConfidentialValue } from '../../../src/services/shield/funding/model.ts'
import {
  TransactionSubmissionUnknownError,
  ZcashFeeQuoteExpiredError
} from '../../../src/core/zcash/transfer-result.ts'

const storage = {
  async get() {
    return {}
  },
  async set() {},
  async remove() {}
}
globalThis.location = { href: 'chrome-extension://test/index.html', pathname: '/index.html' }
globalThis.chrome = {
  storage: { local: storage, session: storage, onChanged: { addListener() {} } },
  runtime: {
    id: 'test',
    getURL: path => `chrome-extension://test${path}`,
    async sendMessage() {}
  }
}

const { handleShieldDAppRequest, resolveShieldDappScope } = await import(
  '../../../src/background/dapp/shield/shield-dapp-handler.ts'
)

const scope = {
  network: 'mainnet',
  keyDomainId: 'wallet:one',
  accountId: 'account:one'
}
const operationId = 'd065c72d-9db6-411d-ab1b-f5e977b5c55a'
const site = 'https://shop.example'
const embeddedSite = dappSiteKey(site, 'https://host.example')
const depositAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
const zcashChainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
const publicTransferParams = {
  layer: 'near-confidential',
  token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
  amount: '0.10',
  destination: {
    kind: 'public',
    chainId: 'eip155:1',
    address: '0x1111111111111111111111111111111111111111'
  }
}

function shieldDeposit(expiresAt) {
  return {
    ...scope,
    depositId: operationId,
    requestId: 'request-one',
    source: { chainId: zcashChainId },
    depositAddress,
    refundAddress: 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu',
    amountRaw: '10000000',
    expectedOutputRaw: '9900000',
    minimumOutputRaw: '9800000',
    expiresAt,
    phase: 'awaiting-payment'
  }
}

function grantedSite(input) {
  return {
    origin: site,
    scope,
    readScope: async () => scope,
    walletConnected: async () => true,
    ...input
  }
}

test('refresh status checks and queries the exact site pair without exposing it', async () => {
  const report = {
    id: operationId,
    layer: 'near-confidential',
    action: 'receive',
    status: 'processing',
    providerStatus: 'PROCESSING'
  }
  const result = await handleShieldDAppRequest(
    grantedSite({
      origin: embeddedSite,
      walletConnected: async key => key === embeddedSite,
      method: 'shield_getTransactionStatus',
      params: { layer: 'near-confidential', operationId },
      coordinator: {
        shieldDapp: {
          readShieldDappStatus: async input => {
            assert.deepEqual(input, { origin: embeddedSite, scope, operationId })
            return { ...report }
          }
        }
      }
    })
  )
  assert.deepEqual(result, report)
})

test('public Shield transfer prepares, asks for approval, and confirms', async () => {
  const calls = []
  const result = await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_transfer',
      params: publicTransferParams,
      coordinator: {
        shieldDapp: {
          prepareShieldDappTransfer: async input => {
            calls.push(['prepare', input])
            return {
              planId: operationId,
              phase: 'prepared',
              payloadFingerprint: 'a'.repeat(64),
              amount: '0.10',
              symbol: 'BNB',
              chainName: 'BNB Smart Chain',
              assetId: 'eip155:56/slip44:714',
              sourceAddress: '0x2222222222222222222222222222222222222222',
              expectedReceive: '0.05',
              expectedSymbol: 'ETH',
              quoteDifference: '0.001',
              destinationAddress: '0x1111111111111111111111111111111111111111',
              destinationChainName: 'Ethereum',
              destinationSymbol: 'ETH',
              destinationAssetId: 'eip155:1/slip44:60'
            }
          },
          reportStoredShieldDappPlan: plan => ({
            id: plan.planId,
            layer: 'near-confidential',
            action: 'transfer',
            status: 'authorized',
            source: {
              chainId: 'eip155:56',
              assetId: 'eip155:56/slip44:714',
              symbol: 'BNB',
              amount: '0.10'
            },
            destination: {
              chainId: 'eip155:1',
              assetId: 'eip155:1/slip44:60',
              symbol: 'ETH',
              amount: '0.05'
            },
            references: { transactionHashes: ['0xabc'], orderId: 'order-1' }
          })
        },
        confirm: async (planId, fingerprint) => {
          calls.push(['confirm', planId, fingerprint])
          return {
            planId,
            phase: 'authorized',
            operation: 'withdraw'
          }
        },
        cancel: async planId => {
          calls.push(['cancel', planId])
        }
      },
      requestApproval: async (action, summary) => {
        calls.push(['approval', action, summary])
        return true
      }
    })
  )

  assert.equal(calls[0][0], 'prepare')
  assert.equal(calls[0][1].origin, site)
  assert.equal(calls[0][1].amount, '0.10')
  assert.equal(calls[0][1].destination.address, '0x1111111111111111111111111111111111111111')
  assert.equal(calls[1][0], 'approval')
  assert.equal(calls[1][1], 'shieldTransfer')
  assert.equal(calls[1][2].destinationChainName, 'Ethereum')
  assert.equal(calls[1][2].layer, 'near-confidential')
  assert.equal(calls[1][2].sourceAddress, '0x2222222222222222222222222222222222222222')
  assert.equal(calls[1][2].quoteDifference, '0.001')
  assert.equal(calls[1][2].networkFee, undefined)
  assert.equal(calls[1][2].planId, undefined)
  assert.equal(calls[2][0], 'confirm')
  assert.deepEqual(result, {
    id: operationId,
    layer: 'near-confidential',
    action: 'transfer',
    status: 'authorized',
    source: {
      chainId: 'eip155:56',
      assetId: 'eip155:56/slip44:714',
      symbol: 'BNB',
      amount: '0.10'
    },
    destination: {
      chainId: 'eip155:1',
      assetId: 'eip155:1/slip44:60',
      symbol: 'ETH',
      amount: '0.05'
    },
    references: { transactionHashes: ['0xabc'], orderId: 'order-1' }
  })
})

test('Shield receive approval shows the source account, quote, and network fee', async () => {
  let summary = null
  await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_receive',
      params: {
        layer: 'near-confidential',
        source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10'
      },
      coordinator: {
        shieldDapp: {
          prepareShieldDappReceive: async () => ({
            planId: operationId,
            phase: 'prepared',
            payloadFingerprint: 'b'.repeat(64),
            amount: '0.10',
            symbol: 'BNB',
            chainName: 'BNB Smart Chain',
            assetId: 'eip155:56/slip44:714',
            sourceAddress: '0x2222222222222222222222222222222222222222',
            expectedReceive: '0.099',
            expectedSymbol: 'BNB',
            quoteDifference: '0.001',
            networkFee: '0.0001',
            networkFeeSymbol: 'BNB'
          }),
          reportStoredShieldDappPlan: plan => ({
            id: plan.planId,
            layer: 'near-confidential',
            action: 'receive',
            status: 'authorized'
          })
        },
        confirm: async () => ({ planId: operationId, operation: 'deposit', phase: 'authorized' }),
        cancel: async () => {
          throw new Error('not called')
        }
      },
      requestApproval: async (action, approval) => {
        summary = { action, approval }
        return true
      }
    })
  )

  assert.deepEqual(summary, {
    action: 'shieldReceive',
    approval: {
      layer: 'near-confidential',
      amount: '0.10',
      symbol: 'BNB',
      chainName: 'BNB Smart Chain',
      assetId: 'eip155:56/slip44:714',
      sourceAddress: '0x2222222222222222222222222222222222222222',
      expectedReceive: '0.099',
      expectedSymbol: 'BNB',
      quoteDifference: '0.001',
      networkFee: '0.0001',
      networkFeeSymbol: 'BNB'
    }
  })
})

test('Shield Deposit renews its fee within the original approval', async testContext => {
  const payloadFingerprint = 'd'.repeat(64)
  const assetId = `${zcashChainId}/slip44:133`
  const payment = Object.freeze({
    ...scope,
    depositId: operationId,
    requestId: payloadFingerprint,
    depositAddress,
    amountRaw: '10000000',
    feeZats: '15000',
    marginalFeeZats: 5000,
    feeQuoteId: 'approved-rate',
    submissionDeadline: Date.now() + 60_000
  })
  let submissions = 0
  let latest = payment
  let failSubmission
  const report = {
    id: operationId,
    layer: 'near-confidential',
    action: 'receive',
    status: 'processing',
    depositAddress
  }
  const unexpectedPlanAction = () =>
    assert.fail('External payment must not confirm or cancel an internal plan')
  const input = grantedSite({
    method: 'shield_receive',
    params: {
      layer: 'near-confidential',
      source: { chainId: zcashChainId, assetId },
      amount: '0.10'
    },
    coordinator: {
      shieldDapp: {
        prepareShieldDappReceive: async () => ({
          planId: operationId,
          phase: 'awaiting-payment',
          payloadFingerprint,
          amount: '0.10',
          symbol: 'ZEC',
          chainName: 'Zcash',
          assetId,
          sourceAddress: depositAddress,
          expectedReceive: '0.099',
          expectedSymbol: 'ZEC'
        })
      },
      quoteShieldDappZcashReceive: async (input, reviewed) => {
        assert.deepEqual(input, { origin: site, scope, operationId, payloadFingerprint })
        if (reviewed) assert.equal(reviewed, payment)
        return latest
      },
      submitShieldDappZcashReceive: async ({ origin, payment: approvedPayment, verifySite }) => {
        submissions++
        assert.equal(origin, site)
        assert.equal(approvedPayment, latest)
        await verifySite()
        if (failSubmission) throw failSubmission()
        return { ...report, id: approvedPayment.depositId }
      },
      confirm: unexpectedPlanAction,
      cancel: unexpectedPlanAction
    }
  })
  const assertActive = () => {}
  const confirmReceive = (requestApproval, overrides) => {
    submissions = 0
    latest = payment
    return handleShieldDAppRequest({ ...input, requestApproval, ...overrides })
  }

  for (const [name, feeZats, refreshedFee] of [
    ['a renewed same-price quote submits in one confirmation', '15000'],
    ['a changed total requires another confirmation in the same approval', '17000', '0.00017']
  ]) {
    await testContext.test(name, async () => {
      const result = await confirmReceive(async (action, approval, { shieldDeposit }) => {
        assert.equal(action, 'shieldReceive')
        assert.equal(approval.symbol, 'ZEC')
        assert.equal(approval.chainName, 'Zcash')
        assert.equal(approval.networkFee, '0.00015')
        assert.equal(approval.networkFeeSymbol, 'ZEC')
        assert.equal(approval.networkFeeExpiresAt, String(payment.submissionDeadline))
        assert.equal('feeQuoteId' in approval, false)
        latest = {
          ...payment,
          feeZats,
          feeQuoteId: 'renewed-rate',
          submissionDeadline: payment.submissionDeadline + 1000
        }
        if (refreshedFee) {
          const fee = {
            networkFee: refreshedFee,
            networkFeeExpiresAt: String(latest.submissionDeadline)
          }
          assert.deepEqual(await shieldDeposit.refresh(), fee)
          assert.deepEqual(await shieldDeposit.confirm(approval.networkFee, assertActive), fee)
          assert.equal(submissions, 0)
        }
        assert.equal(
          await shieldDeposit.confirm(refreshedFee ?? approval.networkFee, assertActive),
          undefined
        )
        return true
      })
      assert.equal(submissions, 1)
      assert.deepEqual(result, report)
    })
  }

  await testContext.test(
    'the final typed fee rejection returns a new review and allows retry',
    async () => {
      failSubmission = () => {
        latest = {
          ...payment,
          feeZats: '19000',
          feeQuoteId: 'replacement-rate',
          submissionDeadline: payment.submissionDeadline + 1000
        }
        return new ZcashFeeQuoteExpiredError()
      }
      const result = await confirmReceive(async (_action, approval, { shieldDeposit }) => {
        const fee = await shieldDeposit.confirm(approval.networkFee, assertActive)
        assert.deepEqual(fee, {
          networkFee: '0.00019',
          networkFeeExpiresAt: String(latest.submissionDeadline)
        })
        assert.equal(submissions, 1)
        failSubmission = undefined
        assert.equal(await shieldDeposit.confirm(fee.networkFee, assertActive), undefined)
        return true
      })
      assert.equal(result.status, 'processing')
      assert.equal(submissions, 2)
    }
  )

  await testContext.test(
    'cancelling after re-review prevents both refresh and payment',
    async () => {
      let closedHooks
      await assert.rejects(
        confirmReceive(async (_action, approval, { shieldDeposit }) => {
          closedHooks = shieldDeposit
          latest = { ...payment, feeZats: '17000' }
          const fee = await shieldDeposit.confirm(approval.networkFee, assertActive)
          assert.equal(fee.networkFee, '0.00017')
          return false
        }),
        { code: 4001 }
      )
      await assert.rejects(closedHooks.refresh(), { code: 4001 })
      await assert.rejects(closedHooks.confirm('0.00017', assertActive), { code: 4001 })
      assert.equal(submissions, 0)
    }
  )

  let connected = true
  await assert.rejects(
    confirmReceive(
      async (_action, approval, { shieldDeposit }) => {
        connected = false
        await shieldDeposit.confirm(approval.networkFee, assertActive)
        return true
      },
      { walletConnected: async () => connected }
    ),
    { code: 4100 }
  )
  assert.equal(submissions, 0)

  const unknown = new TransactionSubmissionUnknownError('ab'.repeat(32))
  failSubmission = () => unknown
  await assert.rejects(
    confirmReceive(async (_action, approval, { shieldDeposit }) => {
      await shieldDeposit.confirm(approval.networkFee, assertActive)
      return true
    }),
    error => error === unknown
  )
  assert.equal(submissions, 1)

  let active = true
  failSubmission = undefined
  const coordinator = {
    ...input.coordinator,
    quoteShieldDappZcashReceive: async (order, reviewed) => {
      if (reviewed) active = false
      return input.coordinator.quoteShieldDappZcashReceive(order, reviewed)
    }
  }
  await assert.rejects(
    confirmReceive(
      async (_action, approval, { shieldDeposit }) => {
        await shieldDeposit.confirm(approval.networkFee, () => {
          if (!active) throw new Error('Approval closed')
        })
        return true
      },
      { coordinator }
    ),
    /Approval closed/
  )
  assert.equal(submissions, 0)
})

test('the native Shield deposit enforces expiry and coalesces duplicate confirmations', async testContext => {
  const now = 1_000
  const deposit = {
    ...shieldDeposit(now + 60_000),
    dappSiteFingerprint: await fingerprintConfidentialValue(embeddedSite)
  }
  let record = deposit
  let clock = now
  let feeHasChanged = false
  let broadcastCount = 0
  const payment = Object.freeze({
    ...deposit,
    accountIndex: 0,
    feeZats: '15000',
    marginalFeeZats: 5000,
    feeQuoteId: 'approved-fee-quote',
    submissionDeadline: now + 30_000
  })
  const coordinator = new ConfidentialFundingCoordinator({
    network: scope.network,
    now: () => clock,
    evmNetworks: [],
    store: { getExternalDeposit: async () => record },
    scheduleMonitoring: async () => {},
    quoteZcashShieldDeposit: async () => payment,
    broadcastZcashShieldDeposit: async (approvedPayment, verifySite) => {
      assert.equal(approvedPayment, payment)
      await verifySite()
      if (feeHasChanged) throw new ZcashFeeQuoteExpiredError()
      broadcastCount += 1
      const txHash = 'ab'.repeat(32)
      record = { ...deposit, phase: 'processing', originTxHash: txHash }
      return { txHash }
    }
  })
  testContext.mock.method(coordinator.shieldDapp, 'readShieldDappStatus', async () => ({
    status: record.phase
  }))
  const quoteInput = {
    origin: embeddedSite,
    scope,
    operationId,
    payloadFingerprint: deposit.requestId
  }
  assert.equal(await coordinator.quoteShieldDappZcashReceive(quoteInput), payment)
  const input = { origin: embeddedSite, payment, verifySite: async () => {} }
  await assert.rejects(
    coordinator.quoteShieldDappZcashReceive({ ...quoteInput, origin: site }),
    /deposit is unavailable/i
  )
  await assert.rejects(
    coordinator.submitShieldDappZcashReceive({ ...input, origin: site }),
    /deposit is unavailable/i
  )

  clock = deposit.expiresAt
  await assert.rejects(coordinator.quoteShieldDappZcashReceive(quoteInput), /quote has expired/i)
  await assert.rejects(coordinator.submitShieldDappZcashReceive(input), /quote has expired/i)
  clock = payment.submissionDeadline
  await assert.rejects(coordinator.submitShieldDappZcashReceive(input), ZcashFeeQuoteExpiredError)
  clock = now
  for (const change of [
    { dappSiteFingerprint: await fingerprintConfidentialValue(site) },
    { depositAddress: 'new-deposit-address' },
    { refundAddress: deposit.refundAddress.toUpperCase() },
    { amountRaw: '20000000' },
    { expectedOutputRaw: '9950000' },
    { minimumOutputRaw: '9700000' },
    { expiresAt: deposit.expiresAt + 1 }
  ]) {
    record = { ...deposit, ...change }
    await assert.rejects(
      coordinator.quoteShieldDappZcashReceive(quoteInput, payment),
      /deposit is unavailable/i
    )
    await assert.rejects(coordinator.submitShieldDappZcashReceive(input), /deposit is unavailable/i)
  }
  record = deposit
  feeHasChanged = true
  await assert.rejects(coordinator.submitShieldDappZcashReceive(input), ZcashFeeQuoteExpiredError)
  assert.equal(broadcastCount, 0)
  assert.equal(record.phase, 'awaiting-payment')

  feeHasChanged = false
  const first = coordinator.submitShieldDappZcashReceive(input)
  const duplicate = coordinator.submitShieldDappZcashReceive(input)
  assert.deepEqual(await Promise.all([first, duplicate]), [
    { status: 'processing' },
    { status: 'processing' }
  ])
  assert.deepEqual(await coordinator.submitShieldDappZcashReceive(input), { status: 'processing' })
  assert.equal(broadcastCount, 1)
})

test('a typed payer fee rejection leaves the Shield deposit retryable with a newly reviewed fee', async testContext => {
  const replaceProperty = (target, key, value) => {
    const original = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    testContext.after(() => {
      if (original) Object.defineProperty(target, key, original)
      else delete target[key]
    })
  }
  const storage = {
    async get() {
      return {}
    },
    async set() {},
    async remove() {}
  }
  replaceProperty(navigator, 'locks', { request: async (_name, operation) => operation() })
  replaceProperty(globalThis, 'location', {
    href: 'chrome-extension://test/index.html',
    pathname: '/index.html'
  })
  replaceProperty(globalThis, 'chrome', {
    storage: { local: storage, session: storage, onChanged: { addListener() {} } },
    runtime: {
      id: 'test',
      getURL: path => `chrome-extension://test${path}`,
      async sendMessage() {}
    }
  })
  const [
    { broadcastShieldZcashDeposit, quoteShieldZcashDeposit },
    { syncScheduler },
    { transactionRecorder },
    { backgroundZcashWalletRuntime },
    { zcashTxMonitor },
    { useWalletStore }
  ] = await Promise.all([
    import('../../../src/background/dapp/shield/shield-zcash-deposit-broadcast.ts'),
    import('../../../src/background/sync/sync-scheduler.ts'),
    import('../../../src/background/transactions/transaction-recorder.ts'),
    import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts'),
    import('../../../src/background/chains/zcash/zcash-tx-monitor.ts'),
    import('../../../src/store/wallet-store.ts')
  ])
  const accountIndex = 2
  const accountKey = `${scope.network}_${scope.keyDomainId}_${scope.accountId}`
  const feeQuote = {
    id: 'reviewed-fee-rate',
    standardMarginalFeeZats: 5000,
    expiresAt: Date.now() + 60_000
  }
  const marginalFeeZats = marginalFeeForTier('standard', feeQuote.standardMarginalFeeZats)
  const estimate = { feeQuote, marginalFeeZats: String(marginalFeeZats), feeZats: '20000' }
  const deposit = shieldDeposit(feeQuote.expiresAt + 60_000)
  const transactions = []
  replaceProperty(globalThis, 'indexedDB', {
    open() {
      const request = {
        result: {
          transaction: () => ({
            objectStore: () => ({
              get: () => {
                const response = { result: transactions }
                queueMicrotask(() => response.onsuccess())
                return response
              }
            })
          })
        }
      }
      queueMicrotask(() => request.onsuccess())
      return request
    }
  })
  testContext.mock.method(useWalletStore, 'getState', () => ({
    currentNetwork: scope.network,
    currentWalletId: scope.keyDomainId,
    currentAccountId: scope.accountId,
    getWallet: () => ({ keySource: 'software' }),
    getAccount: () => ({
      derivationIndex: accountIndex,
      addresses: { transparent: deposit.refundAddress }
    })
  }))
  testContext.mock.method(syncScheduler, 'pauseForTx', () => {})
  testContext.mock.method(syncScheduler, 'resumeAfterTx', () => {})
  testContext.mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)
  testContext.mock.method(syncScheduler, 'runTransactionCatchUp', async () => 'completed')
  const monitor = testContext.mock.method(zcashTxMonitor, 'addTransaction', async () => {})
  testContext.mock.method(backgroundZcashWalletRuntime, 'getNetwork', () => scope.network)
  testContext.mock.method(transactionRecorder, 'addTransaction', async ({ transaction }) => {
    const row = { ...transaction, id: `deposit-transaction-${transactions.length + 1}` }
    transactions.push(row)
    return row
  })
  const update = testContext.mock.method(
    transactionRecorder,
    'updateTransaction',
    async (_key, id, changes) => {
      Object.assign(
        transactions.find(transaction => transaction.id === id),
        changes
      )
    }
  )
  const txHash = 'ab'.repeat(32)
  const workerSend = testContext.mock.fn(async () => ({
    status: 'success',
    finalTxId: txHash,
    txIds: [txHash]
  }))
  workerSend.mock.mockImplementationOnce(async () => {
    throw new ZcashFeeQuoteExpiredError()
  })
  const getFeeQuote = testContext.mock.fn(async () => feeQuote)
  const estimateTransferFee = testContext.mock.fn(async () => estimate)
  estimateTransferFee.mock.mockImplementationOnce(async () => ({ ...estimate, feeZats: '15000' }))
  testContext.mock.method(backgroundZcashWalletRuntime, 'getWalletCore', async () => ({
    syncSessionSetup: async () => {},
    getBalance: async () => ({ transparent: '1', confirmed: { transparent: '1' } }),
    getFeeQuote,
    estimateTransferFee,
    getLatestBlock: async () => 100,
    sendTransaction: workerSend
  }))

  const payment = await quoteShieldZcashDeposit(deposit)
  await assert.rejects(
    broadcastShieldZcashDeposit(payment, async () => {}),
    ZcashFeeQuoteExpiredError
  )
  assert.equal(getFeeQuote.mock.callCount(), 1)
  assert.deepEqual(estimateTransferFee.mock.calls[0].arguments, [
    depositAddress,
    '0.1',
    undefined,
    marginalFeeZats,
    'transparent',
    undefined,
    feeQuote.id
  ])
  assert.equal(estimateTransferFee.mock.callCount(), 1)
  assert.equal(transactions[0].fee, '0.00015')
  assert.equal(workerSend.mock.callCount(), 1)
  assert.deepEqual(workerSend.mock.calls[0].arguments, [
    {
      to: depositAddress,
      amount: '0.1',
      fundingSource: 'transparent',
      marginalFeeZats,
      feeQuoteId: feeQuote.id
    },
    '15000',
    feeQuote.expiresAt,
    accountIndex,
    { accountKey, transactionId: 'deposit-transaction-1' },
    true
  ])
  assert.deepEqual(update.mock.calls[0].arguments.slice(2), [
    { status: 'failed', notified: true },
    { onlyIfUnsubmitted: true }
  ])
  assert.equal(monitor.mock.callCount(), 0)
  assert.equal(transactions[0].txHash, '')

  const retry = await quoteShieldZcashDeposit(deposit)
  assert.deepEqual(await broadcastShieldZcashDeposit(retry, async () => {}), { txHash })
  assert.equal(workerSend.mock.callCount(), 2)
  assert.equal(workerSend.mock.calls[1].arguments[1], '20000')
  assert.equal(transactions[1].fee, '0.0002')
  assert.equal(transactions[1].txHash, txHash)
  assert.equal(monitor.mock.callCount(), 1)

  await testContext.test(
    'a worker quote expiring during estimation is renewed before review',
    async () => {
      const renewedQuote = {
        ...feeQuote,
        id: 'renewed-fee-rate',
        expiresAt: feeQuote.expiresAt + 1000
      }
      getFeeQuote.mock.mockImplementationOnce(
        async () => renewedQuote,
        getFeeQuote.mock.callCount() + 1
      )
      estimateTransferFee.mock.mockImplementationOnce(async () => {
        throw new ZcashFeeQuoteExpiredError()
      })
      estimateTransferFee.mock.mockImplementationOnce(
        async () => ({ ...estimate, feeQuote: renewedQuote }),
        estimateTransferFee.mock.callCount() + 1
      )

      const reviewed = await quoteShieldZcashDeposit(deposit)
      assert.equal(reviewed.feeQuoteId, renewedQuote.id)
      assert.equal(reviewed.submissionDeadline, renewedQuote.expiresAt)
      assert.equal(workerSend.mock.callCount(), 2)
    }
  )
})

test('rejected Shield receive cancels the prepared plan and returns 4001', async () => {
  const calls = []
  await assert.rejects(
    handleShieldDAppRequest(
      grantedSite({
        method: 'shield_receive',
        params: {
          layer: 'near-confidential',
          source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
          amount: '0.10'
        },
        coordinator: {
          shieldDapp: {
            prepareShieldDappReceive: async () => {
              calls.push('prepare')
              return {
                planId: operationId,
                phase: 'prepared',
                payloadFingerprint: 'c'.repeat(64),
                amount: '0.10',
                symbol: 'BNB',
                chainName: 'BNB Smart Chain',
                assetId: 'eip155:56/slip44:714',
                sourceAddress: '0x2222222222222222222222222222222222222222',
                expectedReceive: '0.099',
                expectedSymbol: 'BNB'
              }
            },
            reportStoredShieldDappPlan: () => {
              throw new Error('not called')
            }
          },
          cancel: async planId => {
            calls.push(['cancel', planId])
          },
          confirm: async () => {
            throw new Error('not called')
          },
        },
        requestApproval: async () => false
      })
    ),
    error => error instanceof ShieldProviderError && error.code === 4001
  )
  assert.deepEqual(calls, ['prepare', ['cancel', operationId]])
})

test('confidential Shield transfer accepts another EVM account', async () => {
  const accountId = '0x3333333333333333333333333333333333333333'
  const calls = []
  await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_getQuote',
      params: {
        layer: 'near-confidential',
        action: 'transfer',
        token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10',
        destination: { kind: 'confidential', accountId }
      },
      coordinator: {
        shieldDapp: {
          quoteShieldDapp: async input => {
            calls.push(input.destination)
            return {
              layer: 'near-confidential',
              action: 'transfer',
              amount: '0.10',
              fee: '0',
              expectedReceive: '0.10',
              expiresAt: 1,
              source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714', symbol: 'BNB' },
              destination: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714', symbol: 'BNB' }
            }
          }
        }
      }
    })
  )
  const prepared = await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_transfer',
      params: {
        layer: 'near-confidential',
        token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10',
        destination: {
          kind: 'confidential',
          accountId,
          chainId: 'eip155:1'
        }
      },
      coordinator: {
        shieldDapp: {
          prepareShieldDappTransfer: async input => {
            calls.push(input.destination)
            return {
              planId: operationId,
              phase: 'prepared',
              payloadFingerprint: 'c'.repeat(64),
              amount: '0.10',
              symbol: 'BNB',
              chainName: 'BNB Smart Chain',
              assetId: 'eip155:56/slip44:714',
              destinationAddress: accountId,
              destinationChainName: 'NEAR Confidential',
              destinationSymbol: 'BNB',
              destinationAssetId: 'eip155:56/slip44:714',
              sourceAddress: '0x2222222222222222222222222222222222222222',
              expectedReceive: '0.099',
              expectedSymbol: 'BNB'
            }
          },
          reportStoredShieldDappPlan: () => ({
            id: operationId,
            layer: 'near-confidential',
            action: 'transfer',
            status: 'authorized'
          })
        },
        confirm: async () => ({ planId: operationId, operation: 'confidential-transfer' }),
        cancel: async () => {
          throw new Error('not called')
        }
      },
      requestApproval: async (_action, summary) => {
        calls.push(summary.destinationChainName)
        return true
      }
    })
  )
  assert.deepEqual(calls, [
    { kind: 'confidential', accountId },
    {
      kind: 'confidential',
      accountId,
      chainId: 'eip155:1'
    },
    'NEAR Confidential'
  ])
  assert.equal(prepared.status, 'authorized')
})

test('confidential Shield transfer returns a started plan without confirming again', async () => {
  const calls = []
  const report = await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_transfer',
      params: {
        layer: 'near-confidential',
        token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10',
        destination: {
          kind: 'confidential',
          accountId: '0x3333333333333333333333333333333333333333'
        }
      },
      coordinator: {
        shieldDapp: {
          prepareShieldDappTransfer: async () => ({
            planId: operationId,
            phase: 'submitting',
            payloadFingerprint: 'c'.repeat(64),
            amount: '0.10',
            symbol: 'BNB',
            chainName: 'BNB Smart Chain',
            assetId: 'eip155:56/slip44:714',
            destinationAddress: '0x3333333333333333333333333333333333333333',
            destinationChainName: 'NEAR Confidential',
            destinationSymbol: 'BNB',
            destinationAssetId: 'eip155:56/slip44:714',
            sourceAddress: '0x2222222222222222222222222222222222222222',
            expectedReceive: '0.099',
            expectedSymbol: 'BNB'
          }),
          reportStoredShieldDappPlan: plan => ({
            id: plan.planId,
            layer: 'near-confidential',
            action: 'transfer',
            status: 'submitting'
          })
        },
        getPlan: async planId => {
          calls.push(['get', planId])
          return { planId, phase: 'submitting' }
        },
        confirm: async () => {
          throw new Error('not called')
        }
      },
      requestApproval: async () => {
        throw new Error('not called')
      }
    })
  )
  assert.deepEqual(calls, [['get', operationId]])
  assert.equal(report.status, 'submitting')
})

test('Shield transfer rejects a selected destination token', async () => {
  await assert.rejects(
    handleShieldDAppRequest(
      grantedSite({
        method: 'shield_transfer',
        params: {
          layer: 'near-confidential',
          token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
          amount: '0.10',
          destination: {
            kind: 'public',
            chainId: 'eip155:1',
            assetId: 'eip155:1/slip44:60',
            address: '0x1111111111111111111111111111111111111111'
          }
        },
        coordinator: {
          shieldDapp: {
            prepareShieldDappTransfer: async () => {
              throw new Error('not called')
            }
          }
        },
        requestApproval: async () => true
      })
    ),
    error =>
      error instanceof ShieldProviderError &&
      error.code === -32602 &&
      error.message === 'Shield destination token cannot be selected.'
  )
})

test('confidential Shield transfer rejects a non-EVM or zero account', async () => {
  for (const accountId of ['someone.near', '0x0000000000000000000000000000000000000000']) {
    await assert.rejects(
      handleShieldDAppRequest(
        grantedSite({
          method: 'shield_transfer',
          params: {
            layer: 'near-confidential',
            token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
            amount: '0.10',
            destination: { kind: 'confidential', accountId }
          },
          coordinator: {
            shieldDapp: {
              prepareShieldDappTransfer: async () => {
                throw new Error('not called')
              }
            }
          },
          requestApproval: async () => true
        })
      ),
      error => error instanceof ShieldProviderError && error.code === -32602
    )
  }
})

test('status refresh rejects a missing or malformed operation id', async () => {
  const coordinator = {
    shieldDapp: {
      readShieldDappStatus: async () => {
        throw new Error('not called')
      }
    }
  }
  for (const params of [
    { layer: 'near-confidential' },
    { layer: 'near-confidential', operationId: 'not an id' }
  ]) {
    await assert.rejects(
      handleShieldDAppRequest(
        grantedSite({ method: 'shield_getTransactionStatus', params, coordinator })
      ),
      error => error instanceof ShieldProviderError && error.code === -32602
    )
  }
})

test('imported EVM account supplies a Shield scope after the retained pointer is cleared', () => {
  assert.deepEqual(
    resolveShieldDappScope({
      network: 'mainnet',
      activeAccount: { walletId: 'wallet:private-key-v2:evm', accountId: 'account:evm' },
      retainedWalletId: null,
      retainedAccountId: null
    }),
    {
      network: 'mainnet',
      keyDomainId: 'wallet:private-key-v2:evm',
      accountId: 'account:evm'
    }
  )
})

test('Shield scope stays empty when neither active nor retained account is selected', () => {
  assert.equal(
    resolveShieldDappScope({
      network: 'mainnet',
      activeAccount: null,
      retainedWalletId: null,
      retainedAccountId: null
    }),
    null
  )
})

test('Shield quote accepts a swap type and rejects an unsupported one', async () => {
  const calls = []
  const quote = {
    layer: 'near-confidential',
    action: 'receive',
    swapType: 'EXACT_INPUT',
    amount: '0.10',
    amountIn: '0.10',
    fee: '0',
    expectedReceive: '0.099',
    depositAddress: '0x1111111111111111111111111111111111111111',
    expiresAt: 1,
    source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714', symbol: 'BNB' },
    destination: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714', symbol: 'BNB' }
  }
  for (const swapType of ['EXACT_INPUT', 'EXACT_OUTPUT', 'FLEX_INPUT']) {
    await handleShieldDAppRequest(
      grantedSite({
        method: 'shield_getQuote',
        params: {
          layer: 'near-confidential',
          action: 'receive',
          amount: '0.10',
          swapType,
          source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' }
        },
        coordinator: {
          shieldDapp: {
            quoteShieldDapp: async input => {
              calls.push(input.swapType)
              return { ...quote, swapType }
            }
          }
        }
      })
    )
  }
  const omitted = await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_getQuote',
      params: {
        layer: 'near-confidential',
        action: 'transfer',
        token: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10',
        destination: {
          kind: 'confidential',
          accountId: '0x3333333333333333333333333333333333333333'
        }
      },
      coordinator: {
        shieldDapp: {
          quoteShieldDapp: async input => {
            calls.push(input.swapType ?? 'omitted')
            return { ...quote, action: 'transfer' }
          }
        }
      }
    })
  )
  assert.deepEqual(calls, ['EXACT_INPUT', 'EXACT_OUTPUT', 'FLEX_INPUT', 'omitted'])
  assert.equal(omitted.depositAddress, quote.depositAddress)
  assert.equal(omitted.amountIn, quote.amountIn)
  await assert.rejects(
    handleShieldDAppRequest(
      grantedSite({
        method: 'shield_getQuote',
        params: {
          layer: 'near-confidential',
          action: 'receive',
          amount: '0.10',
          swapType: 'ANY_INPUT',
          source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' }
        },
        coordinator: {
          shieldDapp: {
            quoteShieldDapp: async () => {
              throw new Error('not called')
            }
          }
        }
      })
    ),
    error => error instanceof ShieldProviderError && /swap type is invalid/i.test(error.message)
  )
})

test('a disconnected site cannot read or use Shield account data', async () => {
  const touched = []
  const coordinator = {
    shieldDapp: {
      refreshShieldDappBalances: async () => touched.push('balances'),
      quoteShieldDapp: async () => touched.push('quote'),
      readShieldDappStatus: async () => touched.push('status'),
      prepareShieldDappReceive: async () => touched.push('receive'),
      prepareShieldDappTransfer: async () => touched.push('transfer')
    }
  }
  const requests = [
    ['shield_refreshBalances', { layer: 'near-confidential' }],
    [
      'shield_getQuote',
      {
        layer: 'near-confidential',
        action: 'receive',
        amount: '0.10',
        source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' }
      }
    ],
    ['shield_getTransactionStatus', { layer: 'near-confidential', operationId }],
    [
      'shield_receive',
      {
        layer: 'near-confidential',
        source: { chainId: 'eip155:56', assetId: 'eip155:56/slip44:714' },
        amount: '0.10'
      }
    ],
    ['shield_transfer', publicTransferParams]
  ]
  for (const [method, params] of requests) {
    await assert.rejects(
      handleShieldDAppRequest(
        grantedSite({
          method,
          coordinator,
          params,
          walletConnected: async () => false,
          requestApproval: async () => true
        })
      ),
      error => error instanceof ShieldProviderError && error.code === 4100
    )
  }
  assert.deepEqual(touched, [])
})

test('a Shield transfer disconnected during approval is cancelled before confirmation', async () => {
  const calls = []
  let connected = true
  await assert.rejects(
    handleShieldDAppRequest(
      grantedSite({
        method: 'shield_transfer',
        params: publicTransferParams,
        coordinator: {
          shieldDapp: {
            prepareShieldDappTransfer: async () => ({
              planId: operationId,
              phase: 'prepared',
              payloadFingerprint: 'd'.repeat(64),
              amount: '0.10',
              symbol: 'BNB',
              chainName: 'BNB Smart Chain',
              assetId: 'eip155:56/slip44:714',
              sourceAddress: '0x2222222222222222222222222222222222222222',
              expectedReceive: '0.05',
              expectedSymbol: 'ETH',
              destinationAddress: '0x1111111111111111111111111111111111111111',
              destinationChainName: 'Ethereum'
            })
          },
          cancel: async planId => {
            calls.push(['cancel', planId])
          },
          confirm: async () => {
            calls.push('confirm')
          }
        },
        walletConnected: async () => connected,
        requestApproval: async () => {
          connected = false
          return true
        }
      })
    ),
    error => error instanceof ShieldProviderError && error.code === 4100
  )
  assert.deepEqual(calls, [['cancel', operationId]])
})

test('Shield balance refresh returns the connected account balances', async () => {
  const balances = [{ chainId: 'eip155:1', symbol: 'ETH', amount: '1' }]
  const result = await handleShieldDAppRequest(
    grantedSite({
      method: 'shield_refreshBalances',
      params: { layer: 'near-confidential' },
      coordinator: {
        shieldDapp: {
          refreshShieldDappBalances: async accountScope => {
            assert.deepEqual(accountScope, scope)
            return balances
          }
        }
      }
    })
  )
  assert.deepEqual(result, { layer: 'near-confidential', balances })
})

test('four.meme quote and MCA 1Click methods require a connected site', async () => {
  const fourMeme = {
    chain: 56,
    token: {
      chainId: 56,
      assetId: 'eip155:56/erc20:0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
    },
    referenceId: 'order-1'
  }
  const requests = [
    ['shield_getQuote', { layer: 'omni-trade', amount: '0.10', fourMeme }],
    [
      'shield_quoteFourMemeMcaSetup',
      {
        layer: 'near-confidential',
        amount: '0.10',
        fourMeme,
        dry: true,
        paymentAmount: '63000',
        refundTo: '0x2222222222222222222222222222222222222222',
        customRecipientMsg: '{"w":[]}'
      }
    ],
    [
      'shield_getFourMemeMcaSetupStatus',
      {
        fourMeme,
        depositAddress: '0x3333333333333333333333333333333333333333'
      }
    ]
  ]
  for (const [method, params] of requests) {
    await assert.rejects(
      handleShieldDAppRequest(
        grantedSite({
          method,
          params,
          coordinator: null,
          walletConnected: async () => false
        })
      ),
      error => error instanceof ShieldProviderError && error.code === 4100
    )
  }
})

test('four.meme execution rejects dApp build and review payloads', async () => {
  await assert.rejects(
    handleShieldDAppRequest(
      grantedSite({
        method: 'shield_receive',
        coordinator: null,
        params: {
          layer: 'near-confidential',
          amount: '0.10',
          fourMeme: {
            chain: 56,
            token: {
              chainId: 56,
              assetId: 'eip155:56/erc20:0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
            },
            referenceId: 'order-1'
          },
          requestId: 'shield-1',
          quoteId: 'quote-1',
          build: {},
          review: {}
        }
      })
    ),
    error => error instanceof ShieldProviderError && /receive is invalid/i.test(error.message)
  )
})

test('Shield scope prefers the Storage V2 account over a stale retained pointer', () => {
  assert.deepEqual(
    resolveShieldDappScope({
      network: 'mainnet',
      activeAccount: { walletId: 'wallet:private-key-v2:evm', accountId: 'account:evm' },
      retainedWalletId: 'wallet:mnemonic',
      retainedAccountId: 'account:mnemonic'
    }),
    {
      network: 'mainnet',
      keyDomainId: 'wallet:private-key-v2:evm',
      accountId: 'account:evm'
    }
  )
})
