import assert from 'node:assert/strict'
import { it } from 'node:test'
import { CombinedEvmSwap } from '../../../src/background/swap/combined-evm-swap.ts'
import { KeyringError } from '../../../src/core/keyring/ports/index.ts'
import { EvmTransactionError } from '../../../src/infrastructure/chains/evm/evm-transaction-builder.ts'
import { selectWalletOwnedQuoteAssetExecution } from '../../../src/services/swap/quote-deposit-transfer-client.ts'
import {
  resolveZcashDepositOutcome,
  rheaZcashDeposit
} from '../../../src/services/swap/quote-payment.ts'
import { rankTokenSearchFields } from '../../../src/core/tokens/search.ts'
import {
  assessCombinedSwapFee,
  getCombinedSwapReviewIssue
} from '../../../src/services/swap/rhea/combined-swap-review.ts'
import {
  confidentialDestinationFormToken,
  resolveNativeZecIntentsDestination,
  resolveSwapEntry,
  shieldSwapPreviewTerms
} from '../../../src/services/workflows/shield-swap.ts'
import {
  buildLiveSwapQuoteRequest,
  swapSessionReducer
} from '../../../src/services/swap/swap-page-model.ts'
import { resolveNativeShieldDestination } from '../../../src/services/swap/swap-token-selection.ts'
import {
  shieldTokenPickerAdapter,
  shieldTokenSelectionItem
} from '../../../src/popup/components/tokens/ShieldTokenPicker.tsx'
import {
  assertTransferReviewBinding,
  canReviewQuote,
  compareQuoteTerms,
  isQuoteReviewAccepted,
  lockedQuoteTerms,
  stageQuoteReview
} from '../../../src/services/swap/quote-review.ts'
import {
  canConfirmLockedQuoteReview,
  lockedQuoteAmountInsufficient
} from '../../../src/popup/pages/transactions/locked-page/quote-confirm.ts'
import {
  buildShieldSwapZecSourceOption,
  buildZcashSwapRows,
  selectZcashSwapSource,
  resolveDefaultShieldZecSource
} from '../../../src/services/shield/swap-zec-sources.ts'
import { getFundingSourceOptions } from '../../../src/core/wallet/funding-source.ts'
import { resolveNativeZecSwapQuoteOutput } from '../../../src/services/swap/intents/native-zec-intents-swap-client.ts'
import {
  buildShieldDestinationPickerRows,
  buildShieldSwapPreviewRequest,
  buildShieldSwapRequest,
  matchesShieldSwapReview,
  resolveShieldFormCatalogToken,
  resolveShieldFormDisplayToken,
  shieldFormDisplaySymbol
} from '../../../src/services/shield/swap-form.ts'
import { getTokenIconCandidates } from '../../../src/services/tokens/token-icon-candidates.ts'
import {
  getRheaSwapErrorMessage,
  getRheaSwapQuoteFailure,
  RheaSwapClientError
} from '../../../src/services/swap/rhea/rhea-swap-client.ts'
import { createTranslator } from '../../../src/i18n/translator.ts'
import {
  getSwapQuoteFailureMessage,
  getSwapQuoteNotice,
  isSwapQuotePriceMoved,
  presentNearBalanceShortage,
  readNearBalanceShortage
} from '../../../src/services/swap/swap-quote-error-message.ts'
import {
  getRheaSwapMinimumAmountMessage,
  getSafeRheaSwapRuntimeErrorMessage
} from '../../../src/services/clients/crosschain-dex/error.ts'
import { RheaSwapApi } from '../../../src/services/clients/crosschain-dex/api.ts'
import { FetchError } from '../../../src/lib/fetch/index.ts'
import { classifyError } from '../../../src/lib/errors.ts'
import {
  handoffSwapApprovalWithContinuation,
  reconcileSwapApproval
} from '../../../src/services/swap/swap-approval-continuation-client.ts'
import {
  resolveSwapBalanceDomain,
  swapSearchWithDomain
} from '../../../src/popup/pages/swap/swap-route.ts'
import {
  marginalFeeForTier,
  resolveReviewedPayment,
  selectDepositFee
} from '../../../src/core/zcash/fee-policy.ts'
import {
  buildPublicPrivateSendPreviewRequest,
  createPublicPrivateSendPreviewKey,
  getPublicPrivateSendRouteCost
} from '../../../src/services/workflows/send-privately.ts'

it('clears the saved Swap continuation if the signer does not open', async t => {
  const previousChrome = globalThis.chrome
  const records = new Map()
  globalThis.chrome = {
    runtime: {
      sendMessage: async request => {
        if (request.type === 'SAVE_SWAP_APPROVAL_CONTINUATION') {
          records.set(request.input.transactionId, request.input)
          return { result: request.input }
        }
        if (request.type === 'CLEAR_SWAP_APPROVAL_CONTINUATION') {
          records.delete(request.transactionId)
          return { result: undefined }
        }
        assert.fail(`Unexpected message ${request.type}`)
      }
    }
  }
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  const record = {
    transactionId: 'transaction:evm:approval',
    network: 'mainnet',
    walletId: 'wallet:approval',
    accountId: 'account:approval',
    chainId: 'eip155:1',
    token: `0x${'11'.repeat(20)}`,
    spender: `0x${'22'.repeat(20)}`,
    owner: `0x${'33'.repeat(20)}`,
    amountRaw: '1000',
    sourceAssetId: 'source',
    destinationAssetId: 'destination',
    amountIn: '1',
    recipientAddress: `0x${'44'.repeat(20)}`,
    sourceMode: 'private',
    destinationMode: 'main',
    customRecipient: true,
    quoteHandle: 'rhea-quote:approval',
    quoteRequestKey: 'approval-request'
  }
  const failure = new Error('Signer window unavailable')

  await assert.rejects(
    handoffSwapApprovalWithContinuation({ ...record, family: 'evm' }, async () => {
      assert.deepEqual(records.get(record.transactionId), record)
      throw failure
    }),
    error => error === failure
  )
  assert.equal(records.has(record.transactionId), false)
})

it('preserves a Swap approval that is submitted before cancellation takes effect', async () => {
  for (const status of ['signed', 'broadcast', 'confirming', 'final']) {
    const graph = { root: { status } }
    let persisted = null
    const result = await reconcileSwapApproval({
      signerEnded: () => true,
      signal: new AbortController().signal,
      readGraph: async () => persisted,
      rejectTransfer: async () => {
        persisted = graph
        throw new Error('Pending EVM approval was not found')
      },
      hasUnsignedRequest: async () => assert.fail('The submitted approval is already available')
    })
    assert.deepEqual(result, { kind: 'submitted', graph })
  }
})

it('retries cancellation after a transient failure for an unsigned Swap approval in session', async () => {
  let unsigned = true
  let failNextReject = true
  const reconcile = () =>
    reconcileSwapApproval({
      signerEnded: () => true,
      signal: new AbortController().signal,
      readGraph: async () => null,
      rejectTransfer: async () => {
        if (failNextReject) {
          failNextReject = false
          throw new Error('Background connection interrupted')
        }
        unsigned = false
        return { root: { status: 'failed' } }
      },
      hasUnsignedRequest: async () => unsigned
    })

  assert.deepEqual(await reconcile(), { kind: 'waiting' })
  assert.deepEqual(await reconcile(), { kind: 'failed' })
  assert.equal(unsigned, false)
})

it('does not reject a Swap approval after the initiating Swap stops watching it', async () => {
  const controller = new AbortController()
  await assert.rejects(
    reconcileSwapApproval({
      signerEnded: () => true,
      signal: controller.signal,
      readGraph: async () => {
        controller.abort()
        return null
      },
      rejectTransfer: async () => assert.fail('An aborted observer must leave the review alone'),
      hasUnsignedRequest: async () => true
    }),
    { name: 'AbortError' }
  )
})

it('uses the prepared Zcash input, not the exact-output target, for the reviewed deposit', () => {
  const quote = {
    quoteHandle: 'rhea-quote:prepared',
    amountIn: '200000',
    receivedAt: 1_000,
    expiresAt: 31_000
  }
  const review = {
    ...quote,
    amountIn: '210000',
    estimatedOut: '640000',
    execution: { kind: 'zcash-transfer', target: 'deposit', amountRaw: '210000' }
  }
  const state = { depositAddress: review.execution.target, tokenIn: null, tokenOut: null }
  const payment = rheaZcashDeposit(state, quote, review, 'public-cross-chain-send')
  assert.equal(payment.amount, '0.0021')
  assert.equal(payment.quoteBinding.userAction, 'transfer')
  assert.equal(
    rheaZcashDeposit(state, quote, review, 'wallet-swap').quoteBinding.userAction,
    undefined
  )
  for (const changed of [
    { ...review, quoteHandle: 'rhea-quote:replaced' },
    { ...review, execution: { ...review.execution, target: 'other' } },
    { ...review, execution: { ...review.execution, amountRaw: quote.amountIn } }
  ]) {
    assert.throws(() => rheaZcashDeposit(state, quote, changed, 'public-cross-chain-send'))
  }
})

it('keeps an uncertain Zcash submission scoped to the original transaction instead of retrying it', () => {
  const pending = {
    step: 'pending',
    transactionId: 'pending-deposit',
    accountKey: 'mainnet:wallet:account',
    timestamp: 123,
    error: 'Awaiting confirmation'
  }
  const outcome = resolveZcashDepositOutcome(pending, '0.0021', 'rhea-cross-chain-dex')
  assert.equal(outcome.step, 'result')
  assert.deepEqual(outcome.data, { ...pending, type: 'zcash', amount: '0.0021' })
  assert.equal(resolveZcashDepositOutcome(pending, '0.0021', 'near-intents').step, 'submitted')
  const expired = { step: 'failed', failureCode: 'ZCASH_FEE_QUOTE_EXPIRED' }
  assert.equal(
    resolveZcashDepositOutcome(expired, '0.0021', 'rhea-cross-chain-dex').step,
    'refresh-fee'
  )
})

