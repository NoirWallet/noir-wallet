import { useLocation, useSearchParams } from 'react-router-dom'
import { useNavigate } from '@/popup/provider/Router'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useWalletStore } from '@/store/wallet-store'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '@/services/account/account-networks-client'
import type { Network } from '@/types/wallet'
import { readShieldReceiveRoute, type ShieldReceiveEntry } from '../route'

export type ShieldReceiveScope =
  | {
      readonly kind: 'ready'
      readonly account: AccountNetworksView
      readonly accountCatalog: AccountNetworksCatalogView | null
      readonly network: Network
      readonly entry: ShieldReceiveEntry
      readonly formKey: string
      readonly onBack: () => void
    }
  | {
      readonly kind: 'changed' | 'loading' | 'error'
      readonly refresh: () => Promise<void>
    }

export function useScope(): ShieldReceiveScope {
  const { goBack } = useNavigate()
  const [params] = useSearchParams()
  const { key: navigationKey } = useLocation()
  const { walletId, accountId, entry } = readShieldReceiveRoute(params)
  const network = useWalletStore(state => state.currentNetwork)
  const { activeAccount, catalog, loading, error, contextChanging, refresh } =
    useActiveAccountNetworks()
  const accountChanged = Boolean(
    activeAccount &&
    ((walletId !== null && walletId !== activeAccount.walletId) ||
      (accountId !== null && accountId !== activeAccount.accountId))
  )

  if (activeAccount && !accountChanged && !contextChanging) {
    return {
      kind: 'ready',
      account: activeAccount,
      accountCatalog: catalog,
      network,
      entry,
      formKey: JSON.stringify([
        navigationKey,
        network,
        activeAccount.walletId,
        activeAccount.accountId,
        entry
      ]),
      onBack: goBack
    }
  }
  if (accountChanged) return { kind: 'changed', refresh }
  if (!error && (loading || contextChanging)) return { kind: 'loading', refresh }
  return { kind: 'error', refresh }
}
