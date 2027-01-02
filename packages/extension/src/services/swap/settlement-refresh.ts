import type { TransactionResultData } from '@/core/transactions/transaction-result'
import type { Network, Transaction } from '@/types'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { findSwapTransaction, getSwapResultProgress } from '@/core/swap/swap-progress'

export async function refreshSwapResult(
  signal: AbortSignal,
  options: {
    accountKey: string
    network: Network
    legacy: boolean
    rhea: boolean
    interval: number
    current: () => Extract<TransactionResultData, { type: 'swap' }> | undefined
    read: (accountKey: string) => Promise<Transaction[]>
    publish: (transaction: Transaction) => void
    send: (message: {
      type: string
      accountKey?: string
    }) => Promise<{ rheaPending?: boolean } | undefined>
  }
) {
  const { accountKey, network, legacy, rhea, interval, current, read, publish, send } = options
  const readRecord = async () => {
    const records = await read(accountKey)
    const data = current()
    if (signal.aborted || !data) return true
    const found = findSwapTransaction(data, network, records)
    if (!found) return false
    publish(found)
    return getSwapResultProgress(data, network, null, found).terminal
  }
  while (!signal.aborted) {
    try {
      if (!current() || (legacy && (await readRecord()))) return
      if (signal.aborted) return
      const response = await send(
        legacy || rhea
          ? { type: 'RECHECK_PENDING_TRANSACTIONS', accountKey }
          : { type: 'RECHECK_FAST_PENDING_TRANSACTIONS' }
      )
      if (signal.aborted || !current()) return
      if (legacy ? await readRecord() : rhea && response?.rheaPending === false) return
    } catch {
      if (signal.aborted) return
    }
    await waitForDelayOrAbort(interval, signal)
  }
}
