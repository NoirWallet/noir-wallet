import { useLocation, useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import { readExportViewingKeyRoute } from '../route'
import { resolveExportViewingKeyScope, type ExportViewingKeyScope } from '../utils/scope'

export function useScope(): ExportViewingKeyScope {
  const [searchParams] = useSearchParams()
  const { key: locationKey } = useLocation()
  const route = readExportViewingKeyRoute(searchParams)
  const { wallets, accountDisplayNames, currentNetwork } = useWalletStore()

  return resolveExportViewingKeyScope({
    walletId: route.walletId,
    accountId: route.accountId,
    wallets,
    accountDisplayNames,
    network: currentNetwork,
    locationKey
  })
}
