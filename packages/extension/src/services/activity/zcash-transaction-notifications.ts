import { useAccountDataStore } from '@/store/account-data-store'

export async function notifyPendingZcashTransactions(
  notify: (status: 'success' | 'failed', amount: string) => void
): Promise<void> {
  const { getCurrentAccountKey, getTransactions, reloadTransactions } =
    useAccountDataStore.getState()
  const accountKey = getCurrentAccountKey()
  if (!accountKey) return

  for (const transaction of getTransactions(accountKey)) {
    if (getCurrentAccountKey() !== accountKey) return
    const { id, status, notified } = transaction
    if (notified || (status !== 'success' && status !== 'failed')) continue
    const current = getTransactions(accountKey).find(candidate => candidate.id === id)
    if (!current || current.notified || current.status !== status) continue

    const response = await chrome.runtime
      .sendMessage({
        type: 'MARK_ZCASH_TRANSACTION_NOTIFIED',
        accountKey,
        transactionId: id,
        status
      })
      .catch(() => null)
    if (response?.success !== true) continue
    await reloadTransactions(accountKey)
    if (response.newlyNotified === true && getCurrentAccountKey() === accountKey) {
      notify(status, current.amount)
    }
  }
}
