import { useLocation, useSearchParams } from 'react-router-dom'
import { useNavigate } from '@/popup/provider/Router'
import {
  migrationAddresses,
  type MigrationContext
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { useWalletStore } from '@/store/wallet-store'
import { readQuantumSafeRoute } from '../route'

export function useScope() {
  const [params] = useSearchParams()
  const location = useLocation()
  const route = readQuantumSafeRoute(params, location.state)
  const network = useWalletStore(state => state.currentNetwork)
  const wallet = useWalletStore(state => state.getCurrentWallet())
  const account = useWalletStore(state => state.getCurrentAccount())
  const { goBackIfPrevious, replace } = useNavigate()
  const home = route.source === 'shielded' ? '/?domain=shield' : '/'
  const leave = () => {
    if (!route.origin || !goBackIfPrevious(route.origin.pathname + route.origin.search)) {
      replace(home)
    }
  }
  const context = route.source && migrationAddresses(network, wallet, account, route.source)
  const unshield = route.unshield
  const unavailable =
    !context ||
    Boolean(
      unshield &&
      (route.source !== 'shielded' ||
        unshield.context.network !== context.network ||
        unshield.context.walletId !== context.walletId ||
        unshield.context.accountId !== context.accountId ||
        unshield.context.from !== context.from ||
        unshield.context.to !== context.to)
    )

  if (unavailable || !context) {
    return {
      kind: 'unavailable' as const,
      leave
    }
  }

  return {
    kind: 'ready' as const,
    context: context as MigrationContext,
    unshieldDraft: unshield?.draft,
    remountKey: JSON.stringify([context, location.key]),
    leave
  }
}
