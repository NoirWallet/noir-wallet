import { useCallback, useEffect, useMemo } from 'react'
import { normalizeSavedSwapTokenSelection, useSwapPreferences } from '@/store/swap-store'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import type { SwapSessionAction } from '@/popup/services/swap-page-model'

export function useHydrateSwapPageSession(scope: string | null, remember: boolean) {
  const patch = useSwapPageStore(state => state.patch)
  const scopeKey = useSwapPageStore(state => state.scopeKey)
  const sessionPair = useSwapPageStore(state => state.session.pair)
  const sessionHydrated = useSwapPageStore(state => state.sessionHydrated)
  const sessionSnapshotScope = useSwapPageStore(state => state.sessionSnapshotScope)

  useEffect(() => {
    if (!scope) {
      patch({
        sessionHydrated: false,
        sessionSnapshotScope: null,
        sessionSnapshotPair: undefined
      })
      return
    }
    const read = () =>
      patch({
        sessionHydrated: true,
        sessionSnapshotScope: scope,
        sessionSnapshotPair: useSwapPreferences.getState().tokenSelections[scope]
      })
    if (useSwapPreferences.persist.hasHydrated()) {
      read()
      return
    }
    return useSwapPreferences.persist.onFinishHydration(read)
  }, [patch, scope, scopeKey])

  useEffect(() => {
    if (remember && scope && sessionHydrated && sessionSnapshotScope === scope && sessionPair)
      useSwapPreferences.getState().setSavedTokenSelection(scope, sessionPair)
  }, [remember, scope, sessionHydrated, sessionSnapshotScope, sessionPair])
}

export function useSwapPageSession(scope: string | null) {
  const session = useSwapPageStore(state => state.session)
  const sessionHydrated = useSwapPageStore(state => state.sessionHydrated)
  const sessionSnapshotScope = useSwapPageStore(state => state.sessionSnapshotScope)
  const sessionSnapshotPair = useSwapPageStore(state => state.sessionSnapshotPair)
  const dispatchSession = useSwapPageStore(state => state.dispatchSession)
  const hydrated = Boolean(scope) && sessionHydrated && sessionSnapshotScope === scope
  const saved = useMemo(
    () =>
      session.pair
        ? normalizeSavedSwapTokenSelection(session.pair)
        : hydrated
          ? sessionSnapshotPair
          : undefined,
    [hydrated, session.pair, sessionSnapshotPair]
  )
  const dispatch = useCallback(
    (action: SwapSessionAction) => dispatchSession(action),
    [dispatchSession]
  )
  const setAmount = useCallback(
    (value: string) => dispatchSession({ type: 'amount', value }),
    [dispatchSession]
  )
  return {
    state: session,
    dispatch,
    setAmount,
    hydrated,
    saved
  }
}