function combinedSwapFixture(t, executionMode) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 })
  const owner = `0x${'1'.repeat(40)}`
  const target = `0x${'2'.repeat(40)}`
  const token = `0x${'3'.repeat(40)}`
  const scope = { keyDomainId: 'wallet:combined', accountId: 'account:combined' }
  const approvalId = 'tx:evm:combined-approve'
  const approvalFingerprint = 'a'.repeat(64)
  const swapId = 'tx:evm:combined-swap'
  const approvalHash = `0x${'a'.repeat(64)}`
  const swapHash = `0x${'b'.repeat(64)}`
  const approval = {
    transaction: { chainId: 42161, to: token, data: '0xdeadbeef', value: '0' },
    spender: target,
    amountRaw: '1000'
  }
  const transaction = { chainId: 42161, to: target, data: '0x1234', value: '0' }
  const binding = {
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    quoteHandle: 'rhea-quote:combined',
    executionId: 'execution:combined',
    router: 'test-router',
    sourceTarget: target,
    sender: owner,
    originAmountRaw: '1000',
    expiresAt: 100_000,
    isCrossChain: false,
    origin: {
      chainId: 'eip155:42161',
      assetId: `eip155:42161/erc20:${token}`,
      protocolChainId: '42161',
      protocolAssetId: token
    },
    destination: {
      chainId: 'eip155:42161',
      assetId: 'eip155:42161/slip44:60',
      protocolChainId: '42161',
      protocolAssetId: 'native',
      recipient: owner,
      expectedAmountRaw: '900',
      minimumAmountRaw: '850'
    }
  }
  const input = {
    approvalId,
    approvalFingerprint,
    binding,
    ...(executionMode ? { executionMode } : {}),
    feeBudgetWei: '550000',
    feeSelection: 'standard',
    existingTransactionId: 'transaction:evm:gas-station',
    existingSegmentId: 'segment:evm:gas-station'
  }
  const account = {
    network: 'mainnet',
    walletId: scope.keyDomainId,
    accountId: scope.accountId,
    unlockEpoch: 'unlocked'
  }
  const graphs = new Map()
  const placeholders = new Map()
  const storage = {}
  const calls = []
  let allowance = '0'
  let delayedBroadcast = false
  let preparationError
  let approvalSubmission
  let hideApprovalGraph = false
  let hidePendingApprovalGraph = false
  let approvalSigningDeadline = binding.expiresAt
  const setStatus = (id, kind, status, hash) => {
    const graph = {
      root: { id, scope, kind, status },
      segments: [{ role: 'origin', status, evidence: hash ? { transactionHash: hash } : undefined }]
    }
    graphs.set(id, graph)
    return graph
  }
  setStatus(approvalId, 'approve', 'prepared')
  const summary = (call, maximumFeeWei, maxFeePerGasWei = '1') => ({
    schema: 'evm.transaction.v1',
    chainId: 'eip155:42161',
    fields: {
      from: owner,
      to: call.to,
      valueWei: call.value,
      calldata: { encoding: 'hex', value: call.data },
      maximumFeeWei,
      maxFeePerGasWei,
      gasPriceWei: null
    }
  })
  const router = {
    readPendingGraph: async (_scope, id) => {
      if (id === approvalId && hidePendingApprovalGraph) return null
      const graph = graphs.get(id)
      if (graph?.root.status === 'prepared' || graph?.root.status === 'approved') {
        return { graph, expiresAt: id === approvalId ? approvalSigningDeadline : binding.expiresAt }
      }
      return graph?.root.status === 'signed' ? { graph } : null
    },
    getPendingApproval: async id => {
      const graph = graphs.get(id)
      if (graph?.root.status !== 'prepared') return null
      return {
        graph,
        review: {
          payloadFingerprint: {
            digestHex: id === approvalId ? approvalFingerprint : 'b'.repeat(64)
          },
          summary:
            graph.root.kind === 'approve'
              ? summary(approval.transaction, '50000')
              : summary(transaction, '450000')
        }
      }
    },
    approve: async (id, _fingerprint, authorize) => {
      await authorize()
      if (graphs.get(id)?.root.kind === 'approve') {
        assert.ok(
          Object.keys(storage).length,
          'the reviewed intent survives before the approval broadcast'
        )
        calls.push('approve-token')
        if (approvalSubmission) return approvalSubmission()
        return {
          status: 'broadcast',
          graph: setStatus(id, 'approve', 'broadcast', approvalHash)
        }
      }
      calls.push('sign-swap')
      assert.equal(
        id,
        graphs.has('transaction:evm:gas-station') ? 'transaction:evm:gas-station' : swapId
      )
      assert.ok(
        Object.values(storage).some(item => item.swap?.id === id),
        'the same swap ID is reserved before signing'
      )
      return delayedBroadcast
        ? { status: 'signed-pending-broadcast', graph: setStatus(id, 'swap', 'signed', swapHash) }
        : { status: 'broadcast', graph: setStatus(id, 'swap', 'broadcast', swapHash) }
    },
    prepareContractCall: async (
      _intent,
      _fee,
      reviewedBinding,
      mode,
      _debugId,
      reviewedBudget,
      existingTransactionId,
      existingSegmentId
    ) => {
      assert.equal(mode, executionMode ?? 'main')
      assert.equal(reviewedBinding.sender, owner)
      assert.equal(existingTransactionId, 'transaction:evm:gas-station')
      assert.equal(existingSegmentId, 'segment:evm:gas-station')
      calls.push('prepare-swap')
      if (preparationError) throw preparationError
      return {
        graph: setStatus(existingTransactionId ?? swapId, 'swap', 'prepared'),
        review: {
          payloadFingerprint: { digestHex: 'b'.repeat(64) },
          summary: summary(transaction, '450000', reviewedBudget?.maxFeePerGas.toString() ?? '2')
        }
      }
    },
    getTokenAllowance: async (_chain, _token, _spender, allowanceOwner, mode) => {
      assert.equal(mode, executionMode ?? 'main')
      assert.equal(allowanceOwner, owner)
      return allowance
    },
    resumeBroadcast: async id => {
      if (id === approvalId) {
        assert.equal(graphs.get(id)?.root.status, 'signed')
        calls.push('retry-same-signed-approval')
        return { status: 'broadcast', graph: setStatus(id, 'approve', 'broadcast', approvalHash) }
      }
      assert.equal(
        id,
        graphs.has('transaction:evm:gas-station') ? 'transaction:evm:gas-station' : swapId
      )
      calls.push('retry-same-signed-swap')
      return { status: 'broadcast', graph: setStatus(id, 'swap', 'broadcast', swapHash) }
    }
  }
  const previousChrome = globalThis.chrome
  globalThis.chrome = {
    storage: {
      session: {
        get: async key => structuredClone(key === null ? storage : { [key]: storage[key] }),
        set: async records => Object.assign(storage, structuredClone(records)),
        remove: async key => delete storage[key]
      }
    }
  }
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  const options = {
    router: () => router,
    quote: {
      readQuoteView: async () => ({ receivedAt: 10_000, expiresAt: binding.expiresAt }),
      readPreparedBuild: async () => ({
        amountIn: '1000',
        estimatedOut: '900',
        minAmountOut: '850'
      }),
      readEvmTransactionPlan: async () => ({
        executionId: binding.executionId,
        transaction,
        approval,
        walletGasLimit: '500000'
      })
    },
    readAccount: async () => account,
    readGraph: async (_scope, id) => {
      if (id === approvalId && hideApprovalGraph) return null
      const graph = graphs.get(id)
      if (graph && graph.root.status !== 'prepared' && graph.root.status !== 'approved')
        return graph
      return placeholders.get(id) ?? null
    },
    validateQuote: async (_binding, mode) => assert.equal(mode, executionMode ?? 'main'),
    checkApproval: async () => {},
    schedule: async () => {}
  }
  placeholders.set(input.existingTransactionId, {
    root: { id: input.existingTransactionId, scope, kind: 'swap', status: 'created' },
    segments: [
      {
        id: input.existingSegmentId,
        role: 'origin',
        status: 'created',
        evidence: { externalReference: 'gas-station-funding:combined' }
      }
    ]
  })
  return {
    create: () => new CombinedEvmSwap(options),
    input,
    calls,
    prepareAnotherApproval: () => {
      const id = 'tx:evm:another-approve'
      setStatus(id, 'approve', 'prepared')
      return { ...input, approvalId: id, approvalFingerprint: 'b'.repeat(64) }
    },
    clearSession: () => {
      for (const key of Object.keys(storage)) delete storage[key]
    },
    submitApprovalWith: (submit, hideGraph = true) => {
      approvalSubmission = submit
      hideApprovalGraph = hideGraph
    },
    setApprovalStatus: status =>
      setStatus(approvalId, 'approve', status, status === 'approved' ? undefined : approvalHash),
    expireApprovalSigning: () => {
      approvalSigningDeadline = Date.now()
    },
    hidePendingApprovalGraph: () => {
      hidePendingApprovalGraph = true
    },
    setAllowance: () => {
      allowance = '1000'
    },
    delayBroadcast: () => {
      delayedBroadcast = true
    },
    failPreparation: error => {
      preparationError = error
    },
    changeUnlock: () => {
      account.unlockEpoch = 'different'
    },
    switchAccount: () => {
      account.accountId = 'account:other'
    }
  }
}

it('uses the approval submission result when its persisted graph is temporarily missing', async t => {
  const fixture = combinedSwapFixture(t)
  fixture.submitApprovalWith(async () => ({
    status: 'broadcast',
    graph: fixture.setApprovalStatus('broadcast')
  }))
  const result = await fixture.create().start(fixture.input)
  assert.equal(result.status, 'approving')
  assert.equal(result.approvalHash, `0x${'a'.repeat(64)}`)
  const restarted = fixture.create()
  await restarted.poll()
  assert.deepEqual(await restarted.get(fixture.input.approvalId), result)
  assert.deepEqual(fixture.calls, ['approve-token'])
})

it('rebroadcasts only the signed approval from session when the persisted graph is missing', async t => {
  const consoleError = t.mock.method(globalThis.console, 'error', () => {})
  const fixture = combinedSwapFixture(t)
  const original = new Error('transport timed out')
  fixture.submitApprovalWith(async () => ({
    status: 'signed-pending-broadcast',
    graph: fixture.setApprovalStatus('signed'),
    cause: new Error('broadcast was not confirmed', { cause: original })
  }))
  const result = await fixture.create().start(fixture.input)
  assert.equal(result.status, 'approving')
  assert.equal(result.approvalHash, `0x${'a'.repeat(64)}`)
  const restarted = fixture.create()
  await restarted.poll()
  await restarted.poll()
  assert.deepEqual(await restarted.get(fixture.input.approvalId), result)
  assert.deepEqual(fixture.calls, ['approve-token', 'retry-same-signed-approval'])
  assert.deepEqual(
    consoleError.mock.calls.map(call => call.arguments),
    [[original]]
  )
})

it('reconciles an ambiguous approval after restart without signing again', async t => {
  const consoleError = t.mock.method(globalThis.console, 'error', () => {})
  const fixture = combinedSwapFixture(t)
  const transportError = new Error('temporary transport failure')
  fixture.submitApprovalWith(async () => {
    fixture.setApprovalStatus('approved')
    throw transportError
  })
  const result = await fixture.create().start(fixture.input)
  assert.equal(result.status, 'approving')
  fixture.hidePendingApprovalGraph()
  const restarted = fixture.create()
  await restarted.poll()
  assert.deepEqual(fixture.calls, ['approve-token'])
  assert.deepEqual(
    consoleError.mock.calls.map(call => call.arguments),
    [[transportError]]
  )
  assert.equal((await restarted.get(fixture.input.approvalId)).status, 'approving')
  fixture.submitApprovalWith(undefined, false)
  fixture.setApprovalStatus('final')
  fixture.setAllowance()
  await restarted.poll()
  assert.equal((await restarted.get(fixture.input.approvalId)).status, 'broadcast')
  assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap', 'sign-swap'])
})

it('recovers a transient approval error when the session still proves signing did not start', async t => {
  t.mock.method(globalThis.console, 'error', () => {})
  const fixture = combinedSwapFixture(t)
  fixture.submitApprovalWith(async () => {
    throw new Error('temporary nonce lookup failure')
  })
  const result = await fixture.create().start(fixture.input)
  assert.equal(result.status, 'approving')
  fixture.submitApprovalWith(undefined, false)
  const restarted = fixture.create()
  await restarted.poll()
  assert.equal((await restarted.get(fixture.input.approvalId)).approvalHash, `0x${'a'.repeat(64)}`)
  assert.deepEqual(fixture.calls, ['approve-token', 'approve-token'])
})

it('releases a previously attempted approval when the unsigned review expires', async t => {
  t.mock.method(globalThis.console, 'error', () => {})
  const fixture = combinedSwapFixture(t)
  fixture.submitApprovalWith(async () => {
    fixture.setApprovalStatus('approved')
    throw new Error('temporary signer transport failure')
  })
  assert.equal((await fixture.create().start(fixture.input)).status, 'approving')
  fixture.expireApprovalSigning()
  const restarted = fixture.create()
  await restarted.poll()
  const progress = await restarted.get(fixture.input.approvalId)
  assert.equal(progress.status, 'approval-failed')
  assert.match(progress.message, /signing expired/)
  assert.deepEqual(fixture.calls, ['approve-token'])
})

