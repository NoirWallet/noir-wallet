import { useLocation, useSearchParams } from 'react-router-dom'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useWalletStore } from '@/store/wallet-store'
import { readAddressListRoute } from '../route'
import {
  addressListRemountKey,
  isRequestedIncognito,
  resolveAddressListIdentity,
  resolvePreferredReceiveScheme,
  type AddressListScope
} from '../utils/scope'

export function useScope(
  receive: boolean,
  receiveAccount?: ActiveAccountIdentity
): AddressListScope {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const route = readAddressListRoute(searchParams)
  const activeWalletId = useWalletStore(state => state.currentWalletId)
  const activeAccountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const identity = resolveAddressListIdentity({
    routeWalletId: route.walletId,
    routeAccountId: route.accountId,
    receive,
    receiveAccount,
    activeWalletId,
    activeAccountId
  })
  const requestedIncognito = isRequestedIncognito(route.mode)
  if (!identity) return { kind: 'missing' }

  return {
    kind: 'ready',
    walletId: identity.walletId,
    accountId: identity.accountId,
    network,
    active: identity.walletId === activeWalletId && identity.accountId === activeAccountId,
    receive,
    requestedIncognito,
    preferredReceiveScheme: resolvePreferredReceiveScheme({
      receive,
      chainId: route.chainId,
      network,
      fundingSource: route.fundingSource
    }),
    chainId: route.chainId,
    remountKey: addressListRemountKey({
      network,
      walletId: identity.walletId,
      accountId: identity.accountId,
      locationKey: location.key,
      requestedIncognito
    })
  }
}
