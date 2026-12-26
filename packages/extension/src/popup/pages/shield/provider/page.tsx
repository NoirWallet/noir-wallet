import { useWalletStore } from '@/store/wallet-store'
import { Loading } from './components/loading'
import { Unavailable } from './components/unavailable'
import { useActions } from './hooks/use-actions'
import { useDetail } from './hooks/use-detail'
import { isReadyScope, useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

export function ShieldProviderDetail() {
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  return <ShieldProviderContent key={`${currentNetwork}:${currentWalletId}:${currentAccountId}`} />
}

function ShieldProviderContent() {
  const scope = useScope()
  const detail = useDetail(scope)
  const actions = useActions(scope, detail)

  if (scope.kind === 'loading') return <Loading />
  if (!isReadyScope(scope) || !detail.providerAvailable) {
    return (
      <Unavailable
        manageKeysScope={scope.manageKeysScope}
        onManageKeys={actions.openManageKeys}
        onBack={actions.goUnavailableBack}
      />
    )
  }

  return <PageShell scope={scope} detail={detail} actions={actions} />
}
