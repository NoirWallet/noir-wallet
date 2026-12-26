import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const describe = it.describe

const backgroundSource = readFileSync(
  new URL('../../../src/background/chains/zcash/background-zcash-tx.ts', import.meta.url),
  'utf-8'
)
const monitorSource = readFileSync(
  new URL('../../../src/background/transactions/transaction-monitor.ts', import.meta.url),
  'utf-8'
)
const resultPageSource = [
  '../../../src/popup/pages/transactions/result/page.tsx',
  '../../../src/popup/pages/transactions/result/page-shell.tsx',
  '../../../src/popup/pages/transactions/result/hooks/use-scope.ts',
  '../../../src/popup/pages/transactions/result/hooks/use-zcash-sync.ts',
  '../../../src/popup/pages/transactions/result/hooks/use-swap-sync.ts',
  '../../../src/popup/pages/transactions/result/hooks/use-actions.tsx',
  '../../../src/popup/pages/transactions/result/utils/scope.ts',
  '../../../src/popup/pages/transactions/result/utils/zcash.ts',
  '../../../src/popup/pages/transactions/result/utils/swap.ts',
  '../../../src/popup/pages/transactions/result/utils/navigation.ts',
  '../../../src/popup/pages/transactions/result/components/zcash-result.tsx',
  '../../../src/popup/pages/transactions/result/components/swap-result.tsx'
]
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf-8'))
  .join('\n')
const transactionDetailSource = readFileSync(
  new URL(
    '../../../src/popup/components/transaction/MultichainActivityDetail.tsx',
    import.meta.url
  ),
  'utf-8'
)
const zcashMonitorSource = readFileSync(
  new URL('../../../src/background/chains/zcash/zcash-tx-monitor.ts', import.meta.url),
  'utf-8'
)
const txSyncSource = readFileSync(
  new URL('../../../src/background/transactions/tx-sync.ts', import.meta.url),
  'utf-8'
)
const resultStoreSource = readFileSync(
  new URL('../../../src/store/transaction-result-store.ts', import.meta.url),
  'utf-8'
)
const swapSource = [
  '../../../src/popup/pages/swap/swap-page.tsx',
  '../../../src/popup/pages/swap/hooks/use-public-incognito-swap.ts',
  '../../../src/popup/pages/swap/components/swap-token-picker-host.tsx'
]
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf-8'))
  .join('\n')
const swapSubmitSource = readFileSync(
  new URL('../../../src/popup/pages/swap/hooks/use-swap-submit.ts', import.meta.url),
  'utf-8'
)
const swapReviewSource = readFileSync(
  new URL('../../../src/popup/pages/swap/components/swap-review-view.tsx', import.meta.url),
  'utf-8'
)
const dappHandlerSource = readFileSync(
  new URL('../../../src/background/dapp/dapp-handler.ts', import.meta.url),
  'utf-8'
)

