import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { mapWasmAccountBalanceToZcashBalance } from '../../../src/core/wallet/balance-summary.ts'
import { buildAccountKey } from '../../../src/core/wallet/account-scope.ts'
import {
  getShieldableTransparentBalance,
  getShieldInputAmountFromHistory,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '../../../src/core/zcash/shielding.ts'
import {
  getZcashTransparentToShieldMoveAmountError,
  resolveZcashTransparentShieldFundingBalance
} from '../../../src/services/send/zcash-send-validation.ts'

const describe = it.describe

const walletId = 'wallet-1'
const accountId = 'account-1'
const accountKey = buildAccountKey('mainnet', walletId, accountId)
const transactionId = 'shield-1'

async function shieldingRuntime(context, shieldable) {
  const replace = (target, key, value) => {
    const original = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    context.after(() => {
      if (original) Object.defineProperty(target, key, original)
      else delete target[key]
    })
  }
  const messages = []
  const storage = { get: async () => ({}) }
  replace(globalThis, '__ENABLED_CHAIN_FEATURE_FLAGS__', ['chain.zcash'])
  replace(globalThis, '__MULTICHAIN_CONFORMANCE_RPC_ENABLED__', false)
  replace(globalThis, 'location', {
    href: 'chrome-extension://test/index.html',
    pathname: '/index.html'
  })
  replace(globalThis, 'chrome', {
    storage: { local: storage, session: storage, onChanged: { addListener() {} } },
    runtime: {
      id: 'test',
      getURL: path => `chrome-extension://test${path}`,
      async sendMessage(message) {
        if (message.type !== 'APPEND_DIAGNOSTIC_LOG') messages.push(message)
      }
    }
  })
  replace(navigator, 'locks', { request: async (_name, operation) => operation() })

  const { handleBackgroundZcashTx } =
    await import('../../../src/background/chains/zcash/background-zcash-tx.ts')
  const { backgroundZcashWalletRuntime: runtime } =
    await import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
  const { transactionRecorder } =
    await import('../../../src/background/transactions/transaction-recorder.ts')
  const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
  const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')

  const wallet = { keySource: 'software' }
  const account = {
    derivationIndex: 0,
    addresses: { shielded: 'zs-test', transparent: 't-test' },
    networkSelections: { mainnet: ['zcash'] }
  }
  const core = {
    syncSessionSetup: async () => {},
    getBalance: async () => ({ transparent: '0.01', shieldable }),
    shieldFunds: context.mock.fn(async () => {
      throw new Error('Failed to propose shielding: InsufficientFunds')
    })
  }
  const { mock } = context
  mock.method(runtime, 'getWalletCore', async () => core)
  mock.method(useWalletStore, 'getState', () => ({
    currentWalletId: walletId,
    currentAccountId: accountId,
    currentNetwork: 'mainnet',
    getAccount: () => account,
    getWallet: () => wallet
  }))
  mock.method(syncScheduler, 'pauseForTx', () => {})
  mock.method(syncScheduler, 'resumeAfterTx', () => {})
  mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)
  return { core, messages, wallet, runtime, transactionRecorder, handleBackgroundZcashTx }
}

async function approvedShieldRuntime(context, shieldable) {
  const { core, messages, wallet, runtime, transactionRecorder } = await shieldingRuntime(
    context,
    shieldable
  )
  const { DAppHandler } = await import('../../../src/background/dapp/dapp-handler.ts')
  const { useAccountDataStore } = await import('../../../src/store/account-data-store.ts')
  const handler = new DAppHandler()
  const { mock } = context
  mock.method(handler, 'waitForReady', async () => {})
  mock.method(handler, 'syncFirstPartyAccounts', async () => {})
  mock.method(handler, 'ensurePermission', async () => ({ walletId, accountId, wallet }))
  mock.method(handler, 'ensureApprovedAccountContext', async () => {})
  mock.method(runtime, 'prepareDAppAccount', async () => {})
  mock.method(useAccountDataStore, 'getState', () => ({
    getBalance: () => ({ transparent: '0.01', shieldable: '0.01' })
  }))
  mock.method(handler, 'requestUserApprovalWithId', async (_origin, _action, review) => {
    assert.equal(review.amount, '0.01')
    return {
      requestId: 'shield-request',
      approved: true,
      walletId,
      accountId,
      feeQuoteId: 'reviewed-fee',
      feeTier: 'standard',
      marginalFeeZats: 5000,
      feeZats: 10000
    }
  })
  core.estimateShieldFee = mock.fn(async () => ({
    feeQuote: { id: 'reviewed-fee' },
    feeZats: '10000'
  }))
  const submit = () =>
    handler.handleRequest({ method: 'zcash_shieldFunds', origin: 'https://connected.example' })
  return { core, messages, transactionRecorder, submit }
}

