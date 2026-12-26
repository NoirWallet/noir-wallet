import { getZcashChainId } from '@/core/chains/registry'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import type { AccountNetworkAddressView } from '@/services/account/account-networks-client'
import {
  publicZcashSchemes,
  publicZcashSource
} from '@/services/account/account-network-presentation'
import type { Network } from '@/types'

export type AddressMode = 'public' | 'private'

export type AddressListIdentity = {
  readonly walletId: string
  readonly accountId: string
}

export type MissingAddressListScope = {
  readonly kind: 'missing'
}

export type ReadyAddressListScope = {
  readonly kind: 'ready'
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
  readonly active: boolean
  readonly receive: boolean
  readonly requestedIncognito: boolean
  readonly preferredReceiveScheme: AccountNetworkAddressView['scheme'] | undefined
  readonly chainId: string | null
  readonly remountKey: string
}

export type AddressListScope = MissingAddressListScope | ReadyAddressListScope

export function resolveAddressListIdentity(input: {
  readonly routeWalletId: string | null
  readonly routeAccountId: string | null
  readonly receive: boolean
  readonly receiveAccount?: ActiveAccountIdentity
  readonly activeWalletId: string | null
  readonly activeAccountId: string | null
}): AddressListIdentity | null {
  const walletId =
    input.routeWalletId ??
    (input.receive ? (input.receiveAccount?.walletId ?? input.activeWalletId) : null)
  const accountId =
    input.routeAccountId ??
    (input.receive ? (input.receiveAccount?.accountId ?? input.activeAccountId) : null)
  if (!walletId || !accountId) return null
  return { walletId, accountId }
}

export function isRequestedIncognito(mode: string | null): boolean {
  return mode === 'incognito' || mode === 'private'
}

export function resolvePreferredReceiveScheme(input: {
  readonly receive: boolean
  readonly chainId: string | null
  readonly network: Network
  readonly fundingSource: string | null
}): AccountNetworkAddressView['scheme'] | undefined {
  if (!input.receive || input.chainId !== getZcashChainId(input.network)) return undefined
  const source = publicZcashSource(input.fundingSource)
  return source ? publicZcashSchemes[source] : undefined
}

export function addressListRemountKey(input: {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly locationKey: string
  readonly requestedIncognito: boolean
}): string {
  return JSON.stringify([
    input.network,
    input.walletId,
    input.accountId,
    input.locationKey,
    input.requestedIncognito
  ])
}
