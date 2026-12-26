import { useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import { readZcashSettingsRoute } from '../route'
import { resolveZcashSettingsScope, type ZcashSettingsScope } from '../utils/scope'

export function useScope(): ZcashSettingsScope {
  const [searchParams] = useSearchParams()
  const route = readZcashSettingsRoute(searchParams)
  const { wallets, currentWalletId, currentAccountId, accountDisplayNames } = useWalletStore()

  return resolveZcashSettingsScope({
    walletId: route.walletId,
    accountId: route.accountId,
    wallets,
    currentWalletId,
    currentAccountId,
    accountDisplayNames
  })
}
