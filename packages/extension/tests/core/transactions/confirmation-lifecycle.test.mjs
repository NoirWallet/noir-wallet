import { test } from 'node:test'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { installWebLocksStub } from '../../helpers/web-locks.mjs'
import { INTENTS_PROGRESS_STALE_MS } from '../../../src/core/swap/intents-progress.ts'

import {
  normalizeTxHash,
  localTxHashSet,
  isDuplicateWasmRow
} from '../../../src/lib/tx-history-dedup.ts'
import {
  getCrossChainCompletionStatus,
  isZcashDestination,
  isIntentsSettledTransaction,
  needsRelayStatusRecovery
} from '../../../src/core/transactions/cross-chain-transaction.ts'
import {
  getZcashConfirmationHeight,
  mergeTransactionUpdate,
  resolveMinedTransactionStatus,
  synchronizeInternalTransferConfirmations
} from '../../../src/lib/transaction-status.ts'
import { mapZcashV1TransactionToActivityItem } from '../../../src/infrastructure/activity/zcash-v1-activity-source.ts'
import { getActivityStatusPresentation } from '../../../src/services/activity/multichain-activity-presentation.ts'
import { isWalletSettlementComplete } from '../../../src/lib/wallet-settlement.ts'
import { EMPTY_ACCOUNT_ADDRESSES } from '../../../src/store/wallet-network-projection.ts'

function tx(overrides) {
  return {
    id: 'tx_1',
    txHash: 'abc123',
    status: 'pending',
    type: 'send',
    amount: '1',
    to: 't1',
    from: 't1',
    fromType: 'shielded',
    fee: '0',
    timestamp: 0,
    network: 'mainnet',
    ...overrides
  }
}

test.describe('Zcash confirmation lifecycle', () => {
  test('Activity shows neutral confirmation progress for incoming and outgoing Zcash', () => {
    const scope = { keyDomainId: 'wallet:history', accountId: 'account:history' }
    for (const type of ['receive', 'send']) {
      const item = mapZcashV1TransactionToActivityItem(
        tx({ type, status: 'confirming', confirmations: 2, requiredConfirmations: 3 }),
        scope
      )
      expect(getActivityStatusPresentation(item)).toEqual({
        label: 'Confirming · 2/3',
        tone: 'neutral'
      })
    }
  })

  test('mined history settles at three confirmations', () => {
    expect(resolveMinedTransactionStatus('mined', 100, 101).status).toBe('confirming')
    expect(resolveMinedTransactionStatus('mined', 100, 102)).toEqual({
      status: 'success',
      confirmations: 3,
      requiredConfirmations: 3
    })
  })

  test('mined history uses the known chain tip even while wallet scanning lags', () => {
    const minedHeight = 100
    const chainTip = getZcashConfirmationHeight({ currentHeight: 101, latestHeight: 106 })
    expect(resolveMinedTransactionStatus('mined', minedHeight, chainTip, 101)).toEqual({
      status: 'confirming',
      confirmations: 7,
      requiredConfirmations: 3
    })
    expect(resolveMinedTransactionStatus('mined', minedHeight, chainTip, chainTip)).toEqual({
      status: 'success',
      confirmations: 7,
      requiredConfirmations: 3
    })
    expect(getZcashConfirmationHeight({ currentHeight: 110, latestHeight: 109 })).toBe(110)
    expect(getZcashConfirmationHeight({ currentHeight: 101, latestHeight: Number.NaN })).toBe(101)
  })
})

test.describe('Transaction status monotonicity', () => {
  test('internal transfer confirmations do not finalize before the sending wallet settles', () => {
    const send = tx({ status: 'confirming', confirmations: 7, requiredConfirmations: 3 })
    const receive = tx({
      id: 'rpc_treceive_abc123',
      type: 'receive',
      fromType: 'transparent',
      status: 'confirming',
      confirmations: 2,
      requiredConfirmations: 3
    })

    expect(synchronizeInternalTransferConfirmations([send, receive])).toMatchObject([
      { status: 'confirming', confirmations: 7 },
      { status: 'confirming', confirmations: 7 }
    ])
    expect(
      synchronizeInternalTransferConfirmations([{ ...send, status: 'success' }, receive])
    ).toMatchObject([
      { status: 'success', confirmations: 7 },
      { status: 'success', confirmations: 7 }
    ])
  })

  test('stale relay updates cannot downgrade a successful transaction', () => {
    const successful = tx({ status: 'success', notified: true })
    expect(
      mergeTransactionUpdate(successful, {
        status: 'relay_confirmed',
        notified: false,
        failureReason: 'timeout',
        memo: 'Refunded',
        destinationTxHash: 'destination'
      })
    ).toEqual({
      ...successful,
      destinationTxHash: 'destination'
    })
  })

  test('non-terminal transactions still advance to confirming', () => {
    const pending = tx({ status: 'pending' })
    expect(
      mergeTransactionUpdate(pending, {
        status: 'confirming',
        confirmations: 2,
        requiredConfirmations: 3
      }).status
    ).toBe('confirming')
  })
})

