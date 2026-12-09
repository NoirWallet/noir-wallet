import { useSearchParams } from 'react-router-dom'
import { getAccountDisplayName } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import type { KeySource, Network } from '@/types'
import { readNearAccessKeyScope, type NearAccessKeyScope } from './access-key-screen'

export function useNearAccessKeyRoute(): {
  readonly scope: NearAccessKeyScope | null
  readonly publicKey: string | null
  readonly displayName: string
  readonly keySource: KeySource | undefined
  readonly network: Network
} {
  const [params] = useSearchParams()
  const wallets = useWalletStore(state => state.wallets)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const network = useWalletStore(state => state.currentNetwork)
  const scope = readNearAccessKeyScope(params.get('walletId'), params.get('accountId'))
  const publicKey = params.get('publicKey')
  if (!scope) {
    return { scope: null, publicKey, displayName: '', keySource: undefined, network }
  }
  const wallet = wallets.find(item => item.id === scope.walletId)
  const account = wallet?.accounts.find(item => item.id === scope.accountId)
  const displayName =
    wallet && account
      ? getAccountDisplayName(wallet.id, account.id, account.name, accountDisplayNames)
      : scope.accountId
  return { scope, publicKey, displayName, keySource: wallet?.keySource, network }
}
