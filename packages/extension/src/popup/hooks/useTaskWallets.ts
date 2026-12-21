import { useCallback, useEffect, useRef, useState } from 'react'
import type { TaskWalletsOverview } from '@/core/services/task-funding/task-wallets'
import { taskFeaturesEnabled } from '@/core/services/task-funding/task-features'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { taskFundingClient } from '@/popup/services/task-funding-client'

// Task addresses hold Shield funds, which exist only on Mainnet.
export const taskWalletsEnabled = taskFeaturesEnabled && DEFAULT_NETWORK === 'mainnet'

/**
 * Reads where Shield-funded money sits in task addresses and keeps it current. With `advance`,
 * each poll also moves live tasks forward, as the Task Funding page does.
 */
export function useTaskWallets(
  options: Readonly<{ enabled: boolean; pollMs: number; advance?: boolean; scopeKey?: string }>
) {
  const [overview, setOverview] = useState<TaskWalletsOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)
  const { enabled, pollMs, advance = false, scopeKey } = options

  const refresh = useCallback(async () => {
    const current = ++request.current
    try {
      if (advance) await taskFundingClient.tick()
      const next = await taskFundingClient.wallets()
      if (current !== request.current) return
      setOverview(next)
      setError(null)
    } catch (cause) {
      if (current !== request.current) return
      setError(cause instanceof Error ? cause.message : 'Unable to load task addresses')
    }
  }, [advance])

  useEffect(() => {
    setOverview(null)
    setError(null)
    if (!enabled) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), pollMs)
    return () => {
      ++request.current
      window.clearInterval(timer)
    }
  }, [enabled, pollMs, refresh, scopeKey])

  return { overview, error, refresh }
}