test.describe('Confirmed transaction wallet settlement', () => {
  test('keeps monitoring until catch-up succeeds and reaches the confirming node height', () => {
    expect(isWalletSettlementComplete(false, 100, 100)).toBe(false)
    expect(isWalletSettlementComplete(true, 99, 100)).toBe(false)
    expect(isWalletSettlementComplete(true, 100, 100)).toBe(true)
    expect(isWalletSettlementComplete(true, 100)).toBe(true)
  })
})

test.describe('Withdraw and Received sharing destinationTxHash', () => {
  test('localTxHashSet includes destinationTxHash from withdraw records', () => {
    const withdrawTx = tx({
      id: 'tx_withdraw_1',
      txHash: 'origin_hash',
      type: 'withdraw',
      destinationTxHash: 'dest_zcash_hash'
    })
    const hashes = localTxHashSet([withdrawTx])
    expect(hashes.has(normalizeTxHash('origin_hash'))).toBe(true)
    expect(hashes.has(normalizeTxHash('dest_zcash_hash'))).toBe(true)
  })

  test('keeps a shielded WASM receive matching a withdraw destinationTxHash', () => {
    const withdrawTx = tx({
      id: 'tx_withdraw_1',
      txHash: 'near_hash',
      type: 'withdraw',
      destinationTxHash: 'DEST_ZCASH_HASH'
    })
    const wasmReceive = tx({
      id: 'wasm_dest_zcash_hash',
      txHash: 'dest_zcash_hash',
      type: 'receive',
      fromType: 'shielded'
    })
    const hashes = localTxHashSet([withdrawTx])
    expect(isDuplicateWasmRow(wasmReceive, hashes)).toBe(false)
  })

  test('unrelated WASM receive with same amount is NOT deduplicated (no fuzzy match)', () => {
    const withdrawTx = tx({
      id: 'tx_withdraw_1',
      txHash: 'near_hash',
      type: 'withdraw',
      amount: '1.5',
      destinationTxHash: 'dest_hash_a'
    })
    const unrelatedReceive = tx({
      id: 'wasm_unrelated',
      txHash: 'different_hash',
      type: 'receive',
      amount: '1.5',
      fromType: 'shielded'
    })
    const hashes = localTxHashSet([withdrawTx])
    expect(isDuplicateWasmRow(unrelatedReceive, hashes)).toBe(false)
  })

  test('withdraw without destinationTxHash does not suppress any receive', () => {
    const withdrawTx = tx({
      id: 'tx_withdraw_1',
      txHash: 'near_hash',
      type: 'withdraw'
    })
    const wasmReceive = tx({
      id: 'wasm_some_hash',
      txHash: 'some_hash',
      type: 'receive',
      fromType: 'shielded'
    })
    const hashes = localTxHashSet([withdrawTx])
    expect(isDuplicateWasmRow(wasmReceive, hashes)).toBe(false)
  })
})

