import { useLocation, useSearchParams } from 'react-router-dom'
import { getZcashChainId } from '@/core/chains/registry'
import type { ActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import {
  publicZcashSchemes,
  publicZcashSource
} from '@/services/account/account-network-presentation'
import { useWalletStore } from '@/store/wallet-store'

export type ReadyAddressListScope = NonNullable<ReturnType<typeof useScope>>

export function useScope(receive: boolean, receiveAccount?: ActiveAccountIdentity) {
  const location = useLocation()
  const [params] = useSearchParams()
  const activeWalletId = useWalletStore(state => state.currentWalletId)
  const activeAccountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const walletId =
    params.get('walletId') ?? (receive ? (receiveAccount?.walletId ?? activeWalletId) : null)
  const accountId =
    params.get('accountId') ?? (receive ? (receiveAccount?.accountId ?? activeAccountId) : null)
  if (!walletId || !accountId) return null

  const mode = params.get('mode')
  const requestedIncognito = mode === 'incognito' || mode === 'private'
  const chainId = params.get('chainId')
  const source =
    receive &&
    chainId === getZcashChainId(network) &&
    publicZcashSource(params.get('fundingSource'))
  return {
    walletId,
    accountId,
    network,
    active: walletId === activeWalletId && accountId === activeAccountId,
    receive,
    requestedIncognito,
    preferredReceiveScheme: source ? publicZcashSchemes[source] : undefined,
    chainId,
    remountKey: JSON.stringify([network, walletId, accountId, location.key, requestedIncognito])
  }
}