it('returns safe editable approval failures and logs the original terminal error once', async t => {
  const original = new Error('raw upstream error')
  const staleNonce = new EvmTransactionError('stale-nonce', 'internal nonce details')
  Object.defineProperty(staleNonce, 'cause', { value: original })
  const expired = new KeyringError('SIGNING_COMMAND_EXPIRED', 'internal signing details')
  for (const [error, loggedError, expected] of [
    [staleNonce, original, /recent transactions changed/],
    [expired, expired, /signing expired/]
  ]) {
    await t.test(error.code, async subtest => {
      const consoleError = subtest.mock.method(globalThis.console, 'error', () => {})
      const fixture = combinedSwapFixture(subtest)
      fixture.submitApprovalWith(async () => {
        throw error
      })
      const service = fixture.create()
      const progress = await service.start(fixture.input)
      assert.equal(progress.status, 'approval-failed')
      assert.match(progress.message, expected)
      assert.doesNotMatch(progress.message, /internal|upstream/)
      await service.poll()
      assert.deepEqual(fixture.calls, ['approve-token'])
      assert.deepEqual(
        consoleError.mock.calls.map(call => call.arguments),
        [[loggedError]]
      )
    })
  }
})

it('resumes an approved swap from background storage and retries only the same signed transaction', async t => {
  for (const [name, mode] of [
    ['Public', undefined],
    ['Incognito', 'private']
  ]) {
    await t.test(name, async subtest => {
      const fixture = combinedSwapFixture(subtest, mode)
      const original = fixture.create()
      assert.equal((await original.start(fixture.input)).status, 'approving')
      fixture.setApprovalStatus('final')
      fixture.delayBroadcast()
      const resumed = fixture.create()
      await resumed.poll()
      assert.deepEqual(fixture.calls, ['approve-token'])
      fixture.setAllowance()
      await resumed.poll()
      assert.equal((await resumed.get(fixture.input.approvalId)).status, 'submitting')
      const restarted = fixture.create()
      await Promise.all([restarted.poll(), restarted.poll()])
      await restarted.poll()
      assert.equal((await restarted.get(fixture.input.approvalId)).status, 'broadcast')
      assert.deepEqual(fixture.calls, [
        'approve-token',
        'prepare-swap',
        'sign-swap',
        'retry-same-signed-swap'
      ])
    })
  }
})

it('signs the reserved Gas Station swap even when Activity still shows the funding placeholder', async t => {
  for (const [name, mode] of [
    ['Public', undefined],
    ['Incognito', 'private']
  ]) {
    await t.test(name, async subtest => {
      const fixture = combinedSwapFixture(subtest, mode)
      const combined = fixture.create()
      assert.equal((await combined.start(fixture.input)).status, 'approving')
      fixture.setApprovalStatus('final')
      fixture.setAllowance()
      await combined.poll()
      assert.equal((await combined.get(fixture.input.approvalId)).status, 'broadcast')
      assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap', 'sign-swap'])
    })
  }
})

it('refuses another approval for a reserved Gas Station swap across restarts', async t => {
  const fixture = combinedSwapFixture(t)
  const original = fixture.create()
  const progress = await original.start(fixture.input)
  assert.deepEqual(
    await fixture.create().getByReservedTransactionId(fixture.input.existingTransactionId),
    progress
  )
  const retry = fixture.prepareAnotherApproval()
  await assert.rejects(fixture.create().start(retry), /Swap review is unavailable/)
  fixture.setApprovalStatus('final')
  fixture.setAllowance()
  await original.poll()
  fixture.clearSession()
  await assert.rejects(fixture.create().start(retry), /Swap review is unavailable/)
  assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap', 'sign-swap'])
})

it('stops a combined swap from continuing after the active account changes', async t => {
  const fixture = combinedSwapFixture(t)
  const combined = fixture.create()
  await combined.start(fixture.input)
  fixture.setApprovalStatus('final')
  fixture.setAllowance()
  fixture.switchAccount()

  assert.equal(await combined.get(fixture.input.approvalId), null)
  await assert.rejects(combined.start(fixture.input))
  await combined.poll()
  assert.deepEqual(fixture.calls, ['approve-token'])
})

it('stops before signing when authorization, quote or transaction preparation requires another review', async t => {
  for (const scenario of [
    'failed',
    'expired',
    'locked',
    'insufficient-funds',
    'simulation-failed',
    'reviewed-fee-cap-too-low'
  ]) {
    await t.test(scenario, async subtest => {
      const fixture = combinedSwapFixture(subtest)
      await fixture.create().start(fixture.input)
      if (scenario === 'failed') {
        fixture.setApprovalStatus('failed')
      } else {
        fixture.setApprovalStatus('final')
        fixture.setAllowance()
        if (scenario === 'expired') subtest.mock.timers.setTime(fixture.input.binding.expiresAt)
        else if (scenario === 'locked') fixture.changeUnlock()
        else fixture.failPreparation(new EvmTransactionError(scenario, 'Test preparation error'))
      }
      const resumed = fixture.create()
      await resumed.poll()
      if (scenario === 'simulation-failed') {
        assert.equal((await resumed.get(fixture.input.approvalId)).status, 'submitting')
        subtest.mock.timers.setTime(13_000)
        await resumed.poll()
      }
      const result = await resumed.get(fixture.input.approvalId)
      assert.equal(result.status, scenario === 'failed' ? 'approval-failed' : 'review-required')
      if (scenario === 'expired') assert.match(result.message, /quote expired/i)
      if (scenario === 'insufficient-funds') assert.match(result.message, /network fee/i)
      assert.equal(
        result.reason,
        scenario === 'reviewed-fee-cap-too-low'
          ? 'fee-cap-exceeded'
          : scenario === 'expired'
            ? 'quote-expired'
            : undefined
      )
      assert.deepEqual(
        fixture.calls,
        scenario === 'simulation-failed'
          ? ['approve-token', 'prepare-swap', 'prepare-swap']
          : ['insufficient-funds', 'reviewed-fee-cap-too-low'].includes(scenario)
            ? ['approve-token', 'prepare-swap']
            : ['approve-token']
      )
    })
  }
})

it('recovers from a temporary swap simulation failure without repeating token approval', async t => {
  const fixture = combinedSwapFixture(t)
  const swap = fixture.create()
  await swap.start(fixture.input)
  fixture.setApprovalStatus('final')
  fixture.setAllowance()
  fixture.failPreparation(new EvmTransactionError('simulation-failed', 'Test preparation error'))
  await swap.poll()
  await swap.poll()
  assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap'])
  fixture.failPreparation(undefined)
  t.mock.timers.setTime(13_000)
  const resumed = fixture.create()
  await resumed.poll()
  assert.equal((await resumed.get(fixture.input.approvalId)).status, 'broadcast')
  assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap', 'prepare-swap', 'sign-swap'])
})

it('requires a fresh quote immediately when the approved route misses its minimum return', async t => {
  const fixture = combinedSwapFixture(t)
  await fixture.create().start(fixture.input)
  fixture.setApprovalStatus('final')
  fixture.setAllowance()
  const original = { code: 3, message: 'execution reverted: Min return not reached' }
  fixture.failPreparation(
    new EvmTransactionError('minimum-return-not-met', 'RPC revert', undefined, original)
  )
  const errors = t.mock.method(console, 'error', () => {})
  const resumed = fixture.create()
  await resumed.poll()
  const result = await resumed.get(fixture.input.approvalId)
  assert.equal(result.status, 'review-required')
  assert.equal(result.reason, 'minimum-return-not-met')
  assert.match(result.message, /adjust slippage/i)
  assert.equal(result.approvalHash, `0x${'a'.repeat(64)}`)
  t.mock.timers.setTime(13_001)
  await fixture.create().poll()
  assert.deepEqual(fixture.calls, ['approve-token', 'prepare-swap'])
  assert.equal(errors.mock.callCount(), 1)
  assert.equal(errors.mock.calls[0].arguments[0], original)
})

it('continues a combined approval only for the reviewed swap call within its fee ceiling', () => {
  const owner = `0x${'1'.repeat(40)}`
  const call = {
    chainId: 56,
    to: `0x${'2'.repeat(40)}`,
    from: owner,
    data: '0xdeadbeef',
    value: '0'
  }
  const approval = { maximumFeeWei: '50000', maxFeePerGasWei: '1', gasPriceWei: null }
  assert.deepEqual(assessCombinedSwapFee({ transaction: call }, approval, '550000'), {
    kind: 'separate',
    reason: 'swap-gas-unavailable'
  })
  const plan = { transaction: call, walletGasLimit: '500000' }
  const fee = assessCombinedSwapFee(plan, approval, '550000')
  assert.deepEqual(assessCombinedSwapFee(plan, approval, '549999'), {
    kind: 'blocked',
    reason: 'insufficient-funds'
  })
  assert.deepEqual(assessCombinedSwapFee({ transaction: call }, approval, '49999'), {
    kind: 'blocked',
    reason: 'insufficient-funds'
  })
  assert.equal(fee.kind, 'combined')
  const { limit } = fee
  const fields = {
    from: owner,
    to: call.to,
    calldata: { encoding: 'hex', value: call.data },
    valueWei: '0',
    maximumFeeWei: '500000',
    maxFeePerGasWei: '1',
    gasPriceWei: null
  }
  const summary = { chainId: 'eip155:56', fields }
  assert.equal(getCombinedSwapReviewIssue(summary, limit, call, owner), null)
  for (const [changed, reason] of [
    [{ maximumFeeWei: '500001' }, 'fee-cap-exceeded'],
    [{ maxFeePerGasWei: '2' }, 'fee-cap-exceeded'],
    [{ valueWei: '1' }, 'transaction-changed'],
    [{ calldata: { encoding: 'hex', value: '0xbeefdead' } }, 'transaction-changed']
  ]) {
    assert.equal(
      getCombinedSwapReviewIssue(
        { ...summary, fields: { ...fields, ...changed } },
        limit,
        call,
        owner
      ),
      reason
    )
  }
})

it('requires a live Zcash fee quote or a reviewed NU8 deposit before swap confirmation', () => {
  const feeQuote = { id: 'quote-1', standardMarginalFeeZats: 5000, expiresAt: 2000 }
  const estimate = { feeZats: 15000, feeQuote: null, loading: false, error: false }
  assert.equal(selectDepositFee(estimate, 'standard').ready, false)
  assert.equal(selectDepositFee({ ...estimate, feeQuote }, 'standard', 1000).ready, true)
  assert.equal(selectDepositFee({ ...estimate, feeQuote }, 'standard', 2000).ready, false)
  const nu8 = {
    intent: 'payment',
    sourceAddress: 'receiver-2',
    quoteId: 'a'.repeat(64),
    feeZats: '15000',
    max: false
  }
  const selected = selectDepositFee({ ...estimate, nu8 }, 'standard')
  assert.equal(selected.ready, true)
  assert.deepEqual(selected.payment, { nu8 })
  assert.equal(selectDepositFee({ ...estimate, nu8, loading: true }, 'standard').ready, false)
  const refreshed = { feeZats: '15000', nu8: { ...nu8, quoteId: 'b'.repeat(64) } }
  assert.equal(resolveReviewedPayment(selected, selected, refreshed), null)
  const native = selectDepositFee({ ...estimate, nu8, feeQuote }, 'standard', 1000)
  assert.deepEqual(native.payment, {
    nu8,
    feeQuoteId: feeQuote.id,
    feeTier: 'standard',
    marginalFeeZats: marginalFeeForTier('standard', feeQuote.standardMarginalFeeZats)
  })
  const checked = {
    ...refreshed,
    feeQuote,
    marginalFeeZats: String(native.payment.marginalFeeZats)
  }
  assert.equal(resolveReviewedPayment(native, native, checked, 1000).feeQuoteId, feeQuote.id)
  assert.equal(resolveReviewedPayment(native, native, checked, 2000), null)
  const renewed = { ...checked, feeQuote: { ...feeQuote, id: 'quote-2', expiresAt: 3000 } }
  assert.deepEqual(resolveReviewedPayment(native, native, renewed, 2000), {
    ...native.payment,
    feeQuoteId: 'quote-2',
    nu8: refreshed.nu8
  })
  for (const change of [
    { feeZats: '20000' },
    { marginalFeeZats: String(native.payment.marginalFeeZats + 1) },
    { nu8: { ...nu8, sourceAddress: 'other' } }
  ]) {
    assert.equal(resolveReviewedPayment(native, native, { ...renewed, ...change }, 2000), null)
  }
})