test.describe('Withdraw monitor continuation', () => {
  test('withdraw and claim use relay_confirmed as intermediate status', () => {
    expect(getCrossChainCompletionStatus('withdraw')).toBe('relay_confirmed')
    expect(getCrossChainCompletionStatus('claim')).toBe('relay_confirmed')
  })

  test('supply and swap are final on relay success', () => {
    expect(getCrossChainCompletionStatus('supply')).toBe('success')
    expect(getCrossChainCompletionStatus('swap', { destinationChain: 'near' })).toBe('success')
    expect(getCrossChainCompletionStatus('swap', { destinationChain: 'zec' })).toBe(
      'relay_confirmed'
    )
    expect(isZcashDestination({ destinationAsset: 'nep141:zec.omft.near' })).toBe(true)
  })

  test('ZEC deposited into Confidential is final on relay success without Zcash confirmations', () => {
    const route = { destinationAsset: 'nep141:zec.omft.near', destinationChain: 'zcash' }
    expect(
      getCrossChainCompletionStatus('swap', { ...route, recipientType: 'CONFIDENTIAL_INTENTS' })
    ).toBe('success')
    expect(
      getCrossChainCompletionStatus('swap', { ...route, recipientType: 'DESTINATION_CHAIN' })
    ).toBe('relay_confirmed')
  })

  test('Intents owns the final status of supply and swap origin transactions', () => {
    expect(isIntentsSettledTransaction('supply')).toBe(true)
    expect(isIntentsSettledTransaction('swap')).toBe(true)
    expect(isIntentsSettledTransaction('send')).toBe(false)
    expect(isIntentsSettledTransaction('withdraw')).toBe(false)
  })

  test('pending withdraw and claim records recover their relay monitor', () => {
    expect(
      needsRelayStatusRecovery(
        tx({ type: 'withdraw', status: 'pending', depositAddress: 'deposit-1' })
      )
    ).toBe(true)
    expect(
      needsRelayStatusRecovery(
        tx({ type: 'claim', status: 'relay_confirmed', depositAddress: 'deposit-2' })
      )
    ).toBe(true)
    expect(
      needsRelayStatusRecovery(
        tx({
          type: 'swap',
          status: 'pending',
          depositAddress: 'deposit-3',
          quoteBinding: { provider: 'near-intents', quoteHandle: 'quote-1' }
        })
      )
    ).toBe(true)
    expect(
      needsRelayStatusRecovery(
        tx({
          type: 'swap',
          status: 'pending',
          depositAddress: 'deposit-3',
          quoteBinding: { provider: 'rhea-cross-chain-dex', quoteHandle: 'quote-1' }
        })
      )
    ).toBe(false)
  })

  test('terminal or destination-bound records do not recover a relay monitor', () => {
    expect(
      needsRelayStatusRecovery(
        tx({ type: 'withdraw', status: 'success', depositAddress: 'deposit-1' })
      )
    ).toBe(false)
    expect(
      needsRelayStatusRecovery(
        tx({
          type: 'withdraw',
          status: 'relay_confirmed',
          depositAddress: 'deposit-1',
          destinationTxHash: 'destination'
        })
      )
    ).toBe(false)
    expect(
      needsRelayStatusRecovery(tx({ type: 'send', status: 'pending', depositAddress: 'deposit-1' }))
    ).toBe(false)
  })
})

async function setupTransactionMonitors(context) {
  const account = { id: 'account', addresses: EMPTY_ACCOUNT_ADDRESSES }
  const wallet = { id: 'wallet', accounts: [account] }
  const scope = { walletId: wallet.id, accountId: account.id, accountKey: 'mainnet_wallet_account' }
  const storage = { wallet_state: { state: { currentNetwork: 'mainnet', wallets: [wallet] } } }
  const originalChrome = globalThis.chrome
  const originalDatabase = globalThis.indexedDB
  if (!navigator.locks) context.after(installWebLocksStub())
  globalThis.location = new URL('chrome-extension://test/index.html')
  context.after(() => {
    delete globalThis.location
    globalThis.chrome = originalChrome
    globalThis.indexedDB = originalDatabase
  })
  globalThis.chrome = {
    storage: {
      local: { get: async () => storage, set: async values => Object.assign(storage, values) },
      onChanged: { addListener() {} }
    },
    alarms: { create() {}, clear() {} },
    runtime: { sendMessage: async () => {} }
  }
  const records = new Map()
  function request(result) {
    const pending = { result }
    queueMicrotask(() => pending.onsuccess())
    return pending
  }
  globalThis.indexedDB = {
    open: () =>
      request({
        close() {},
        transaction: () => ({
          objectStore: () => ({ get: () => request([...records.values()]) })
        })
      })
  }
  const { closeConnection } = await import('../../../src/lib/indexed-db.ts')
  context.after(closeConnection)
  const { transactionRecorder } =
    await import('../../../src/background/transactions/transaction-recorder.ts')
  context.mock.method(transactionRecorder, 'updateTransaction', async (key, id, changes) => {
    assert.equal(key, scope.accountKey)
    Object.assign(records.get(id), changes)
  })
  return { scope, records }
}

