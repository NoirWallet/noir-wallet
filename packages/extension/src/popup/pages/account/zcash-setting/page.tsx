import { useBonsaiAddress } from '@/popup/hooks/usePortfolioSnapshot'
import { MissingAccount } from './components/missing-account'
import { useBirthday } from './hooks/use-birthday'
import { useCatalog } from './hooks/use-catalog'
import { useScope } from './hooks/use-scope'
import { useShielded } from './hooks/use-shielded'
import { PageShell } from './page-shell'
import type { ReadyZcashSettingsScope } from './utils/scope'

export function ZcashSettings() {
  const scope = useScope()
  if (scope.kind !== 'ready') return <MissingAccount />
  return <ReadyZcashSettings key={`${scope.walletId}:${scope.accountId}`} scope={scope} />
}

function ReadyZcashSettings({ scope }: { readonly scope: ReadyZcashSettingsScope }) {
  const catalog = useCatalog(scope.walletId, scope.accountId)
  const birthday = useBirthday(scope.walletId, scope.accountId, scope.account.birthdayHeight)
  const shielded = useShielded({
    walletId: scope.walletId,
    accountId: scope.accountId,
    activeAccount: catalog.activeAccount,
    canRotateShielded: catalog.canRotateShielded,
    setNetwork: catalog.setNetwork
  })
  const bonsai = useBonsaiAddress(scope.walletId, scope.accountId)

  return (
    <PageShell
      scope={scope}
      catalog={catalog}
      birthday={birthday}
      shielded={shielded}
      bonsai={bonsai}
    />
  )
}
