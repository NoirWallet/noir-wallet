import test from 'node:test'
import assert from 'node:assert/strict'
import { useTransactionResultStore } from '../../../src/store/transaction-result-store.ts'
import {
  findSwapTransaction,
  getSwapResultProgress,
  getRheaSwapProgressStatus,
  mergeSwapProgressStatus
} from '../../../src/core/swap/swap-progress.ts'
import { refreshSwapResult } from '../../../src/services/swap/settlement-refresh.ts'
import { selectActivityObservation } from '../../../src/services/activity/activity-observation.ts'
import { ZCASH_CONFIRMATIONS } from '../../../src/config/wallet.ts'
import { getIntentsStatusCopy } from '../../../src/core/transactions/transaction-status-copy.ts'
import { waitsForSwapZcashDestination } from '../../../src/services/swap/swap-status-model.ts'
import {
  getOnchainResultAction,
  getOnchainResultExitOutcome
} from '../../../src/services/activity/onchain-transaction-result.ts'

const hash = (role, value, status = 'broadcast') => ({
  role,
  status,
  evidence: { transactionHash: value }
})

const nativeResult = {
  type: 'swap',
  nativeIntentsQuoteHandle: 'reviewed',
  depositAddress: 'deposit',
  destinationChain: 'Zcash',
  status: { status: 'SUCCESS', destinationAsset: 'nep141:zec.omft.near' }
}

test('cold reopen resolves only the matching native quote and waits for recorded finality', () => {
  const record = {
    type: 'swap',
    network: 'mainnet',
    id: 'swap',
    status: 'relay_confirmed',
    quoteBinding: { provider: 'near-intents', quoteHandle: 'reviewed', depositAddress: 'deposit' }
  }
  const read = records =>
    getSwapResultProgress(
      nativeResult,
      'mainnet',
      null,
      findSwapTransaction(nativeResult, 'mainnet', records)
    )
  assert.equal(read([]).terminal, false)
  assert.equal(read([{ ...record, network: 'testnet' }]).settled, false)
  assert.equal(
    read([{ ...record, quoteBinding: { ...record.quoteBinding, quoteHandle: 'other' } }]).settled,
    false
  )
  assert.equal(read([record]).waiting, true)
  const quoteOnly = { ...nativeResult, depositAddress: '', nativeIntentsInternalDestination: true }
  const protocol = {
    ...record,
    status: 'success',
    quoteBinding: { ...record.quoteBinding, recipientType: 'CONFIDENTIAL_INTENTS' }
  }
  assert.equal(getSwapResultProgress(quoteOnly, 'mainnet', null).settled, false)
  const recoveredProtocol = findSwapTransaction(quoteOnly, 'mainnet', [protocol])
  assert.equal(getSwapResultProgress(quoteOnly, 'mainnet', null, recoveredProtocol).settled, true)
  const confirming = {
    ...record,
    status: 'confirming',
    destinationTxHash: 'destination',
    confirmations: 1
  }
  assert.equal(read([confirming]).destinationConfirmations, 1)
  const progress = read([confirming])
  assert.deepEqual(progress.swapStatus.swapDetails.destinationChainTxHashes, [
    { hash: 'destination' }
  ])
  const staleStatus = {
    ...nativeResult.status,
    swapDetails: { destinationChainTxHashes: [{ hash: 'stale' }] }
  }
  const recovered = getSwapResultProgress(
    { ...nativeResult, status: staleStatus },
    'mainnet',
    null,
    confirming
  )
  assert.equal(recovered.swapStatus.swapDetails.destinationChainTxHashes[0].hash, 'destination')
  const copy = getIntentsStatusCopy(progress.swapStatus.status, {
    actionName: 'Swap',
    hasDestinationTxHash: true,
    waitsForZcashConfirmations: waitsForSwapZcashDestination(
      progress.swapStatus,
      'Zcash',
      progress.internalDestination,
      progress.providerSettlesDestination
    ),
    destinationConfirmations: progress.destinationConfirmations
  })
  assert.equal(copy.resultStatus, 'loading')
  assert.equal(copy.title, `Swap Confirming (1/${ZCASH_CONFIRMATIONS})`)
  assert.equal(read([{ ...confirming, confirmations: ZCASH_CONFIRMATIONS }]).settled, false)
  assert.equal(read([{ ...confirming, status: 'success' }]).settled, true)
  assert.equal(read([{ ...record, status: 'failed' }]).swapStatus.status, 'FAILED')
})