test('relay monitoring hands off native destinations, settles terminal orders, and retires stale orders', async context => {
  const { scope, records } = await setupTransactionMonitors(context)
  const { TransactionMonitor } =
    await import('../../../src/background/transactions/transaction-monitor.ts')
  const { zcashTxMonitor } =
    await import('../../../src/background/chains/zcash/zcash-tx-monitor.ts')
  const { OneClickStatusClient } =
    await import('../../../src/services/clients/near-intents/one-click/status-client.ts')
  const destinations = []
  context.mock.method(zcashTxMonitor, 'addTransaction', async entry =>
    destinations.push(entry.txHash)
  )
  let response = { status: 'SUCCESS' }
  context.mock.method(OneClickStatusClient.prototype, 'query', async () => response)
  const monitor = new TransactionMonitor()
  async function register(type, destinationChain) {
    const id = `${type}-${destinationChain}`
    const depositAddress = `deposit-${id}`
    const record = tx({
      id,
      type,
      quoteBinding: { oneClickOrder: { depositAddress, viewer: {} } }
    })
    records.set(id, record)
    await monitor.addTransaction({
      ...scope,
      transactionId: id,
      depositAddress,
      tokenInSymbol: 'NEAR',
      tokenOutSymbol: destinationChain.toUpperCase(),
      amountIn: '1',
      amountOut: '1',
      destinationChain
    })
    return record
  }
  const record = await register('swap', 'zec')
  await monitor.recheckNow()
  expect(record.status).toBe('relay_confirmed')
  expect(record.destinationTxHash).toBeUndefined()
  expect(destinations).toEqual([])
  expect(await monitor.getProgress(scope.accountKey)).toHaveLength(1)

  response = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: 'payout' }] } }
  await monitor.recheckNow()
  expect(record).toMatchObject({ status: 'relay_confirmed', destinationTxHash: 'payout' })
  expect(destinations).toEqual(['payout'])
  expect(await monitor.getProgress(scope.accountKey)).toEqual([])

  const outbound = await register('swap', 'eth')
  const supply = await register('supply', 'zec')
  await monitor.recheckNow()
  for (const settled of [outbound, supply]) {
    expect(settled.status).toBe('success')
    expect(settled.destinationTxHash).toBeUndefined()
  }
  expect(destinations).toEqual(['payout'])
  expect(await monitor.getProgress(scope.accountKey)).toEqual([])

  response = { status: 'FAILED' }
  const failed = await register('swap', 'near')
  await monitor.recheckNow()
  expect(failed.status).toBe('failed')
  expect(await monitor.getProgress(scope.accountKey)).toEqual([])

  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const stale = await register('swap', 'btc')
  response = { status: 'PROCESSING' }
  context.mock.timers.setTime(2_000)
  await monitor.recheckNow()
  context.mock.timers.setTime(2_000 + INTENTS_PROGRESS_STALE_MS - 1)
  await monitor.recheckNow()
  expect(await monitor.getProgress(scope.accountKey)).toMatchObject([
    { transactionId: stale.id, status: 'PROCESSING' }
  ])
  context.mock.timers.setTime(2_000 + INTENTS_PROGRESS_STALE_MS)
  await monitor.recheckNow()
  expect(await monitor.getProgress(scope.accountKey)).toEqual([])
  expect(stale.status).toBe('pending')
})

test('restored Zcash monitors advance withdrawals but leave Intents origins pending', async context => {
  const { scope, records } = await setupTransactionMonitors(context)
  const { getTrustedChainAdapter } = await import('../../../src/background/chains/index.ts')
  const { ZcashTxMonitor } =
    await import('../../../src/background/chains/zcash/zcash-tx-monitor.ts')
  const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')
  context.mock.method(syncScheduler, 'runTransactionSettlement', async () => 'completed')
  const { monitor } = getTrustedChainAdapter({ family: 'zcash', capability: 'monitor' })
  const observed = []
  context.mock.method(monitor, 'getStatus', async (_rpc, hash) => {
    observed.push(hash)
    return { status: 'confirmed', confirmations: 1, tip: 100 }
  })
  const withdrawal = tx({
    id: 'withdrawal',
    type: 'withdraw',
    status: 'relay_confirmed',
    destinationTxHash: 'payout'
  })
  records.set(withdrawal.id, withdrawal)
  for (const type of ['supply', 'swap']) {
    records.set(type, tx({ id: type, type, txHash: `${type}-origin`, timestamp: Date.now() }))
  }
  const { recovery } = getTrustedChainAdapter({
    family: 'zcash',
    capability: 'recovery',
    scope: new ZcashTxMonitor()
  })
  await recovery.restoreStuckWithdrawals([scope])
  await new ZcashTxMonitor().recheckNow()
  expect(observed.sort()).toEqual(['payout', 'supply-origin', 'swap-origin'])
  expect(withdrawal).toMatchObject({
    status: 'confirming',
    confirmations: 1,
    requiredConfirmations: 3
  })
  expect(records.get('supply').status).toBe('pending')
  expect(records.get('swap').status).toBe('pending')
})