describe('Cross-chain transaction lifecycle regressions', () => {
  it('notifies the popup before a lightweight post-broadcast refresh', () => {
    const completionMessage = backgroundSource.indexOf('transactionRecorder.publishCompletion(')
    const backgroundRefresh = backgroundSource.indexOf(
      'void refreshAfterOnChainBroadcast',
      completionMessage
    )

    assert.notEqual(completionMessage, -1, 'broadcast completion message must exist')
    assert.notEqual(backgroundRefresh, -1, 'post-broadcast refresh must run asynchronously')
    assert.ok(
      completionMessage < backgroundRefresh,
      'the popup must be notified as soon as broadcast bookkeeping succeeds'
    )
    assert.ok(
      !backgroundSource
        .slice(completionMessage, backgroundRefresh)
        .includes('catchUpAfterOnChainTx'),
      'broadcast must not trigger full settlement before the tx is confirmed'
    )
    assert.match(
      txSyncSource,
      /refreshAfterOnChainBroadcast[\s\S]*?refreshBalances/,
      'the lightweight path must refresh the WASM pending balance'
    )
  })

  it('distinguishes broadcast from an on-chain confirmation', () => {
    assert.match(
      backgroundSource,
      /type:\s*'TRANSACTION_STATUS_UPDATED',[\s\S]*?status:\s*'pending'/,
      'the post-broadcast activity update must remain pending'
    )
    assert.match(
      zcashMonitorSource,
      /notifyFrontend\(tx, status, reason\)/,
      'the confirmation monitor must forward its resolved status'
    )
    assert.match(
      resultPageSource,
      /message\.status === 'success'/,
      'the result page must only show Confirmed for an explicit success status'
    )
  })

  it('keeps swap asset discovery scoped to the selected route', () => {
    assert.doesNotMatch(
      resultPageSource,
      /forceDiscovery:\s*true/,
      'Swap settlement must not use unrelated received-Token discovery'
    )
    assert.doesNotMatch(
      swapSource,
      /allowedAssetIds/,
      'source selection must not be limited to assets already mapped into the wallet portfolio'
    )
  })

  it('keeps signing details out of the swap summary', () => {
    assert.doesNotMatch(swapReviewSource, /Transaction details/)
    assert.doesNotMatch(swapReviewSource, /<span>\{signingActionLabel\}<\/span>/)
    assert.doesNotMatch(swapReviewSource, /signingNetworkFee/)
  })

  it('offers Speed Up directly when the confirmation monitor reports expiry', () => {
    assert.match(
      zcashMonitorSource,
      /const message:\s*TransactionStatusUpdatedMessage[\s\S]*?failureReason/,
      'the monitor must send a typed status event with its failure reason'
    )
    assert.match(
      resultPageSource,
      /isTransactionStatusUpdatedMessage\(message\)/,
      'the result page must validate transaction status events'
    )
    assert.match(
      resultPageSource,
      /getTransactionRecoveryAction\(resultTransaction\)/,
      'the result page must derive its action from the persisted transaction'
    )
    assert.match(
      transactionDetailSource,
      /getTransactionRecoveryAction\(scopedZcashRecord \?\? undefined\) === 'speed_up'/,
      'Activity detail must use the same recovery action selector'
    )
  })

  it('treats relay success as final for outbound supply and swap transactions', () => {
    assert.ok(
      monitorSource.includes('getCrossChainCompletionStatus(tx.type, {'),
      'background monitor must resolve finality from the transaction type and route'
    )
  })

  it('refreshes an open cross-chain result and cancels RHEA rechecks on cleanup', () => {
    assert.match(resultStoreSource, /depositAddress:\s*string/)
    assert.match(swapSubmitSource, /type:\s*'swap',[\s\S]*?depositAddress:\s*state\.depositAddress/)
    assert.match(resultPageSource, /setInterval\(refresh,\s*10_000\)/)
    assert.match(resultPageSource, /RHEA_STATUS_RECHECK_INTERVAL_MS = 15_000/)
    assert.match(resultPageSource, /if \(timer !== undefined\) clearTimeout\(timer\)/)
  })

  it('tracks Zcash destination confirmations to spendability and cancels on cleanup', () => {
    assert.match(resultPageSource, /pollingTransactionConfirmations\([\s\S]*?ZCASH_CONFIRMATIONS/)
    assert.match(resultPageSource, /controller\.abort\(\)/)
  })
})

describe('dApp shield history regressions', () => {
  it('records and monitors an approved shield transaction after broadcast', () => {
    const shieldHandler = dappHandlerSource.slice(
      dappHandlerSource.indexOf('private async shieldFunds'),
      dappHandlerSource.indexOf('private async getTransactionHistory')
    )

    assert.match(shieldHandler, /transactionRecorder\.addTransaction\([\s\S]*?type:\s*'shield'/)
    assert.match(shieldHandler, /zcashTxMonitor\.addTransaction\([\s\S]*?type:\s*'shield'/)
  })
})