describe('Shielding regressions', () => {
  it('records and monitors the approved account and actual shield amount after dApp broadcast', async context => {
    const { core, messages, transactionRecorder, submit } = await approvedShieldRuntime(
      context,
      '0.01'
    )
    const { zcashTxMonitor } =
      await import('../../../src/background/chains/zcash/zcash-tx-monitor.ts')
    const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')
    const { mock } = context
    const txHash = 'ab'.repeat(32)
    const amount = '0.0035'
    core.shieldFunds = mock.fn(async () => ({ txid: txHash, amount }))
    core.getLatestBlock = async () => 1000
    mock.method(syncScheduler, 'runTransactionCatchUp', async () => 'completed')
    const record = mock.method(transactionRecorder, 'addTransaction', async () => ({
      id: transactionId
    }))
    const update = mock.method(transactionRecorder, 'updateTransaction', async () => {})
    const monitor = mock.method(zcashTxMonitor, 'addTransaction', async () => {})

    assert.equal(await submit(), txHash)
    const [pending] = record.mock.calls[0].arguments
    assert.equal(pending.accountKey, accountKey)
    assert.equal(pending.transaction.type, 'shield')
    assert.equal(pending.transaction.status, 'pending')
    assert.partialDeepStrictEqual(update.mock.calls[0].arguments, [
      accountKey,
      transactionId,
      { txHash, amount }
    ])
    assert.partialDeepStrictEqual(monitor.mock.calls[0].arguments[0], {
      accountKey,
      walletId,
      accountId,
      transactionId,
      txHash,
      amount,
      type: 'shield'
    })
    assert.deepEqual(messages, [
      { type: 'DAPP_TX_RESULT', requestId: 'shield-request', success: true, txHash }
    ])
  })

  it('excludes pending transparent funds from the shield amount', () => {
    const balance = mapWasmAccountBalanceToZcashBalance({
      unshielded_balance: 328_475,
      unshielded_pending_balance: 152_925,
      unshielded_total_balance: 481_400
    })

    assert.equal(balance.transparent, '0.004814')
    assert.equal(balance.pending?.transparent, '0.00152925')
    assert.equal(balance.shieldable, '0.00328475')
    assert.equal(getShieldableTransparentBalance(balance), '0.00328475')
  })

  it('does not offer shielding when all transparent funds are pending', () => {
    const balance = mapWasmAccountBalanceToZcashBalance({
      unshielded_balance: 0,
      unshielded_pending_balance: 144_300,
      unshielded_total_balance: 144_300
    })

    assert.equal(balance.transparent, '0.001443')
    assert.equal(balance.shieldable, '0')
    assert.equal(
      hasEnoughTransparentBalanceToShield(getShieldableTransparentBalance(balance)),
      false
    )
    assert.equal(resolveZcashTransparentShieldFundingBalance(balance).available, '0')
  })

  it('uses the inputs selected by the broadcast shield transaction', () => {
    const txidBytes = Array.from({ length: 32 }, (_, index) => index)
    const txid = [...txidBytes]
      .reverse()
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('')

    assert.equal(
      getShieldInputAmountFromHistory(
        [
          {
            txid: txidBytes,
            kind: 'shield',
            amount_zatoshis: 330_000,
            fee_zatoshis: 20_000,
            mined_height: null,
            status: 'pending',
            timestamp: null,
            memo: null
          }
        ],
        txid
      ),
      '0.0035'
    )
  })

  it('accepts exactly 100,000 zatoshis and rejects one zatoshi less', () => {
    assert.equal(hasEnoughTransparentBalanceToShield('0.00099999'), false)
    assert.equal(hasEnoughTransparentBalanceToShield('0.001'), true)
  })

  it('rejects an approved dApp shield when refreshed shieldable funds fall below the minimum', async context => {
    const { core, messages, submit } = await approvedShieldRuntime(context, '0.00099999')

    await assert.rejects(submit(), { message: MIN_SHIELDING_BALANCE_MESSAGE })
    assert.equal(core.estimateShieldFee.mock.callCount(), 0)
    assert.equal(core.shieldFunds.mock.callCount(), 0)
    assert.deepEqual(messages, [
      {
        type: 'DAPP_TX_RESULT',
        requestId: 'shield-request',
        success: false,
        error: MIN_SHIELDING_BALANCE_MESSAGE
      }
    ])
  })

  for (const { name, shieldable, attempts } of [
    {
      name: 'blocks background shielding below the minimum',
      shieldable: '0.00099999',
      attempts: 0
    },
    {
      name: 'reports a shield build failure without a confirmation update',
      shieldable: '0.001',
      attempts: 1
    }
  ]) {
    it(name, async context => {
      const { core, messages, runtime, transactionRecorder, handleBackgroundZcashTx } =
        await shieldingRuntime(context, shieldable)
      const { credentialLifecycle } =
        await import('../../../src/background/wallet/credential-lifecycle.ts')
      const { credentialSession } =
        await import('../../../src/background/wallet/credential-session.ts')
      const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
      const { mock } = context
      mock.method(useWalletStore.persist, 'rehydrate', async () => {})
      mock.method(useWalletStore.persist, 'hasHydrated', () => true)
      mock.method(credentialLifecycle, 'assertActiveAccountSupportsChain', async () => {})
      mock.method(credentialSession, 'hasUnlockSession', async () => true)
      mock.method(runtime, 'initialize', async () => {})
      mock.method(runtime, 'getSessionPassword', () => 'test-session')
      mock.method(runtime, 'isLocked', () => false)
      mock.method(runtime, 'ensureWalletCoreAccount', async () => {})
      mock.method(runtime, 'waitForAccountReady', async () => {})
      const record = { status: 'pending', txHash: '' }
      mock.method(transactionRecorder, 'requirePendingTransaction', async () => record)
      mock.method(transactionRecorder, 'replayBackgroundCompletion', async () => false)
      mock.method(transactionRecorder, 'updateTransaction', async (key, id, update) => {
        assert.equal(key, accountKey)
        assert.equal(id, transactionId)
        Object.assign(record, update)
      })

      await handleBackgroundZcashTx({
        action: 'shield',
        walletId,
        accountId,
        accountKey,
        transactionId
      })

      assert.equal(core.shieldFunds.mock.callCount(), attempts)
      assert.equal(record.status, 'failed')
      assert.equal(record.txHash, '')
      assert.deepEqual(messages, [
        {
          type: 'ZCASH_TX_COMPLETED',
          accountKey,
          transactionId,
          error: MIN_SHIELDING_BALANCE_MESSAGE
        }
      ])
    })
  }

  it('caps transparent move validation at shieldable confirmed funds', () => {
    const balance = mapWasmAccountBalanceToZcashBalance({
      unshielded_balance: 20_000_000,
      unshielded_shieldable_balance: 8_000_000,
      unshielded_total_balance: 20_000_000
    })

    assert.equal(resolveZcashTransparentShieldFundingBalance(balance).available, '0.08')
    assert.equal(
      getZcashTransparentToShieldMoveAmountError('0.09', balance),
      'Insufficient ZEC balance'
    )
  })

  it('rejects transparent-to-shield move amounts below the shielding threshold', () => {
    const balance = mapWasmAccountBalanceToZcashBalance({
      unshielded_balance: 500_000,
      unshielded_shieldable_balance: 500_000,
      unshielded_total_balance: 500_000
    })

    assert.equal(
      getZcashTransparentToShieldMoveAmountError('0.0005', balance),
      MIN_SHIELDING_BALANCE_MESSAGE
    )
  })
})
