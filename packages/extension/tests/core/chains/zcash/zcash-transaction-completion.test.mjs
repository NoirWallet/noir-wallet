import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requireAccountTransfer } from '../../../../src/services/chains/index.ts'
import { getZcashChainId } from '../../../../src/core/chains/registry/index.ts'
import { resolveProductionChains } from '../../../../src/services/account/account-networks-client.ts'
import { waitForZcashTxCompleted } from '../../../../src/services/chains/zcash/zcash-transaction-completion.ts'
import { TimeoutError } from '../../../../src/lib/async-utils.ts'
import {
  TRANSFER_SYNC_REQUIRED_MESSAGE,
  ZCASH_FEE_QUOTE_EXPIRED,
  ZCASH_SYNC_REQUIRED,
  ZcashFeeQuoteExpiredError
} from '../../../../src/core/zcash/transfer-result.ts'

test('a refreshed selection cannot dispatch a Zcash send for a stale account', async context => {
  const previousChrome = globalThis.chrome
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  const messages = []
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
  globalThis.chrome = { runtime: { sendMessage: async message => messages.push(message.type) } }
  context.after(() => {
    globalThis.chrome = previousChrome
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  })
  const initial = {
    currentNetwork: 'mainnet',
    currentWalletId: 'wallet:1',
    currentAccountId: 'account:1'
  }
  const chainId = getZcashChainId(initial.currentNetwork)
  const transaction = requireAccountTransfer('zcash', chainId, {
    active: true,
    walletId: initial.currentWalletId,
    accountId: initial.currentAccountId,
    accountIndex: 0,
    walletSource: { kind: 'software' },
    networks: [{ chain: resolveProductionChains().resolve(chainId), addresses: [] }]
  })
  for (const change of [
    { currentWalletId: null, currentAccountId: null },
    { currentAccountId: 'account:2' },
    { currentNetwork: 'testnet' }
  ]) {
    let selection = initial
    const transfer = transaction.buildTransaction(
      {
        to: 't1recipient',
        from: 't1sender',
        fromType: 'transparent',
        amount: '1',
        fee: '0.0001'
      },
      {
        ...initial,
        readSelection: () => selection,
        refreshSelection: async () => {
          selection = { ...initial, ...change }
        }
      }
    )
    const outcome = await transaction.sendTransaction(transfer)
    assert.deepEqual(outcome, {
      step: 'failed',
      error:
        change.currentWalletId === null
          ? 'No active account selected'
          : 'Account changed. Review again.'
    })
    assert.deepEqual(messages, [])
  }
})

test('transaction dispatch handles rejection, scope, final completion, and cleanup', async t => {
  const listeners = new Set()
  const previousChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: {
      id: 'synthetic',
      onMessage: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener)
      }
    }
  }
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  const sender = { id: 'synthetic', url: 'chrome-extension://synthetic/service-worker-loader.js' }
  const complete = (overrides = {}, source = sender) => {
    for (const listener of listeners)
      listener(
        {
          type: 'ZCASH_TX_COMPLETED',
          accountKey: 'account',
          transactionId: 'operation',
          ...overrides
        },
        source
      )
  }
  const wait = dispatch => waitForZcashTxCompleted('account', 'operation', 1000, dispatch)

  await t.test('resolved backend error rejects immediately and removes listeners', async () => {
    await assert.rejects(
      wait(async () => ({ error: 'Wallet network initialization failed' })),
      /Wallet network initialization failed/
    )
    assert.equal(listeners.size, 0)
  })
  await t.test('synchronous dispatcher failure is handled', async () => {
    await assert.rejects(
      wait(() => {
        throw new Error('channel closed')
      }),
      /channel closed/
    )
    assert.equal(listeners.size, 0)
  })
  await t.test(
    'ACK does not complete and unrelated messages cannot satisfy the request',
    async () => {
      let settled = false
      const pending = wait(async () => ({ success: true })).then(value => {
        settled = true
        return value
      })
      await Promise.resolve()
      complete({ txHash: 'wrong', transactionId: 'other' })
      complete({ txHash: 'wrong' }, { id: 'foreign', url: sender.url })
      await Promise.resolve()
      assert.equal(settled, false)
      complete({ txHash: 'original-hash' })
      assert.deepEqual(await pending, { txHash: 'original-hash' })
      assert.equal(listeners.size, 0)
    }
  )
  await t.test('an unknown outcome stays distinguishable from a definitive failure', async () => {
    for (const errorCode of [ZCASH_SYNC_REQUIRED, ZCASH_FEE_QUOTE_EXPIRED]) {
      const pending = wait(async () => ({ success: true }))
      complete({ error: 'Submission pending', errorCode, completionPending: true })
      await assert.rejects(pending, TimeoutError)
      assert.equal(listeners.size, 0)
    }
  })
  await t.test('returns typed fee expiry and preserves a broadcast hash', async () => {
    const error = new ZcashFeeQuoteExpiredError()
    const message = { error: error.message, errorCode: error.code }
    const rejected = wait(async () => ({ success: true }))
    complete(message)
    await assert.rejects(rejected, { code: ZCASH_FEE_QUOTE_EXPIRED, message: error.message })

    const broadcast = wait(async () => ({ success: true }))
    complete({ ...message, txHash: 'original-hash' })
    assert.deepEqual(await broadcast, { txHash: 'original-hash' })
    assert.equal(listeners.size, 0)
  })
  await t.test('only a coded Background completion requests a sync retry', async () => {
    for (const errorCode of [undefined, ZCASH_SYNC_REQUIRED]) {
      const pending = wait(async () => ({ success: true }))
      complete({ error: TRANSFER_SYNC_REQUIRED_MESSAGE, errorCode })
      await assert.rejects(
        pending,
        error => error.message === TRANSFER_SYNC_REQUIRED_MESSAGE && error.code === errorCode
      )
      assert.equal(listeners.size, 0)
    }
  })
})
