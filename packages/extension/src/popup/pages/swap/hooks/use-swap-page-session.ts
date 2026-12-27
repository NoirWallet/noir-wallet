import { useCallback, useEffect, useMemo } from 'react'
import { normalizeSavedSwapTokenSelection, useSwapPreferences } from '@/store/swap-store'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'

export function useHydrateSwapPageSession(scope: string | null, remember: boolean) {
  const patch = useSwapWorkflowState(state => state.patch)
  const scopeKey = useSwapWorkflowState(state => state.scopeKey)
  const sessionPair = useSwapWorkflowState(state => state.session.pair)
  const sessionSnapshotScope = useSwapWorkflowState(state => state.sessionSnapshotScope)

  useEffect(() => {
    if (!scope) {
      patch({
        sessionSnapshotScope: null,
        sessionSnapshotPair: undefined
      })
      return
    }
    const read = () =>
      patch({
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
    if (remember && scope && sessionSnapshotScope === scope && sessionPair)
      useSwapPreferences.getState().setSavedTokenSelection(scope, sessionPair)
  }, [remember, scope, sessionSnapshotScope, sessionPair])
}

export function useSwapPageSession(scope: string | null) {
  const session = useSwapWorkflowState(state => state.session)
  const sessionSnapshotScope = useSwapWorkflowState(state => state.sessionSnapshotScope)
  const sessionSnapshotPair = useSwapWorkflowState(state => state.sessionSnapshotPair)
  const dispatchSession = useSwapWorkflowState(state => state.dispatchSession)
  const hydrated = Boolean(scope) && sessionSnapshotScope === scope
  const saved = useMemo(
    () =>
      session.pair
        ? normalizeSavedSwapTokenSelection(session.pair)
        : hydrated
          ? sessionSnapshotPair
          : undefined,
    [hydrated, session.pair, sessionSnapshotPair]
  )
  const setAmount = useCallback(
    (value: string) => dispatchSession({ type: 'amount', value }),
    [dispatchSession]
  )
  return {
    state: session,
    dispatch: dispatchSession,
    setAmount,
    hydrated,
    saved
  }
}
