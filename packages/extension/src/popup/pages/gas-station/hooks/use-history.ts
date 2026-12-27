import { useCallback, useEffect, useRef, useState } from 'react'
import type { GasStationApi } from '@/services/gas-station/api/endpoints'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { applyHistoryPoll, mergeHistoryPage } from '@/services/gas-station/history-page'

type History = Awaited<ReturnType<GasStationApi['history']>>

const PAGE_SIZE = 20
const POLL_MS = 5_000

function historyPageVisible(): boolean {
  return document.visibilityState === 'visible'
}

export function useHistory(scope: string | null) {
  const [state, setState] = useState<{
    scope: string | null
    result: History | null
    error: unknown
  }>({
    scope,
    result: null,
    error: null
  })
  const [filter, setFilter] = useState<'deposit' | 'gas_request' | 'withdraw' | undefined>()
  const [loading, setLoading] = useState(false)
  const pageRef = useRef(1)
  const loadingRef = useRef(false)
  const pollingRef = useRef(false)
  const sequence = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const pollAbortRef = useRef<AbortController | null>(null)
  const resultRef = useRef<History | null>(null)
  const result = state.scope === scope ? state.result : null

  const loadPage = useCallback(
    async (pageNumber: number, signal?: AbortSignal) => {
      if (!gasStationApi || !scope) return
      const requestId = ++sequence.current
      loadingRef.current = true
      setLoading(true)
      try {
        const next = await gasStationApi.history(
          { type: filter, page_number: pageNumber, page_size: PAGE_SIZE },
          signal
        )
        if (signal?.aborted || requestId !== sequence.current) return
        const previous = pageNumber > 1 ? resultRef.current : null
        const merged = previous ? mergeHistoryPage(previous, next) : next
        pageRef.current = next.page_number
        resultRef.current = merged
        setState({ scope, result: merged, error: null })
      } catch (error) {
        if (signal?.aborted || requestId !== sequence.current) return
        if (pageNumber === 1) resultRef.current = null
        setState(current => ({
          scope,
          result: pageNumber > 1 && current.scope === scope ? current.result : null,
          error
        }))
      } finally {
        if (requestId === sequence.current) {
          loadingRef.current = false
          setLoading(false)
        }
      }
    },
    [filter, scope]
  )

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      pageRef.current = 1
      await loadPage(1, signal)
    },
    [loadPage]
  )

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !resultRef.current?.has_next_page) return
    await loadPage(pageRef.current + 1, abortRef.current?.signal)
  }, [loadPage])

  const poll = useCallback(
    async (signal?: AbortSignal) => {
      const activeSignal = signal ?? pollAbortRef.current?.signal
      if (!gasStationApi || !scope || loadingRef.current || pollingRef.current) return
      if (!historyPageVisible() || activeSignal?.aborted) return
      const previous = resultRef.current
      if (!previous) {
        await refresh(activeSignal)
        return
      }
      pollingRef.current = true
      try {
        const latest = await gasStationApi.history(
          { type: filter, page_number: 1, page_size: PAGE_SIZE },
          activeSignal
        )
        if (activeSignal?.aborted || !historyPageVisible()) return
        const current = resultRef.current
        if (!current) return
        const merged = current.list.length === 0 ? latest : applyHistoryPoll(current, latest.list)
        if (current.list.length === 0) pageRef.current = latest.page_number
        resultRef.current = merged
        setState({ scope, result: merged, error: null })
      } catch {
        // Keep the loaded list; the next poll retries status and inserts.
      } finally {
        pollingRef.current = false
      }
    },
    [filter, refresh, scope]
  )

  useEffect(() => {
    if (!scope) {
      resultRef.current = null
      setState({ scope, result: null, error: null })
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    pageRef.current = 1
    resultRef.current = null
    void refresh(controller.signal)

    let timer: number | null = null
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      pollAbortRef.current?.abort()
      pollAbortRef.current = null
    }
    const startPolling = () => {
      if (timer !== null || !historyPageVisible()) return
      const pollController = new AbortController()
      pollAbortRef.current = pollController
      timer = window.setInterval(() => {
        void poll(pollAbortRef.current?.signal)
      }, POLL_MS)
    }
    const onVisibilityChange = () => {
      if (!historyPageVisible()) {
        stopPolling()
        return
      }
      startPolling()
      void poll(pollAbortRef.current?.signal)
    }

    startPolling()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      sequence.current++
      stopPolling()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      controller.abort()
      if (abortRef.current === controller) abortRef.current = null
    }
  }, [poll, refresh, scope])

  return {
    result,
    error: state.scope === scope ? state.error : null,
    loading,
    loadingMore: loading && result !== null,
    loadMore,
    filter,
    setFilter,
    refresh,
    poll
  }
}
