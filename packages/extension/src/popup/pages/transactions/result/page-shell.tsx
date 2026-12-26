import { SwapResult } from './components/swap-result'
import { ZcashResult } from './components/zcash-result'
import type { useActions } from './hooks/use-actions'
import type { useScope } from './hooks/use-scope'
import type { useSwapSync } from './hooks/use-swap-sync'

export function PageShell({
  scope,
  swapSync,
  actions
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly swapSync: ReturnType<typeof useSwapSync>
  readonly actions: ReturnType<typeof useActions>
}) {
  if (scope.data?.type === 'zcash') {
    return <ZcashResult scope={scope} actions={actions} />
  }

  if (scope.data?.type === 'swap') {
    return <SwapResult scope={scope} swapSync={swapSync} actions={actions} />
  }

  return null
}
