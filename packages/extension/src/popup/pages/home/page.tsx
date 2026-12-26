import { useEffect } from 'react'
import type { useAccountSwitch } from '../../hooks/useAccountSwitch'
import { finishUnlockTiming } from '@/services/wallet/unlock-timing'
import { useActions } from './hooks/use-actions'
import { useDappMode } from './hooks/use-dapp-mode'
import { useIncognito } from './hooks/use-incognito'
import { usePortfolio } from './hooks/use-portfolio'
import { useRouteSync } from './hooks/use-route-sync'
import { useScope } from './hooks/use-scope'
import { useSwapPrewarm } from './hooks/use-swap-prewarm'
import { PageShell } from './page-shell'

export function Home({
  switchingTo,
  onSwitchAccount,
  onSwitchSettled
}: ReturnType<typeof useAccountSwitch>) {
  useEffect(finishUnlockTiming, [])
  const scope = useScope({ switchingTo, onSwitchSettled })
  const route = useRouteSync({
    effectiveWalletId: scope.effectiveWalletId,
    effectiveAccountId: scope.effectiveAccountId,
    modeScopeKey: scope.modeScopeKey
  })
  const incognito = useIncognito({
    scope,
    switchingTo,
    setFocusTransactionId: route.setFocusTransactionId
  })
  const portfolio = usePortfolio({
    scope,
    switchingTo,
    activeTab: route.activeTab,
    isShieldView: incognito.isShieldView,
    assetDomain: incognito.assetDomain,
    walletMode: incognito.walletMode
  })
  const dappMode = useDappMode({ scope, switchingTo })
  const actions = useActions({ scope, route, incognito, portfolio })
  useSwapPrewarm({
    switchingTo,
    effectiveWalletId: scope.effectiveWalletId,
    effectiveAccountId: scope.effectiveAccountId,
    storageV2Account: scope.storageV2Account
  })

  return (
    <PageShell
      switchingTo={switchingTo}
      onSwitchAccount={onSwitchAccount}
      scope={scope}
      route={route}
      incognito={incognito}
      portfolio={portfolio}
      dappMode={dappMode}
      actions={actions}
    />
  )
}
