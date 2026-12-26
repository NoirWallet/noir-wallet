import { Loading } from './components/loading'
import { Unavailable } from './components/unavailable'
import { useActions } from './hooks/use-actions'
import { useBalances } from './hooks/use-balances'
import { useScope, type ReadyAssetDetailScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

function isReadyScope(scope: ReturnType<typeof useScope>): scope is ReadyAssetDetailScope {
  return scope.kind === 'ready' && Boolean(scope.asset && scope.chain)
}

export function AssetDetail() {
  const scope = useScope()
  const balances = useBalances(scope)
  const actions = useActions(scope, balances)

  if (scope.kind === 'loading') return <Loading />
  if (!isReadyScope(scope) || !balances.display) {
    return <Unavailable refreshFailed={scope.refreshFailed} onRetry={scope.retry} />
  }

  return <PageShell scope={scope} balances={balances} actions={actions} />
}