it('restores the native Shield destination once and quotes the subsequent picker choice', () => {
  const destinations = [
    ['eip155:1', 'eth', 'ETH', '60', 'nep141:eth.omft.near', 18],
    ['near:mainnet', 'near', 'NEAR', '397', 'nep141:wrap.near', 24]
  ].map(([chainId, blockchain, symbol, reference, protocolAssetId, decimals]) => {
    const assetId = `${chainId}/slip44:${reference}`
    return {
      asset: {
        asset: { id: assetId, kind: 'native', reference },
        metadata: { symbol, decimals }
      },
      chain: { chain: { family: blockchain === 'eth' ? 'evm' : 'near' } },
      managed: { assetId, chainId, protocolAssetId },
      token: { assetId: protocolAssetId, blockchain, decimals }
    }
  })
  const tokens = destinations.map(asset => confidentialDestinationFormToken(asset, asset.token))
  const [eth, near] = tokens
  const initial = {
    tokens,
    currentAssetId: eth.assetId,
    requestedAssetId: null,
    savedAssetId: near.assetId,
    restoring: true,
    catalogSettled: false,
    portfolioSettled: true,
    restrictedDestinations: true
  }
  assert.equal(resolveNativeShieldDestination({ ...initial, tokens: [eth] }), undefined)
  assert.equal(resolveNativeShieldDestination(initial), near)
  const routed = { ...initial, requestedAssetId: eth.assetId, catalogSettled: true }
  const saved = { ...initial, savedAssetId: eth.assetId, catalogSettled: true }
  const zec = { assetId: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133', blockchain: 'zec' }
  for (const preference of [routed, saved]) {
    const pending = {
      ...preference,
      tokens: [zec, near],
      currentAssetId: zec.assetId,
      portfolioSettled: false
    }
    assert.equal(resolveNativeShieldDestination(pending), undefined)
    const settled = { ...pending, portfolioSettled: true }
    assert.equal(resolveNativeShieldDestination({ ...settled, tokens: [zec, near, eth] }), eth)
    assert.equal(resolveNativeShieldDestination(settled), zec)
  }
  for (const restrictedDestinations of [true, false]) {
    const selected = resolveNativeShieldDestination({
      ...routed,
      restrictedDestinations,
      restoring: false,
      currentAssetId: near.assetId
    })
    assert.equal(selected, near)
    assert.deepEqual(
      resolveNativeZecIntentsDestination(selected, null, 'mainnet', [], [], destinations),
      destinations[1].managed
    )
  }
})

it('uses the Intents protocol ID when quoting native Shield ZEC to Base USDC', () => {
  const assetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  const protocolAssetId = 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near'
  const token = {
    assetId: 'nep141:older-base-usdc.omft.near',
    rheaChainId: '8453',
    blockchain: 'base',
    contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    decimals: 6,
    isNative: false
  }
  const managed = [
    {
      assetId,
      protocolAssetId,
      chainId: 'eip155:8453',
      namespace: 'erc20',
      reference: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      decimals: 6
    }
  ]
  const protocolTokens = [{ assetId: protocolAssetId, blockchain: 'base', decimals: 6 }]
  assert.deepEqual(
    resolveNativeZecIntentsDestination(token, null, 'mainnet', managed, protocolTokens),
    { chainId: 'eip155:8453', assetId, protocolAssetId }
  )
  assert.equal(resolveNativeZecIntentsDestination(token, null, 'mainnet', [], protocolTokens), null)
})

function source(balance = '1000000') {
  return {
    family: 'evm',
    refundAddress: `0x${'1'.repeat(40)}`,
    chain: { chain: { id: 'eip155:56' } },
    asset: {
      asset: { kind: 'native' },
      metadata: { decimals: 6 },
      balance: { availableRaw: balance }
    },
    networkFeeAsset: {
      metadata: { decimals: 6, symbol: 'BNB' },
      balance: { availableRaw: balance }
    }
  }
}

it('uses Public-only balances without admitting an unpartitioned dual-source balance', () => {
  const publicSource = source()
  assert.equal(selectWalletOwnedQuoteAssetExecution(publicSource, 'main'), null)
  assert.equal(
    selectWalletOwnedQuoteAssetExecution(publicSource, 'main', undefined, true).asset.balance
      .availableRaw,
    '1000000'
  )
  assert.equal(
    selectWalletOwnedQuoteAssetExecution(source('0'), 'main', undefined, true).refundAddress,
    publicSource.refundAddress
  )
  assert.equal(selectWalletOwnedQuoteAssetExecution(publicSource, 'private', undefined, true), null)
  const split = source()
  split.asset.balance.mainRaw = '200000'
  split.networkFeeAsset.balance.mainRaw = '300000'
  const selected = selectWalletOwnedQuoteAssetExecution(split, 'main')
  assert.equal(selected.asset.balance.availableRaw, '200000')
  assert.equal(selected.networkFeeAsset.balance.availableRaw, '300000')
})

it('retains the reviewed sender, recipient, amount and privacy mode when a quote is refreshed', () => {
  const token = {
    assetId: 'bnb',
    rheaChainId: '56',
    rheaAddress: 'native',
    symbol: 'BNB',
    decimals: 6,
    isNative: true
  }
  const input = {
    tokenIn: token,
    tokenOut: { ...token, assetId: 'usdc', rheaAddress: 'usdc', symbol: 'USDC', isNative: false },
    amountIn: '0.5',
    slippage: 1,
    refundAddress: 'sender',
    recipientAddress: `0x${'2'.repeat(40)}`,
    confidentiality: 'basic',
    blocked: false
  }
  const quote = buildLiveSwapQuoteRequest(input)
  assert.equal(quote.request.amountIn, '500000')
  assert.equal(quote.request.sender, 'sender')
  assert.equal(quote.request.recipient, input.recipientAddress)
  const changedRecipient = buildLiveSwapQuoteRequest({
    ...input,
    recipientAddress: `0x${'6'.repeat(40)}`
  })
  assert.equal(changedRecipient.request.recipient, `0x${'6'.repeat(40)}`)
  assert.notEqual(changedRecipient.key, quote.key)
  assert.notEqual(changedRecipient.scopeKey, quote.scopeKey)
  assert.equal(
    buildLiveSwapQuoteRequest({ ...input, privateRecipientAddress: 'different-private-address' }),
    null
  )
  assert.equal(quote.request.confidentiality, 'basic')
  assert.equal(quote.request.slippageBps, 100)
  const fastQuote = buildLiveSwapQuoteRequest({ ...input, quoteMode: 'fast' })
  assert.equal(fastQuote.request.quoteMode, 'fast')
  assert.notEqual(fastQuote.key, quote.key)
  assert.notEqual(fastQuote.scopeKey, quote.scopeKey)
  const changedToken = buildLiveSwapQuoteRequest({
    ...input,
    tokenOut: { ...input.tokenOut, rheaAddress: 'different-usdc', decimals: 5 }
  })
  assert.notEqual(changedToken.key, quote.key)
  assert.notEqual(changedToken.scopeKey, quote.scopeKey)
  const zcashSource = {
    ...input,
    tokenIn: {
      ...token,
      assetId: 'zec',
      rheaChainId: 'zcash',
      rheaAddress: 'nep141:zec.omft.near',
      symbol: 'ZEC',
      decimals: 8
    },
    refundAddress: 't1source',
    zcashFundingSource: 'transparent'
  }
  const transparentZec = buildLiveSwapQuoteRequest(zcashSource)
  const shieldedZec = buildLiveSwapQuoteRequest({
    ...zcashSource,
    zcashFundingSource: 'shielded'
  })
  assert.notEqual(shieldedZec.key, transparentZec.key)
  assert.notEqual(shieldedZec.scopeKey, transparentZec.scopeKey)
  assert.deepEqual(shieldedZec.request, transparentZec.request)
  assert.equal(buildLiveSwapQuoteRequest({ ...zcashSource, refundAddress: '' }), null)
  assert.equal(buildLiveSwapQuoteRequest({ ...zcashSource, recipientAddress: '' }), null)
  assert.equal(buildLiveSwapQuoteRequest({ ...input, amountIn: '0.0000001' }), null)
  assert.equal(buildLiveSwapQuoteRequest({ ...input, amountIn: '0.5000001' }), null)
  assert.equal(buildLiveSwapQuoteRequest({ ...input, amountIn: '0.000001' }).request.amountIn, '1')
})

it('refuses locked-quote confirmation unless the reviewed quote still matches and is accepted', () => {
  const accepted = {
    viewStep: 'review',
    preparing: false,
    sending: false,
    quoteHandle: 'quote-a',
    reviewQuoteHandle: 'quote-a',
    quoteKey: 'request-a',
    requestKey: 'request-a',
    quoteFresh: true,
    quoteAccepted: true
  }
  assert.equal(canConfirmLockedQuoteReview(accepted), true)
  assert.equal(canConfirmLockedQuoteReview({ ...accepted, quoteAccepted: false }), false)
  assert.equal(canConfirmLockedQuoteReview({ ...accepted, quoteFresh: false }), false)
  assert.equal(canConfirmLockedQuoteReview({ ...accepted, reviewQuoteHandle: 'quote-b' }), false)
  assert.equal(canConfirmLockedQuoteReview({ ...accepted, quoteKey: 'request-b' }), false)
  assert.equal(canConfirmLockedQuoteReview({ ...accepted, viewStep: 'input' }), false)
})

it('rejects a prepared transfer that differs from its reviewed execution or destination', () => {
  const review = {
    quoteHandle: 'quote-a',
    executionId: 'execution-a',
    amountIn: '4404099793',
    estimatedOut: '4403987654',
    minAmountOut: '4400000000',
    recipient: 'recipient',
    execution: { target: 'contract' }
  }
  const destination = {
    recipient: review.recipient,
    expectedAmountRaw: review.estimatedOut,
    minimumAmountRaw: review.minAmountOut
  }
  const binding = {
    quoteHandle: review.quoteHandle,
    executionId: review.executionId,
    originAmountRaw: review.amountIn,
    destination
  }
  assertTransferReviewBinding(binding, review)
  for (const change of [
    { quoteHandle: 'quote-b' },
    { executionId: 'execution-b' },
    { originAmountRaw: '1' },
    { destination: { ...destination, expectedAmountRaw: '1' } },
    { destination: { ...destination, minimumAmountRaw: '1' } },
    { destination: { ...destination, recipient: review.execution.target } },
    { destination: { ...destination, recipient: '' } }
  ]) {
    assert.throws(
      () => assertTransferReviewBinding({ ...binding, ...change }, review),
      /does not match/
    )
  }
})

it('judges exact-output insufficiency from the quoted debit rather than the receive amount', () => {
  assert.equal(
    lockedQuoteAmountInsufficient({
      swapType: 'EXACT_OUTPUT',
      amountIn: '10',
      spendable: '5',
      quoteReady: false
    }),
    false
  )
  assert.equal(
    lockedQuoteAmountInsufficient({
      swapType: 'EXACT_OUTPUT',
      amountIn: '4',
      spendable: '5',
      quoteReady: true,
      quoteAmountInRaw: '5100000',
      availableRaw: '5000000'
    }),
    true
  )
  assert.equal(
    lockedQuoteAmountInsufficient({
      swapType: 'EXACT_INPUT',
      amountIn: '6',
      spendable: '5',
      quoteReady: true
    }),
    true
  )
})

it('reuses accepted terms on refresh but binds confirmation to the latest execution and scope', () => {
  const terms = { expected: '100', minimum: '90', route: 'intents' }
  const candidate = { id: 'execution-a', terms, expiresAt: 20_000 }
  const preview = { scope: 'intent-a', baseline: terms, candidate: null }
  const initial = stageQuoteReview(preview, 'intent-a', candidate)
  assert.equal(isQuoteReviewAccepted(initial, 'intent-a', candidate.id, 10_000), true)

  const replacement = { ...candidate, id: 'execution-b' }
  const refreshed = stageQuoteReview(initial, 'intent-a', replacement)
  assert.equal(isQuoteReviewAccepted(refreshed, 'intent-a', replacement.id, 10_000), true)
  assert.equal(canReviewQuote(refreshed, 'intent-a', candidate.id, 10_000), false)
  assert.equal(canReviewQuote(refreshed, 'intent-b', replacement.id, 10_000), false)
  assert.equal(canReviewQuote(refreshed, 'intent-a', replacement.id, 20_000), false)
  assert.equal(stageQuoteReview(refreshed, 'intent-b', replacement), null)
})

it('establishes the first executable price only when building the same indicative quote', () => {
  const baseline = { expected: '3129340784451821', minimum: '3098047376607302', route: 'intents' }
  const preview = { scope: 'intent', baseline, indicativeQuoteHandle: 'quote-a', candidate: null }
  const candidate = {
    id: 'execution-a',
    quoteHandle: 'quote-a',
    terms: { ...baseline, expected: '3128852208142304', minimum: '3097563686060888' },
    expiresAt: 20_000
  }
  const initial = stageQuoteReview(preview, preview.scope, candidate)
  assert.equal(isQuoteReviewAccepted(initial, preview.scope, candidate.id, 10_000), true)

  const replacement = {
    ...candidate,
    id: 'execution-b',
    quoteHandle: 'quote-b',
    terms: { ...candidate.terms, minimum: '3097563686060887' }
  }
  const refreshed = stageQuoteReview(initial, preview.scope, replacement)
  assert.equal(isQuoteReviewAccepted(refreshed, preview.scope, replacement.id, 10_000), false)
  assert.deepEqual(compareQuoteTerms(refreshed.baseline, refreshed.candidate.terms), [
    { field: 'minimum', previous: '3097563686060888', current: '3097563686060887' }
  ])
  const replacedBeforeReview = stageQuoteReview(preview, preview.scope, replacement)
  assert.equal(
    isQuoteReviewAccepted(replacedBeforeReview, preview.scope, replacement.id, 10_000),
    false
  )

  const changedRoute = { ...candidate, terms: { ...candidate.terms, route: 'other' } }
  const differentRoute = stageQuoteReview(preview, preview.scope, changedRoute)
  assert.equal(isQuoteReviewAccepted(differentRoute, preview.scope, changedRoute.id, 10_000), false)

  for (const appFeeBps of [undefined, 25]) {
    const quote = { amountIn: '100', appFeeBps }
    const changedFee = { ...candidate, terms: lockedQuoteTerms({ ...quote, appFeeBps: 30 }, '100') }
    const session = stageQuoteReview(
      { ...preview, baseline: lockedQuoteTerms(quote, '100') },
      preview.scope,
      changedFee
    )
    assert.equal(isQuoteReviewAccepted(session, preview.scope, changedFee.id, 10_000), false)
  }
})

it('keeps an explicit preview baseline across replacement quotes with a lower minimum', () => {
  const baseline = { expected: '100', minimum: '90', route: 'intents' }
  const preview = { scope: 'intent', baseline, candidate: null }
  const candidate = { id: 'execution-a', terms: { ...baseline, minimum: '89' }, expiresAt: 20_000 }
  const first = stageQuoteReview(preview, 'intent', candidate)
  const refreshed = stageQuoteReview(first, 'intent', { ...candidate, id: 'execution-b' })
  assert.equal(isQuoteReviewAccepted(refreshed, 'intent', 'execution-b', 10_000), false)
  assert.deepEqual(compareQuoteTerms(refreshed.baseline, refreshed.candidate.terms), [
    { field: 'minimum', previous: '90', current: '89' }
  ])
  assert.deepEqual(compareQuoteTerms(baseline, { ...baseline, withdrawFee: '1' }), [])
})

it('uses the first firm Shield Swap price and still requires consent for later price changes', () => {
  const preview = {
    amountOutRaw: '3098100',
    minimumOutputRaw: '3067100',
    appFeeBps: 20,
    expiresAt: 15_000
  }
  const session = {
    scope: 'shield-swap',
    baseline: shieldSwapPreviewTerms(preview, 'swap'),
    candidate: null
  }
  const firmQuote = {
    id: 'firm-quote',
    terms: { expected: '3098300', minimum: '3067317', appFeeBps: 20 },
    expiresAt: 20_000
  }
  const initial = stageQuoteReview(session, session.scope, firmQuote)
  assert.equal(isQuoteReviewAccepted(initial, session.scope, firmQuote.id, 10_000), true)

  const refreshedQuote = {
    ...firmQuote,
    id: 'refreshed-quote',
    terms: { ...firmQuote.terms, minimum: '3067000' }
  }
  const refreshed = stageQuoteReview(initial, session.scope, refreshedQuote)
  assert.equal(isQuoteReviewAccepted(refreshed, session.scope, refreshedQuote.id, 10_000), false)
  assert.deepEqual(compareQuoteTerms(refreshed.baseline, refreshedQuote.terms), [
    { field: 'minimum', previous: '3067317', current: '3067000' }
  ])

  const changedFee = { ...firmQuote, terms: { ...firmQuote.terms, appFeeBps: 30 } }
  const initialWithChangedFee = stageQuoteReview(session, session.scope, changedFee)
  assert.equal(
    isQuoteReviewAccepted(initialWithChangedFee, session.scope, firmQuote.id, 10_000),
    false
  )

  const withdrawSession = { ...session, baseline: shieldSwapPreviewTerms(preview, 'withdraw') }
  const changedWithdraw = stageQuoteReview(withdrawSession, session.scope, firmQuote)
  assert.equal(isQuoteReviewAccepted(changedWithdraw, session.scope, firmQuote.id, 10_000), false)
})

it('binds the Public to Private preview to its account, quote inputs and fee context', () => {
  const token = {
    assetId: 'eip155:56/native',
    rheaChainId: '56',
    rheaAddress: 'native',
    blockchain: 'bsc',
    symbol: 'BNB',
    decimals: 6,
    isNative: true,
    sources: ['nearIntents']
  }
  const input = {
    network: 'mainnet',
    walletId: 'wallet-a',
    accountId: 'account-a',
    endpointKey: 'rpc-a',
    portfolioWalletId: 'wallet-a',
    portfolioAccountId: 'account-a',
    assetId: token.assetId,
    assetReference: 'native',
    assetDecimals: 6,
    chainId: 'eip155:56',
    sender: `0x${'1'.repeat(40)}`,
    recipient: `0x${'2'.repeat(40)}`,
    amount: '0.5',
    amountRaw: '500000',
    slippage: 1,
    quoteMode: 'fast',
    feeSelectionKey: 'standard',
    sourceToken: token,
    destinationToken: token
  }
  const preview = buildPublicPrivateSendPreviewRequest(input)
  assert.equal(preview.key, createPublicPrivateSendPreviewKey(input))
  assert.equal(preview.request.confidentiality, 'basic')
  assert.equal(preview.request.amountIn, '500000')
  assert.equal(preview.request.quoteMode, 'fast')
  for (const changed of [
    { walletId: 'wallet-b' },
    { accountId: 'account-b' },
    { portfolioWalletId: 'wallet-b' },
    { endpointKey: 'rpc-b' },
    { assetReference: 'another-asset' },
    { assetDecimals: 18 },
    { chainId: 'eip155:1' },
    { recipient: `0x${'3'.repeat(40)}` },
    { amount: '0.6', amountRaw: '600000' },
    { slippage: 2 },
    { quoteMode: 'best-price' },
    { feeSelectionKey: 'fast' }
  ]) {
    assert.notEqual(createPublicPrivateSendPreviewKey({ ...input, ...changed }), preview.key)
  }
  assert.equal(buildPublicPrivateSendPreviewRequest({ ...input, network: 'testnet' }), null)
  assert.equal(
    buildPublicPrivateSendPreviewRequest({
      ...input,
      destinationToken: { ...token, decimals: 18 }
    }),
    null
  )
  assert.equal(
    getPublicPrivateSendRouteCost({
      amountInRaw: '500000',
      estimatedOutRaw: '490000',
      decimals: 6
    }),
    '0.01'
  )
  assert.equal(
    getPublicPrivateSendRouteCost({
      amountInRaw: '500000',
      estimatedOutRaw: '510000',
      decimals: 6
    }),
    null
  )
})

it('keeps actionable quote errors and omits nested provider metadata', () => {
  const error = new RheaSwapClientError(
    'No confidential route available: quote failed (400): {"message":"Temporary swap limits: minimum swap amount is $1,000","correlationId":"test-correlation","timestamp":"2026-01-01","path":"/v0/quote"}'
  )
  assert.equal(getRheaSwapErrorMessage(error), 'Minimum swap amount is $1,000.')
  assert.equal(
    getSwapQuoteFailureMessage(new Error('Shield balance is insufficient')),
    'Insufficient balance for this transaction.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(
      new Error(
        'No confidential route available: quote failed (400): {"msg":"transport timeout","reason":"quote_timeout"}'
      )
    ),
    'Request timed out.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(new Error('Temporary swap limits: minimum swap amount is $1,000')),
    'Minimum swap amount is $1,000.'
  )
  assert.equal(
    getRheaSwapErrorMessage(new RheaSwapClientError('Unsupported destination token')),
    'This destination is unavailable for this swap. Choose another asset.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(new Error('Confidential quote has expired')),
    'Quote expired.'
  )
  const pairUnavailable = 'Quoting for this pair is not available'
  for (const [message, retryable] of [
    [pairUnavailable, false],
    ['HTTP 400: ' + JSON.stringify({ message: pairUnavailable, path: '/v0/quote' }), false],
    ['confidential_route_unavailable', false],
    ['Quote response does not contain a valid best route', false],
    [
      'No confidential route available: quote failed (400): {"msg":"No route found","timeout":6000}',
      false
    ],
    [
      'No confidential route available: quote failed (400): {"msg":"No route found","error":{"reason":"quote_timeout"}}',
      true
    ],
    ['{invalid response', true],
    ['unknown upstream error: requestId=abc', true],
    ['fetch failed', true],
    ['gRPC transport error: UNAVAILABLE', true]
  ]) {
    const expected = !retryable
      ? 'No route found. Try a different amount or token.'
      : message.includes('quote_timeout')
        ? 'Request timed out.'
        : 'Quote unavailable'
    assert.deepEqual(getRheaSwapQuoteFailure(new RheaSwapClientError(message)), {
      reason: !retryable
        ? 'no-route'
        : message.includes('quote_timeout')
          ? 'timeout'
          : 'unavailable',
      message: expected,
      retryable
    })
  }
})