test('Activity finality overrides delayed provider responses for native ZEC and protocol settlement', () => {
  const destination = {
    ...hash('destination', 'destination', 'confirming'),
    target: { kind: 'onchain', chainId: 'zcash:mainnet' }
  }
  const pending = {
    id: 'swap',
    source: 'zcash-v1',
    scope: { keyDomainId: 'wallet', accountId: 'account' },
    updatedAt: 1,
    status: 'confirming',
    segments: [hash('relay', 'relay', 'final'), destination]
  }
  const read = activity => getSwapResultProgress(nativeResult, 'mainnet', activity)
  assert.equal(read(pending).settled, false)
  const final = {
    ...pending,
    status: 'final',
    segments: [pending.segments[0], { ...destination, status: 'final' }]
  }
  const stale = {
    id: 'swap',
    network: 'mainnet',
    type: 'swap',
    status: 'relay_confirmed',
    quoteBinding: { provider: 'near-intents', quoteHandle: 'reviewed', depositAddress: 'deposit' }
  }
  assert.equal(getSwapResultProgress(nativeResult, 'mainnet', final, stale).settled, true)
  assert.equal(
    getSwapResultProgress(nativeResult, 'mainnet', pending, { ...stale, status: 'success' })
      .settled,
    true
  )
  assert.equal(read(selectActivityObservation(final, { ...pending, updatedAt: 2 })).settled, true)
  assert.equal(read({ ...final, status: 'failed' }).swapStatus.status, 'FAILED')
  const protocol = {
    ...final,
    segments: [
      pending.segments[0],
      {
        role: 'destination',
        status: 'final',
        target: { kind: 'protocol', provider: 'NEAR Confidential' }
      }
    ]
  }
  assert.equal(read(protocol).settled, true)
  assert.equal(read(protocol).internalDestination, true)
})

test('native rechecks recover a late record, retry failures and stop at recorded settlement', async () => {
  const controller = new AbortController()
  const requests = []
  const published = []
  let records = []
  await refreshSwapResult(controller.signal, {
    accountKey: 'account',
    network: 'mainnet',
    legacy: true,
    rhea: false,
    interval: 0,
    current: () => nativeResult,
    read: async () => records,
    publish: record => published.push(record.status),
    send: async message => {
      requests.push(message)
      if (requests.length === 1) throw new Error('temporarily unavailable')
      records = [
        {
          type: 'swap',
          network: 'mainnet',
          id: 'swap',
          quoteBinding: {
            provider: 'near-intents',
            quoteHandle: 'reviewed',
            depositAddress: 'deposit'
          },
          status: requests.length === 2 ? 'relay_confirmed' : 'success'
        }
      ]
      return { rheaPending: false }
    }
  })
  assert.deepEqual(
    requests,
    Array(3).fill({ type: 'RECHECK_PENDING_TRANSACTIONS', accountKey: 'account' })
  )
  assert.deepEqual(published, ['relay_confirmed', 'relay_confirmed', 'success'])
})

test('cancelling an in-flight native recheck suppresses late reads and updates', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  const refresh = refreshSwapResult(controller.signal, {
    accountKey: 'account',
    network: 'mainnet',
    legacy: true,
    rhea: false,
    interval: 0,
    current: () => nativeResult,
    read: async () => {
      reads++
      return []
    },
    publish: () => assert.fail('Unexpected record'),
    send: async () => {
      started.resolve()
      return pending.promise
    }
  })
  await started.promise
  controller.abort()
  pending.resolve({ rheaPending: false })
  await refresh
  assert.equal(reads, 1)
})

test('pending RHEA rechecks stay account-scoped and stop on cancellation', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const requests = []
  const refresh = refreshSwapResult(controller.signal, {
    accountKey: 'account',
    network: 'mainnet',
    legacy: false,
    rhea: true,
    interval: 15_000,
    current: () => ({ type: 'swap', rheaQuoteHandle: 'reviewed' }),
    send: async message => {
      requests.push(message)
      return { rheaPending: true }
    }
  })
  await new Promise(setImmediate)
  context.mock.timers.tick(15_000)
  await new Promise(setImmediate)
  controller.abort()
  await refresh
  context.mock.timers.tick(15_000)
  assert.deepEqual(
    requests,
    Array(2).fill({ type: 'RECHECK_PENDING_TRANSACTIONS', accountKey: 'account' })
  )
})

test('recovers Zcash RHEA transfer and swap settlement only from the bound order', () => {
  const transfer = {
    type: 'swap',
    network: 'mainnet',
    fromType: 'transparent',
    confirmations: 15,
    status: 'confirming',
    quoteBinding: {
      provider: 'rhea-cross-chain-dex',
      userAction: 'transfer',
      quoteHandle: 'reviewed'
    }
  }
  const result = { type: 'swap', rheaQuoteHandle: 'reviewed' }
  const read = (record, data = result) => getSwapResultProgress(data, 'mainnet', null, record)
  assert.equal(read(transfer).swapStatus.status, 'PENDING_DEPOSIT')
  const settled = { ...transfer, status: 'success', destinationTxHash: 'destination' }
  assert.deepEqual(read(settled).swapStatus, {
    status: 'SUCCESS',
    swapDetails: { destinationChainTxHashes: [{ hash: 'destination' }] }
  })
  assert.equal(read(settled, { ...result, rheaQuoteHandle: 'other' }).settled, false)
  assert.equal(
    read({ ...settled, quoteBinding: { ...settled.quoteBinding, provider: 'near-intents' } })
      .settled,
    false
  )
  const swap = {
    ...settled,
    fromType: 'shielded',
    quoteBinding: { ...settled.quoteBinding, userAction: 'swap' }
  }
  const processing = { status: 'PROCESSING', destinationAsset: 'eip155:56/slip44:714' }
  const progress = read(swap, { ...result, status: processing }).swapStatus
  assert.equal(progress.status, 'SUCCESS')
  assert.equal(progress.destinationAsset, processing.destinationAsset)
  assert.deepEqual(progress.swapDetails.destinationChainTxHashes, [{ hash: 'destination' }])
})

