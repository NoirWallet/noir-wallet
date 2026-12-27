import { useCallback, useEffect, useRef, useState } from 'react'
import type { GasStationApi } from '@/services/gas-station/api/endpoints'
import { useGasStationBalanceStore, selectGasStationBalance } from '@/store/gas-station-store'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'

const POLL_MS = 10_000

function balancePageVisible(): boolean {
  return document.visibilityState === 'visible'
}

export function useBalance(api: GasStationApi | null, scope: string | null) {
  const sequence = useRef(0)
  const inFlight = useRef(false)
  const balance = useGasStationBalanceStore(state =>
    scope ? selectGasStationBalance(state, scope) : null
  )
  const [requestState, setRequestState] = useState<{
    scope: string | null
    loading: boolean
    error: unknown
  }>({ scope: null, loading: false, error: null })
  const refresh = useCallback(
    async (signal?: AbortSignal, options?: { silent?: boolean }) => {
      if (!api || !scope) return
      const silent = options?.silent === true
      if (silent && inFlight.current) return
      const requestId = ++sequence.current
      inFlight.current = true
      if (!silent) {
        setRequestState({ scope, loading: true, error: null })
      }
      try {
        const next = await api.balance(signal)
        if (!signal?.aborted && requestId === sequence.current) {
          useGasStationBalanceStore.getState().setBalance(scope, next)
          setRequestState({ scope, loading: false, error: null })
        }
      } catch (error) {
        if (!signal?.aborted && requestId === sequence.current) {
          // Keep the last snapshot for this wallet. A failed refresh is not a zero balance.
          setRequestState({ scope, loading: false, error })
        }
      } finally {
        if (requestId === sequence.current) inFlight.current = false
      }
    },
    [api, scope]
  )
  useEffect(() => {
    if (!api || !scope) return
    const controller = new AbortController()
    void refresh(controller.signal)
    let timer: number | null = null
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
    }
    const startPolling = () => {
      if (timer !== null || !balancePageVisible()) return
      timer = window.setInterval(() => {
        if (!balancePageVisible() || controller.signal.aborted) return
        void refresh(controller.signal, { silent: true })
      }, POLL_MS)
    }
    const onVisibilityChange = () => {
      if (!balancePageVisible()) {
        stopPolling()
        return
      }
      startPolling()
      void refresh(controller.signal, { silent: true })
    }
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (
        typeof message !== 'object' ||
        message === null ||
        (message as { type?: unknown }).type !== 'ACCOUNT_CONTEXT_CHANGED'
      ) {
        return
      }
      void refresh(controller.signal)
    }
    startPolling()
    document.addEventListener('visibilitychange', onVisibilityChange)
    chrome.runtime.onMessage.addListener(listener)
    return () => {
      sequence.current++
      inFlight.current = false
      stopPolling()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      controller.abort()
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [api, refresh, scope])
  return {
    balance: scope ? balance : null,
    error: requestState.scope === scope ? requestState.error : null,
    loading: requestState.scope !== scope || requestState.loading,
    refresh
  }
}