const buildContext = {
  stage: 'rhea-prepare',
  ordinarySwap: true,
  quote: null,
  quoteKey: null,
  requestKey: 'current'
}

it('requests a new quote when the swap session is missing', () => {
  const error = new RheaSwapClientError('RHEA Swap quote session was not found')
  assert.notEqual(
    getSwapQuoteFailureMessage(error),
    'No route found. Try a different amount or token.'
  )
  assert.deepEqual(getRheaSwapQuoteFailure(error, buildContext), {
    reason: 'expired',
    message: 'Quote expired.',
    retryable: true,
    requote: true
  })
})

it('keeps a NEAR balance shortage instead of a missing route', () => {
  const message = 'Not enough NEAR. Available 0.559454 NEAR. Required 0.705163 NEAR.'
  const grouped = 'Not enough NEAR. Available 1,129.707 NEAR. Required 1,200.5 NEAR.'
  assert.equal(getSwapQuoteFailureMessage(new Error(message), { source: 'NEAR' }), message)
  assert.deepEqual(getRheaSwapQuoteFailure(new RheaSwapClientError(message)), {
    reason: 'near-shortage',
    message,
    retryable: false
  })
  assert.equal(
    getSwapQuoteFailureMessage(
      new Error('The derived NEAR access key is not registered on the sender account')
    ),
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(new Error('The active Account has no usable full-access NEAR key')),
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(new Error('NEAR token transfers require a full-access key')),
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(
    getSwapQuoteFailureMessage(new Error('NEAR fungible deposits require a full-access key')),
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(
    getSwapQuoteNotice('Add a full-access key on this device before sending from this account.'),
    null
  )
  const classified = classifyError(new Error(message))
  assert.equal(classified.userMessage, message)
  assert.equal(classified.retryable, false)
  assert.equal(classified.balanceAsset, 'source')
  assert.deepEqual(readNearBalanceShortage(grouped), {
    available: '1,129.707',
    required: '1,200.5'
  })
  assert.equal(classifyError(new Error(grouped)).userMessage, grouped)
  assert.equal(presentNearBalanceShortage(message, createTranslator('en')), message)
  assert.equal(
    presentNearBalanceShortage(message, createTranslator('ko')),
    'NEAR가 부족합니다. 사용 가능 0.559454 NEAR. 필요 0.705163 NEAR.'
  )
  assert.equal(
    presentNearBalanceShortage(message, createTranslator('zh-TW')),
    'NEAR 不足。可用 0.559454 NEAR，需要 0.705163 NEAR。'
  )
  assert.equal(
    presentNearBalanceShortage(
      'No route found. Try a different amount or token.',
      createTranslator('en')
    ),
    'No route found. Try a different amount or token.'
  )
})

it('keeps a quote timeout retryable when a successful HTTP response also mentions an unsupported route', async () => {
  const api = new RheaSwapApi({
    baseUrl: 'https://api.rhea.finance',
    retry: { maxRetries: 0 },
    fetch: async () =>
      new Response(
        JSON.stringify({
          code: -1,
          errorCode: 'QUOTE_TIMEOUT',
          reason: 'quote_timeout',
          msg: 'Cross-chain quote failed: nearintents: quote transport timeout after 6s; preswap: pre-swap route does not yet support fromChain=zcash',
          retryAfterMs: 6500
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
  })
  await assert.rejects(api.quote({}), error => {
    assert.equal(error.code, 'REQUEST_TIMEOUT')
    const runtimeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
    assert.equal(runtimeMessage, 'quote_timeout')
    const popupError = new RheaSwapClientError(runtimeMessage)
    assert.deepEqual(getRheaSwapQuoteFailure(popupError), {
      reason: 'timeout',
      message: 'Request timed out.',
      retryable: true
    })
    return true
  })
})

it('distinguishes an exhausted route from retryable aggregate quote failures', async () => {
  const noRoute = [
    'lifi: LI.FI unsupported destination chain',
    'rango: route does not support this chain pair'
  ]
  for (const [errors, expected] of [
    [
      noRoute,
      {
        reason: 'no-route',
        message: 'No route found. Try a different amount or token.',
        retryable: false
      }
    ],
    [
      [...noRoute, 'nearintents quote timeout after 2s'],
      { reason: 'timeout', message: 'Request timed out.', retryable: true }
    ],
    [
      [...noRoute, 'contract: all Rhea bridge quotes failed'],
      { reason: 'unavailable', message: 'Quote unavailable', retryable: true }
    ]
  ]) {
    const api = new RheaSwapApi({
      baseUrl: 'https://quote.invalid',
      retry: { maxRetries: 0 },
      fetch: async () =>
        Response.json({ code: 400, data: { errors }, errorCode: '' }, { status: 400 })
    })
    await assert.rejects(api.quote({}), error => {
      const runtimeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
      assert.deepEqual(getRheaSwapQuoteFailure(new RheaSwapClientError(runtimeMessage)), expected)
      return true
    })
  }
})

it('preserves the price-moved reason from a RHEA HTTP 400 build for re-quoting', async () => {
  const priceMoved = 'Price moved too much, please re-quote'
  for (const [payload, status, expectedMessage] of [
    [{ msg: priceMoved }, 400, priceMoved],
    [{ message: `${priceMoved}.` }, 400, priceMoved],
    [{ msg: `${priceMoved}: provider details` }, 400, 'RHEA Swap HTTP 400'],
    [{ msg: priceMoved }, 403, 'RHEA Swap authorization failed']
  ]) {
    const api = new RheaSwapApi({
      baseUrl: 'https://quote.invalid',
      fetch: async () =>
        Response.json(
          { code: status, ...payload, data: { requestId: 'provider-reference' } },
          { status }
        )
    })

    await assert.rejects(api.build({}), error => {
      const runtimeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
      assert.equal(runtimeMessage, expectedMessage)
      assert.deepEqual(error.cause, {
        code: status,
        ...payload,
        data: { requestId: 'provider-reference' }
      })
      const popupError = new RheaSwapClientError(runtimeMessage)
      assert.equal(isSwapQuotePriceMoved(popupError), expectedMessage === priceMoved)
      if (expectedMessage === priceMoved) {
        assert.equal(error.code, 'PRICE_MOVED')
        assert.equal(error.retryable, false)
        const failure = getRheaSwapQuoteFailure(popupError, buildContext)
        assert.equal(failure.message, 'The price changed. Get a new quote.')
        assert.equal(failure.requote, true)
      }
      return true
    })
  }
})

it('does not retry a private transport failure and distinguishes uncertain submissions', async () => {
  const calls = []
  let tunnelError = FetchError.transport('unsent')
  const api = new RheaSwapApi({
    baseUrl: 'https://api.rhea.finance/',
    retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: false },
    fetch: async url => {
      calls.push(new URL(url).pathname)
      throw tunnelError
    }
  })

  await assert.rejects(api.quote({}), error => {
    const runtimeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
    assert.equal(
      getRheaSwapQuoteFailure(new RheaSwapClientError(runtimeMessage)).message,
      'Could not complete the request over the private network.'
    )
    return true
  })
  assert.deepEqual(calls, ['/crosschain/swap/quote'])

  // An order that was sent and went unanswered may have arrived: no advice to send it again.
  tunnelError = FetchError.transport('unknown', { submission: true })
  await assert.rejects(api.submitOrder({}), {
    message: 'Submission not confirmed. Check Activity before trying again.'
  })
  assert.deepEqual(calls, ['/crosschain/swap/quote', '/api/swap/order-submit'])
})

it('uses public catalogs and retries authenticated RHEA quotes without replaying writes', async () => {
  const requests = []
  let quoteCalls = 0
  const quoteData = {
    bestQuote: { router: 'sushi', amountOut: '1000', minAmountOut: '990' },
    quoteProviderWarnings: [{ errorCode: 'QUOTE_TIMEOUT' }]
  }
  const buildData = { router: 'sushi', executionType: 'transaction' }
  const api = new RheaSwapApi({
    baseUrl: 'https://api.rhea.finance/',
    apiKey: 'test-key',
    retry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0, jitter: false },
    fetch: async (url, init) => {
      requests.push({
        url: new URL(url),
        method: init.method,
        auth: new Headers(init.headers).get('Authorization'),
        credentials: init.credentials,
        body: init.body && JSON.parse(init.body)
      })
      const path = new URL(url).pathname
      if (path === '/crosschain/swap/quote') {
        if (++quoteCalls === 1) {
          return new Response(
            JSON.stringify({ code: -1, msg: 'provider details', errorCode: 'QUOTE_TIMEOUT' })
          )
        }
        return Response.json({ code: 0, errorCode: '', data: quoteData })
      }
      if (path === '/crosschain/swap/swap') {
        return Response.json({ code: 0, errorCode: '', data: buildData })
      }
      if (path === '/crosschain/swap/report') {
        return new Response('<html>provider private error</html>', { status: 503 })
      }
      if (path === '/api/swap/order-submit') {
        return new Response(JSON.stringify({ code: 500, msg: 'provider private error' }), {
          status: 503
        })
      }
      return new Response(JSON.stringify({ code: 0, msg: 'success', data: {} }))
    }
  })

  assert.deepEqual(await api.quote({ fromChain: '1' }), quoteData)
  assert.deepEqual(await api.build({ router: 'route' }), buildData)
  await api.fromTokens(1)
  await api.crossChainToTokens(1)
  await api.orderStatus({ recordId: '123' })
  await assert.rejects(api.submitOrder({ signature: 'test' }), error => {
    assert.equal(error.message, 'RHEA Swap HTTP 503')
    return true
  })
  await assert.rejects(api.report({ from_hash: 'hash' }), error => {
    assert.equal(error.message, 'RHEA Swap HTTP 503')
    return true
  })
  const confidential = { confidentiality: 'basic' }
  await assert.rejects(api.quote(confidential), /require 1Click/)
  await assert.rejects(api.build(confidential), /require 1Click/)
  await assert.rejects(api.report(confidential), /require 1Click/)
  assert.deepEqual(
    requests.map(request => request.url.pathname),
    [
      '/crosschain/swap/quote',
      '/crosschain/swap/quote',
      '/crosschain/swap/swap',
      '/data/get_chain_prices/1.json',
      '/data/supported_to_tokens/1.json',
      '/api/swap/order-status',
      '/api/swap/order-submit',
      '/crosschain/swap/report'
    ]
  )
  assert.equal(requests[3].url.href, 'https://assets.zknoir.com/data/get_chain_prices/1.json')
  assert.equal(requests[4].url.href, 'https://assets.zknoir.com/data/supported_to_tokens/1.json')
  for (const request of requests.slice(3, 5)) {
    assert.equal(request.method, 'GET')
    assert.equal(request.auth, null)
    assert.equal(request.credentials, 'omit')
  }
  assert.equal(requests[5].url.searchParams.get('recordId'), '123')
  assert.equal(requests[2].body.router, 'route')
  assert.ok(
    [...requests.slice(0, 3), ...requests.slice(5)].every(
      request =>
        request.url.origin === 'https://api.rhea.finance' && request.auth === 'Bearer test-key'
    )
  )
  assert.equal(
    requests.filter(request => request.url.pathname === '/api/swap/order-submit').length,
    1
  )
  assert.equal(
    requests.filter(request => request.url.pathname === '/crosschain/swap/report').length,
    1
  )
})

it('accepts successful RHEA report and order status responses without msg', async () => {
  const api = new RheaSwapApi({
    baseUrl: 'https://api.rhea.finance/',
    fetch: async url =>
      Response.json({
        code: 0,
        errorCode: '',
        data: new URL(url).pathname.endsWith('/report')
          ? { id: 123 }
          : { status: 'SUCCESS', toHash: `0x${'a'.repeat(64)}` }
      })
  })

  assert.deepEqual(await api.report({ from_hash: `0x${'b'.repeat(64)}` }), { id: 123 })
  assert.deepEqual(await api.orderStatus({ recordId: '123' }), {
    status: 'SUCCESS',
    toHash: `0x${'a'.repeat(64)}`
  })
})

it('keeps provider minimums from multiple route failures without returning provider metadata', () => {
  const providerFailure =
    'NearIntents quote failed (400): {"message":"Temporary swap limits: minimum swap amount is $1,000","correlationId":"provider-reference"}'
  const compound = `Cross-chain quote failed: nearintents: ${providerFailure}; preswap: pre-swap route failed: USDT: 1Click quote failed: ${providerFailure}`
  const error = new RheaSwapClientError(compound)
  assert.equal(getRheaSwapErrorMessage(error), 'Minimum swap amount is $1,000.')
  assert.equal(
    getRheaSwapMinimumAmountMessage(`${compound}${' unrelated provider detail'.repeat(30)}`),
    'Minimum swap amount is $1,000.'
  )
  const runtimeMessage = getSafeRheaSwapRuntimeErrorMessage(
    new Error(`${compound}${' unrelated provider detail'.repeat(30)}`)
  )
  assert.equal(runtimeMessage, 'Minimum swap amount is $1,000.')
  assert.equal(getRheaSwapMinimumAmountMessage(runtimeMessage), runtimeMessage)
  assert.equal(getRheaSwapErrorMessage(new RheaSwapClientError(runtimeMessage)), runtimeMessage)
  assert.equal(getSafeRheaSwapRuntimeErrorMessage(new Error(runtimeMessage)), runtimeMessage)
  const bridgeFailure =
    'No confidential route available: Cross-chain quote failed: nearintents: NearIntents quote failed (400): {"message":"Amount is too low for bridge, try at least 133602","correlationId":"provider-reference","timestamp":"2026-11-09T15:49:49Z","path":"/v0/quote"}'
  const bridgeMessage = 'Amount is below the route minimum. Increase the amount and try again.'
  const safeBridgeMessage = getSafeRheaSwapRuntimeErrorMessage(new Error(bridgeFailure))
  assert.equal(safeBridgeMessage, bridgeMessage)
  assert.equal(getRheaSwapErrorMessage(new RheaSwapClientError(bridgeFailure)), bridgeMessage)
  assert.equal(getRheaSwapErrorMessage(new RheaSwapClientError(safeBridgeMessage)), bridgeMessage)
  assert.equal(classifyError(new RheaSwapClientError(safeBridgeMessage)).retryable, false)
  assert.equal(
    getRheaSwapMinimumAmountMessage('Minimum swap amount is $1,000.125.'),
    'Minimum swap amount is $1,000.125.'
  )
  assert.equal(
    getSafeRheaSwapRuntimeErrorMessage(new Error('private_key:secret')),
    'RHEA Swap request failed'
  )
  assert.equal(
    getSafeRheaSwapRuntimeErrorMessage(new Error('Unrecognized response'.repeat(40))),
    'RHEA Swap request failed'
  )
  assert.equal(getRheaSwapMinimumAmountMessage('Request timed out'), null)
  assert.equal(getRheaSwapMinimumAmountMessage('minimum swap amount is $123456789012345'), null)
  assert.equal(getRheaSwapMinimumAmountMessage('minimum swap amount is $1,000.1234567'), null)
})

it('identifies native gas insufficiency in Swap and Transfer without hiding unrelated failures', () => {
  for (const message of [
    'The EVM balance is insufficient',
    'The EVM balance does not cover the transfer and network fee',
    'EVM account needs 100 more wei for transaction value and maximum Gas',
    'Private Execution Address needs 100 more wei for transaction value and maximum Gas'
  ]) {
    const error = new Error(message)
    assert.equal(
      getRheaSwapErrorMessage(error),
      'Not enough balance to cover the amount and network fee.'
    )
    assert.equal(classifyError(error).retryable, false)
  }
  assert.equal(getRheaSwapErrorMessage(new Error('Request timed out')), 'Request timed out.')
})

it('keeps private Swap approval amounts after a signer return and honors manual mode changes', () => {
  const record = { transactionId: 'approval-id', sourceMode: 'private', amountIn: '1' }
  const returned = new URLSearchParams(`resumeApproval=${record.transactionId}`)
  const canonical = swapSearchWithDomain(returned, resolveSwapBalanceDomain(returned))
  assert.equal(canonical.get('resumeApproval'), record.transactionId)
  assert.equal(canonical.get('balanceDomain'), 'public')

  const entry = resolveSwapEntry('/swap', canonical)
  const restored = swapSessionReducer(entry, {
    type: 'restore',
    domain: 'private',
    from: { assetId: 'nep141:eth.omft.near', symbol: 'ETH' },
    to: { assetId: 'nep141:zec.omft.near', symbol: 'ZEC' },
    amount: record.amountIn
  })
  for (const params of [returned, canonical]) {
    const domain = resolveSwapBalanceDomain(params, record)
    const synced =
      domain === restored.domain
        ? restored
        : swapSessionReducer(restored, { type: 'domain', domain })
    assert.equal(synced.amount, record.amountIn)
    assert.equal(synced.domain, 'private')
  }
  assert.equal(resolveSwapBalanceDomain(canonical, { ...record, transactionId: 'other' }), 'public')
  assert.equal(resolveSwapBalanceDomain(returned, { ...record, sourceMode: 'main' }), 'public')
  const switched = swapSearchWithDomain(canonical, 'public', 'manual')
  assert.equal(switched.has('resumeApproval'), false)
  assert.equal(resolveSwapBalanceDomain(switched, record), 'public')
  const fresh = swapSessionReducer(restored, { type: 'domain', domain: 'public' })
  assert.equal(fresh.amount, '')
  const switchedBack = swapSearchWithDomain(switched, 'private', 'manual')
  assert.equal(switchedBack.has('resumeApproval'), false)
  assert.equal(resolveSwapBalanceDomain(switchedBack), 'private')
})

it('preserves the original funding choice when redirecting legacy Shield links', () => {
  for (const query of [
    'fundingSource=transparent',
    'balanceDomain=shield&fundingSource=transparent',
    'shieldZecSource=native-bonsai&fundingSource=transparent'
  ]) {
    const params = new URLSearchParams(query)
    const redirected = swapSearchWithDomain(params, 'shield', 'legacy-shield')
    assert.deepEqual(
      resolveSwapEntry('/swap', redirected),
      resolveSwapEntry('/shield-swap', params)
    )
  }
})

it('keeps Shield native ZEC routes on their selected funding source', () => {
  for (const [query, fundingSource] of [
    ['fundingSource=shielded', 'shielded'],
    ['fundingSource=bonsai', 'bonsai'],
    ['shieldZecSource=native-bonsai', 'bonsai'],
    ['fundingSource=shielded&shieldZecSource=native-transparent', 'transparent']
  ]) {
    const entry = resolveSwapEntry('/swap', new URLSearchParams(`balanceDomain=shield&${query}`))
    assert.deepEqual(entry.selection, { kind: 'native-zec', fundingSource })
  }
})

it('reverses an explicit Zcash Shield entry without carrying its provider into Confidential', () => {
  const params = new URLSearchParams(
    'balanceDomain=shield&provider=zcash-shield&shieldZecSource=native'
  )
  const entry = resolveSwapEntry('/swap', params)
  const from = { assetId: 'nep141:zec.omft.near', symbol: 'ZEC' }
  const to = { assetId: 'nep141:eth.omft.near', symbol: 'ETH' }
  assert.equal(entry.selection.kind, 'native-zec')
  const funded = swapSessionReducer(entry, { type: 'amount', value: '1' })
  const reversed = swapSessionReducer(funded, {
    type: 'reverse',
    from,
    to,
    selection: { kind: 'confidential', destination: entry.selection.fundingSource }
  })
  assert.equal(reversed.domain, 'shield')
  assert.deepEqual(reversed.selection, { kind: 'confidential', destination: 'shielded' })
  assert.equal(reversed.pair.tokenInId, to.assetId)
  assert.equal(reversed.pair.tokenOutId, from.assetId)
  assert.equal(reversed.amount, '')
  params.set('shieldZecSource', 'intents')
  assert.equal(resolveSwapEntry('/swap', params), null)
})

it('defaults Shield Swap to native shielded ZEC when Confidential is unavailable or ZEC is saved', () => {
  assert.equal(
    resolveDefaultShieldZecSource({
      nativeZecShieldAvailable: true,
      nativeZecConfidentialAvailable: true,
      confidentialShieldAvailable: false
    }),
    'native-shielded'
  )
  assert.equal(
    resolveDefaultShieldZecSource({
      nativeZecShieldAvailable: true,
      nativeZecConfidentialAvailable: true,
      confidentialShieldAvailable: true,
      savedTokenInId: 'nep141:zec.omft.near'
    }),
    'native-shielded'
  )
  assert.equal(
    resolveDefaultShieldZecSource({
      nativeZecShieldAvailable: true,
      nativeZecConfidentialAvailable: true,
      confidentialShieldAvailable: true,
      savedTokenInId: 'nep141:eth.omft.near'
    }),
    'intents'
  )
})

it('lists Intents and native Shield ZEC as separate selectable sources with distinct balances', () => {
  const input = {
    network: 'mainnet',
    sources: [
      {
        asset: {
          asset: {
            id: 'wallet-zec-intents',
            chainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
            kind: 'native'
          },
          metadata: { symbol: 'ZEC', decimals: 8, name: 'ZEC' },
          balance: { totalRaw: '0' }
        },
        chain: {
          chain: {
            id: 'bip122:00040fe8ec8471911baa1db1266ea15d',
            family: 'zcash',
            displayName: 'Zcash'
          }
        },
        managed: { protocolAssetId: 'nep141:zec.omft.near', assetId: 'wallet-zec-intents' }
      }
    ],
    balances: [{ tokenId: 'nep141:zec.omft.near', available: '120000000' }]
  }
  assert.equal(buildShieldSwapZecSourceOption(input)?.availableRaw, '120000000')
  const balance = {
    confirmed: { shielded: '0.4', transparent: '0', bonsai: '0.8' },
    pending: { shielded: '0.1', transparent: '0', bonsai: '0.2' },
    bonsaiAccount: {
      defaultAddress: 'first',
      receivers: [
        { address: 'first', confirmedZats: '0', pendingZats: '20000000' },
        { address: 'second', confirmedZats: '80000000', pendingZats: '0' }
      ]
    }
  }
  const addresses = { shielded: 'shield', transparent: 'legacy' }
  const nativeRows = enabled =>
    buildZcashSwapRows(
      getFundingSourceOptions(balance, addresses, 'software', enabled),
      balance,
      input.network
    )
  const { sources, destinations } = nativeRows(true)
  const selected = selectZcashSwapSource(sources, 'bonsai', 'second')
  assert.equal(selected?.refundAddress, 'second')
  assert.equal(selected?.availableRaw, '80000000')
  assert.equal(
    selectZcashSwapSource(
      sources.filter(row => row !== selected),
      'bonsai',
      'second'
    ),
    undefined
  )
  assert.deepEqual(
    sources.map(row => [row.option.address, row.availableRaw]),
    [
      ['shield', '40000000'],
      ['legacy', '0'],
      ['first', '0'],
      ['second', '80000000']
    ]
  )
  assert.deepEqual(
    destinations.map(row => row.option.address),
    ['shield', 'legacy', 'first']
  )
  assert.deepEqual(
    nativeRows(false).sources.map(row => row.option.address),
    ['shield', 'legacy']
  )
  balance.confirmed.shielded = '0'
  assert.equal(nativeRows(true).sources[0].availableRaw, '0')
})

it('rejects a Shield quote for a different Quantum-Safe receiver', () => {
  const input = {
    destination: { assetId: 'token', protocolAssetId: 'protocol' },
    recipientType: 'CONFIDENTIAL_INTENTS',
    fundingSource: 'bonsai',
    sourceAddress: 'first',
    refundAddress: 'first'
  }
  const review = {
    ...input,
    quoteBinding: input,
    expectedOutputRaw: '1',
    depositAddress: 'deposit'
  }
  assert.equal(resolveNativeZecSwapQuoteOutput(review, input, 8)?.depositAddress, 'deposit')
  assert.equal(
    resolveNativeZecSwapQuoteOutput(review, { ...input, sourceAddress: 'second' }, 8),
    null
  )
})

it('lists all native ZEC destinations but only prepares a same-asset move to the account Unified Address', () => {
  const chainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const assetId = `${chainId}/slip44:133`
  const protocolAssetId = 'nep141:zec.omft.near'
  const transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  const bonsai =
    'tu1kjkuag4ft2928khupdxpmscdsvvq8jdjghrk7kt0du23sqs07qczda959annknsjuts075wrxhj60wvt7y2mr7sx'
  const unified =
    'u1nvgt6yr35mhc9wdf4wckvl38476vqy96dx3cwkfdwy4jet9300l5v8l2yg27ql7w9qwm0lf8kncnj9nus4mgete06j3cu3mhrqvstg6swvdya6xgzwhh6a9xxdhxkavvvmztqeuaurjtqfk3dzetuzgnu0zjvmdpe8ehvj53sy6yhzxj'
  const zec = {
    asset: {
      asset: { id: assetId, chainId, kind: 'native', reference: '133' },
      metadata: { symbol: 'ZEC', decimals: 8, name: 'Zcash' }
    },
    chain: {
      chain: {
        id: chainId,
        family: 'zcash',
        displayName: 'Zcash',
        capabilities: { transaction: { status: 'available' } }
      }
    },
    managed: { chainId, assetId, protocolAssetId, blockchain: 'zec' }
  }
  const balances = [{ tokenId: protocolAssetId, available: '1000000' }]
  const picker = {
    network: 'mainnet',
    source: zec,
    options: [zec],
    prices: null,
    balances,
    nativeZecDestinations: [
      { type: 'bonsai', address: bonsai, available: '0', pending: '0' },
      { type: 'transparent', address: transparent, available: '0', pending: '0' },
      { type: 'shielded', address: unified, available: '0', pending: '0' }
    ]
  }
  const nativeKeys = buildShieldDestinationPickerRows(picker).map(row => row.key)
  assert.deepEqual(nativeKeys, [
    'native-zec-destination:bonsai',
    'native-zec-destination:transparent',
    'native-zec-destination:shielded'
  ])
  assert.deepEqual(
    buildShieldDestinationPickerRows({ ...picker, source: null }).map(row => row.key),
    [...nativeKeys, assetId]
  )
  assert.deepEqual(buildShieldDestinationPickerRows({ ...picker, nativeZecDestinations: [] }), [])

  const input = {
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    from: zec,
    to: zec,
    amount: '0.01',
    balances,
    slippageBps: 50,
    nativeZecRecipient: unified,
    nativeZecFundingSource: 'shielded'
  }
  const request = buildShieldSwapRequest(input)
  const withdraw = {
    ...input,
    from: { ...zec, managed: { ...zec.managed, assetId: 'other', protocolAssetId: 'other' } },
    balances: [{ tokenId: 'other', available: '1000000' }],
    nativeZecFundingSource: 'bonsai',
    nativeZecRecipient: bonsai
  }
  assert.equal(buildShieldSwapRequest(withdraw).externalRecipient, bonsai)
  assert.throws(() => buildShieldSwapRequest({ ...withdraw, nativeZecRecipient: transparent }))
  assert.equal(request.purpose, 'same-asset-zec-swap')
  assert.equal(request.operation, 'withdraw')
  assert.equal(request.sourceDomain, 'shield')
  assert.equal(request.destinationDomain, 'public')
  assert.equal(request.source.protocolAssetId, protocolAssetId)
  assert.equal(request.source.amountRaw, '1000000')
  assert.equal(request.destination.assetId, assetId)
  assert.equal(request.externalRecipient, unified)
  assert.deepEqual(buildShieldSwapPreviewRequest(input), request)
  for (const change of [
    { nativeZecRecipient: undefined, nativeZecFundingSource: undefined },
    { nativeZecRecipient: transparent },
    { nativeZecFundingSource: 'transparent' },
    { nativeZecFundingSource: 'bonsai', nativeZecRecipient: bonsai },
    { from: { ...zec, managed: { ...zec.managed, assetId: 'not-native-zec' } } },
    { amount: '0.01000001' }
  ]) {
    assert.throws(() => buildShieldSwapRequest({ ...input, ...change }), /unavailable/)
  }

  const review = {
    purpose: 'same-asset-zec-swap',
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    sourceAmountRaw: '1000000',
    withdrawCount: 1,
    requiresDeposit: false,
    externalRecipient: unified,
    destinationAddress: unified
  }
  assert.equal(matchesShieldSwapReview(review, request), true)
  for (const change of [
    { purpose: 'native-zec-swap' },
    { accountId: 'other-account' },
    { sourceAmountRaw: '1000001' },
    { destinationAddress: transparent }
  ]) {
    assert.equal(matchesShieldSwapReview({ ...review, ...change }, request), false)
  }
})

it('shows native NEAR on the shield form when the catalog row is wNEAR', () => {
  const asset = {
    asset: {
      asset: {
        id: 'near:mainnet/slip44:397',
        chainId: 'near:mainnet',
        kind: 'native',
        reference: '397'
      },
      metadata: { symbol: 'NEAR' }
    },
    managed: { protocolAssetId: 'nep141:wrap.near' }
  }
  const wrapped = {
    assetId: 'nep141:wrap.near',
    rheaChainId: 'near',
    rheaAddress: 'wrap.near',
    isNative: false,
    symbol: 'wNEAR'
  }
  const native = { ...wrapped, isNative: true, symbol: 'NEAR' }
  assert.equal(shieldFormDisplaySymbol(asset), 'NEAR')
  assert.equal(resolveShieldFormCatalogToken([wrapped], asset)?.symbol, 'wNEAR')
  assert.equal(resolveShieldFormCatalogToken([wrapped, native], asset), native)
  const nearOption = {
    asset: {
      asset: {
        id: 'near:mainnet/slip44:397',
        chainId: 'near:mainnet',
        kind: 'native',
        reference: '397'
      },
      metadata: { name: 'NEAR', symbol: 'NEAR', decimals: 24 },
      balance: {}
    },
    chain: {
      chain: {
        id: 'near:mainnet',
        family: 'near',
        displayName: 'NEAR',
        capabilities: { transaction: { status: 'available' } }
      }
    },
    managed: {
      assetId: 'near:mainnet/slip44:397',
      chainId: 'near:mainnet',
      protocolAssetId: 'nep141:wrap.near',
      blockchain: 'near'
    }
  }
  const rows = buildShieldDestinationPickerRows({
    options: [nearOption],
    prices: null,
    balances: [{ tokenId: 'nep141:wrap.near', available: '5' }],
    network: 'mainnet'
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].symbol, 'NEAR')
  assert.equal(rows[0].name, 'NEAR')
  const selected = shieldTokenSelectionItem(rows[0], false)
  assert.equal(selected.symbol, 'NEAR')
  assert.equal(selected.balance.props.symbol, 'NEAR')
  assert.equal(
    getTokenIconCandidates({
      assetId: rows[0].assetId,
      symbol: selected.symbol,
      icon: rows[0].iconUrl
    })[0],
    'https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367'
  )
  const fields = shieldTokenPickerAdapter.searchFields(rows[0])
  assert.ok(rankTokenSearchFields(fields, 'wnear') < 99)
  assert.ok(rankTokenSearchFields(fields, 'wrap.near') < 99)
  assert.equal(rankTokenSearchFields({ symbol: 'NEAR', name: 'NEAR' }, 'wnear'), 99)
})

it('titles the on-chain wNEAR wallet asset wNEAR and keeps confidential NEAR searchable', () => {
  const onChain = shieldTokenSelectionItem(
    {
      key: 'near:mainnet/nep141:wrap.near',
      assetId: 'near:mainnet/nep141:wrap.near',
      symbol: 'wNEAR',
      name: 'Wrapped NEAR',
      chainName: 'NEAR',
      chainId: 'near:mainnet',
      decimals: 24,
      displayBalance: '0.05'
    },
    false
  )
  assert.equal(onChain.symbol, 'wNEAR')
  assert.equal(onChain.balance.props.symbol, 'wNEAR')
  assert.equal(onChain.balance.props.amount, '0.05')

  const confidential = {
    key: 'near:mainnet/slip44:397',
    assetId: 'near:mainnet/slip44:397',
    symbol: 'NEAR',
    name: 'NEAR',
    chainName: 'NEAR',
    chainId: 'near:mainnet',
    decimals: 24,
    displayBalance: '1.2',
    searchTerms: ['wnear', 'wrap.near']
  }
  const unshield = shieldTokenSelectionItem(confidential, false)
  assert.equal(unshield.symbol, 'NEAR')
  assert.equal(unshield.balance.props.symbol, 'NEAR')
  const wrappedSymbolOnConfidential = shieldTokenSelectionItem(
    { ...confidential, symbol: 'wNEAR' },
    false
  )
  assert.equal(wrappedSymbolOnConfidential.symbol, 'NEAR')
  assert.equal(wrappedSymbolOnConfidential.balance.props.symbol, 'NEAR')
  const fields = shieldTokenPickerAdapter.searchFields(confidential)
  assert.ok(rankTokenSearchFields(fields, 'wnear') < 99)
})

it('uses the green NEAR icon for a confidential NEAR form row', () => {
  const whiteNear = 'https://ref-new-1.s3.amazonaws.com/token/7ed44e2efd01104e008d40a3a2269240.jpg'
  const greenNear = 'https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367'
  const holding = {
    asset: {
      asset: {
        id: 'near:mainnet/slip44:397',
        chainId: 'near:mainnet',
        kind: 'native',
        reference: '397'
      },
      metadata: { symbol: 'NEAR', name: 'NEAR', iconUrl: greenNear }
    },
    managed: { protocolAssetId: 'nep141:wrap.near' }
  }
  const wrapped = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    isNative: false,
    symbol: 'wNEAR',
    icon: whiteNear
  }
  const native = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: null,
    isNative: true,
    symbol: 'NEAR',
    icon: greenNear
  }
  const formIcon = token =>
    getTokenIconCandidates({
      token: {
        blockchain: token.blockchain,
        contractAddress: token.contractAddress ?? null,
        icon: token.icon,
        isNative: token.isNative
      },
      assetId: token.assetId,
      symbol: token.symbol
    })[0]
  const onlyWrapped = resolveShieldFormDisplayToken([wrapped], holding)
  assert.equal(formIcon(onlyWrapped), greenNear)
  const withNativeSibling = resolveShieldFormDisplayToken([wrapped, native], holding)
  assert.equal(formIcon(withNativeSibling), greenNear)
  const usdt = {
    assetId: 'nep141:usdt.tether-token.near',
    blockchain: 'near',
    contractAddress: 'usdt.tether-token.near',
    isNative: false,
    symbol: 'USDT'
  }
  const usdtHolding = {
    asset: {
      asset: {
        id: 'near:mainnet/nep141:usdt.tether-token.near',
        chainId: 'near:mainnet',
        kind: 'token',
        reference: 'usdt.tether-token.near'
      },
      metadata: { symbol: 'USDT', name: 'USDT' }
    },
    managed: { protocolAssetId: 'nep141:usdt.tether-token.near' }
  }
  assert.equal(resolveShieldFormDisplayToken([usdt, wrapped], usdtHolding), usdt)
})
