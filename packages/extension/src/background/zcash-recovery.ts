import { WALLET_CONFIG } from '@/config/wallet'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { isValidZcashBirthdayHeight } from '@/core/wallet/birthday-height'
import { fetchZcashChainTip } from '@/infrastructure/chains/zcash/zcash-chain-tip'
import { getNetworkConfig } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { syncScheduler } from './sync-scheduler'
import { backgroundZcashWalletRuntime as runtime } from './zcash-wallet-runtime'

type RecoveryScope = {
  network: Network
  walletId: string
  accountId: string
  isCurrent: () => boolean
  assertCurrent: () => Promise<void>
}

const activeRecoveries = new Set<string>()

async function withWalletRecovery<Result>(scope: RecoveryScope, recover: () => Promise<Result>) {
  await scope.assertCurrent()
  const key = JSON.stringify([scope.network, scope.walletId])
  if (activeRecoveries.has(key)) throw new Error('Zcash recovery is already running.')
  activeRecoveries.add(key)
  try {
    return await recover()
  } finally {
    activeRecoveries.delete(key)
  }
}

async function refreshProjection(scope: RecoveryScope) {
  await syncScheduler.runRecoveryStep(scope.walletId, async signal => {
    await scope.assertCurrent()
    signal.throwIfAborted()
    const options = {
      localOnly: true,
      canApply: () => !signal.aborted && scope.isCurrent(),
      signal
    }
    await runtime.refreshBalances(scope.walletId, true, options)
    await runtime.refreshTransactionHistoryFromWasm(scope.walletId, scope.accountId, options)
    signal.throwIfAborted()
    await scope.assertCurrent()
  })
}

export function requestZcashRangeRecovery(scope: RecoveryScope, start: number, end: number) {
  return withWalletRecovery(scope, async () => {
    const endExclusive = end + 1
    if (
      !isValidZcashBirthdayHeight(start) ||
      !isValidZcashBirthdayHeight(end) ||
      !isValidZcashBirthdayHeight(endExclusive) ||
      start > end
    ) {
      throw new Error('Enter a valid block range.')
    }
    const accounts = useWalletStore.getState().getWallet(scope.walletId)?.accounts ?? []
    const birthdays = accounts
      .filter(account => isAccountNetworkEnabled(account, scope.network, 'zcash'))
      .map(account => account.birthdayHeight)
      .filter(isValidZcashBirthdayHeight)
    if (!birthdays.length || start < Math.min(...birthdays)) {
      throw new Error('Start block is below the wallet birthday or the birthday is unavailable.')
    }
    const tip = await fetchZcashChainTip(scope.network, getNetworkConfig(scope.network)).catch(
      () => {
        throw new Error('Could not check the Zcash chain tip. Try again.')
      }
    )
    await scope.assertCurrent()
    if (!isValidZcashBirthdayHeight(tip) || end > tip) {
      throw new Error('End block is above the available Zcash chain tip.')
    }
    let nextHeight = start
    while (nextHeight < endExclusive) {
      const nextEnd = Math.min(
        nextHeight + WALLET_CONFIG.SYNC.RECOVERY_RANGE_BATCH_SIZE,
        endExclusive
      )
      try {
        await syncScheduler.runRecoveryStep(scope.walletId, signal =>
          runtime.recoverAtCheckpoint(
            scope.walletId,
            scope.accountId,
            { startHeight: nextHeight, endExclusive: nextEnd },
            scope.assertCurrent,
            signal
          )
        )
        nextHeight = nextEnd
      } catch (error) {
        await scope.assertCurrent()
        if (nextHeight === start) throw error
        break
      }
    }
    await refreshProjection(scope)
    return { checkedThrough: nextHeight - 1 }
  })
}