test('keeps Zcash retry input separate from Done and clears it for another result', () => {
  const store = useTransactionResultStore.getState()
  const result = { type: 'zcash', operation: 'send', step: 'failed', amount: '1' }
  const retry = {
    path: '/send?provider=zcash-shield&from=shielded',
    draft: {
      network: 'mainnet',
      walletId: 'wallet',
      accountId: 'account',
      fundingSource: 'shielded',
      toAddress: 'recipient',
      amount: '1',
      memo: 'draft memo',
      maxSelected: false
    }
  }
  store.setResult(result, '/shield-funds', retry)
  assert.equal(useTransactionResultStore.getState().returnPath, '/shield-funds')
  assert.deepEqual(useTransactionResultStore.getState().retry, retry)

  store.setResult({ ...result, amount: '2' }, '/')
  assert.equal(useTransactionResultStore.getState().retry, null)
  store.setResult(result, '/shield-funds', retry)
  store.clear()
  assert.equal(useTransactionResultStore.getState().retry, null)
})

test('RHEA completion recovers both explorer hashes before origin confirmation', () => {
  const result = getRheaSwapProgressStatus(
    [
      hash('origin', 'source'),
      hash('origin', 'source'),
      hash('origin', 'source-2'),
      { role: 'relay', status: 'final' },
      hash('destination', 'destination', 'final')
    ],
    { status: 'PROCESSING', destinationAsset: 'eip155:1/slip44:60' }
  )
  assert.equal(result.status, 'SUCCESS')
  assert.deepEqual(result.swapDetails.originChainTxHashes, [
    { hash: 'source' },
    { hash: 'source-2' }
  ])
  assert.deepEqual(result.swapDetails.destinationChainTxHashes, [{ hash: 'destination' }])
  assert.equal(result.destinationAsset, 'eip155:1/slip44:60')
})

test('partial and stale notifications retain hashes and terminal progress', () => {
  const current = {
    status: 'SUCCESS',
    swapDetails: {
      amountOutFormatted: '1',
      originChainTxHashes: [{ hash: 'source' }],
      destinationChainTxHashes: [{ hash: 'destination' }]
    }
  }
  assert.strictEqual(mergeSwapProgressStatus(current, { status: 'PROCESSING' }), current)
  const updated = mergeSwapProgressStatus(current, {
    status: 'PROCESSING',
    swapDetails: {
      originChainTxHashes: [],
      destinationChainTxHashes: [{ hash: 'destination-2' }]
    }
  })
  assert.equal(updated.status, 'SUCCESS')
  assert.equal(updated.swapDetails.amountOutFormatted, '1')
  assert.deepEqual(updated.swapDetails.originChainTxHashes, [{ hash: 'source' }])
  assert.deepEqual(updated.swapDetails.destinationChainTxHashes, [
    { hash: 'destination' },
    { hash: 'destination-2' }
  ])
  assert.strictEqual(mergeSwapProgressStatus(updated, updated), updated)
})

test('persisted processing, failure and refund evidence recover result progress', () => {
  const base = { status: 'PENDING_DEPOSIT' }
  assert.equal(
    getRheaSwapProgressStatus([{ role: 'relay', status: 'confirming' }], base).status,
    'PROCESSING'
  )
  assert.equal(
    getRheaSwapProgressStatus([{ role: 'relay', status: 'failed' }], base).status,
    'FAILED'
  )
  assert.equal(
    getRheaSwapProgressStatus(
      [
        { role: 'relay', status: 'failed' },
        { role: 'refund', status: 'final' }
      ],
      base
    ).status,
    'REFUNDED'
  )
  assert.equal(
    getRheaSwapProgressStatus([hash('destination', 'destination')], base).status,
    'PENDING_DEPOSIT'
  )
})

test('pending public transfer opens explorer while interruption and completion retain their actions', () => {
  for (const status of ['broadcast', 'confirming']) {
    assert.equal(getOnchainResultAction(status, 'https://etherscan.io/tx/hash', false), 'explorer')
    assert.equal(getOnchainResultAction(status, null, false), 'activity')
    assert.equal(getOnchainResultExitOutcome(status), 'pending')
  }
  assert.equal(getOnchainResultAction('signed', 'https://etherscan.io/tx/hash', true), 'retry')
  assert.equal(getOnchainResultAction('signed', 'https://etherscan.io/tx/hash', false), 'activity')
  assert.equal(getOnchainResultExitOutcome('signed'), 'pending')
  assert.equal(getOnchainResultAction('final', 'https://etherscan.io/tx/hash', false), 'done')
  assert.equal(getOnchainResultExitOutcome('final'), 'final')
  assert.equal(getOnchainResultAction('failed', 'https://etherscan.io/tx/hash', false), 'done')
  assert.equal(getOnchainResultExitOutcome('failed'), 'failed')
})
