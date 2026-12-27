import { useActions } from './hooks/use-actions'
import { useScope } from './hooks/use-scope'
import { useSwapSync } from './hooks/use-swap-sync'
import { useZcashSync } from './hooks/use-zcash-sync'
import { SwapResult } from './components/swap-result'
import { ZcashResult } from './components/zcash-result'

export function TransactionOutcome() {
  const scope = useScope()
  const swapSync = useSwapSync(scope)
  const actions = useActions(scope, swapSync)
  useZcashSync(scope, actions.leavingResultRef)

  if (scope.data?.type === 'zcash') {
    return <ZcashResult scope={scope} actions={actions} />
  }
  if (scope.data?.type === 'swap') {
    return <SwapResult scope={scope} swapSync={swapSync} actions={actions} />
  }
  return null
}
