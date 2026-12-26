import { useActions } from './hooks/use-actions'
import { useScope } from './hooks/use-scope'
import { useSwapSync } from './hooks/use-swap-sync'
import { useZcashSync } from './hooks/use-zcash-sync'
import { PageShell } from './page-shell'

export function TransactionOutcome() {
  const scope = useScope()
  const swapSync = useSwapSync(scope)
  const actions = useActions(scope, swapSync)
  useZcashSync(scope, actions.leavingResultRef)

  if (!scope.data) return null

  return <PageShell scope={scope} swapSync={swapSync} actions={actions} />
}
