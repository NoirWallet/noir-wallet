import { useEffect, useState } from 'react'
import { loadHasTasks } from '@/popup/services/task-authorizations'
import { useWalletStore } from '@/store/wallet-store'

// Each account's last answer while the wallet stays open, so returning to Settings does not move
// its rows again. An account keeps every task it has had, so a remembered yes is never wrong.
const answers = new Map<string, boolean>()

/**
 * Whether the active account has had a task. The wallet shows its task settings only then, so
 * an account that never starts one sees none of them.
 */
export function useHasTasks(enabled: boolean): boolean {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const key = `${walletId}/${accountId}`
  const [, setAnswered] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let current = true
    loadHasTasks().then(
      hasTasks => {
        answers.set(key, hasTasks)
        if (current) setAnswered(count => count + 1)
      },
      // Without an answer the settings stay as they were; the next visit asks again.
      () => {}
    )
    return () => {
      current = false
    }
  }, [enabled, key])

  return enabled && answers.get(key) === true
}
