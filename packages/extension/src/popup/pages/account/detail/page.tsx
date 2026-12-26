import { useNavigate } from '@/popup/provider/Router'
import { CatalogFallback } from './components/catalog-fallback'
import { useRemoval } from './hooks/use-removal'
import { useRename } from './hooks/use-rename'
import { useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

export function AccountDetail() {
  const { navigate } = useNavigate()
  const removal = useRemoval()
  const scope = useScope(removal.phase)
  const rename = useRename(scope.walletId, scope.accountId)

  if (scope.kind !== 'full') {
    return (
      <CatalogFallback
        scope={scope}
        onOpenAddresses={(walletId, accountId) =>
          navigate(`/addresses-list?${new URLSearchParams({ walletId, accountId })}`)
        }
      />
    )
  }

  return <PageShell scope={scope} rename={rename} removal={removal} />
}
