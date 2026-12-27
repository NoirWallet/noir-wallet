import { useRef } from 'react'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { getAccountDisplayName } from '@/lib/format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { catalogAccountDisplayName } from '@/services/account/account-list-model'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { useAccountRoute } from '../../use-account-route'
import { resolveCapabilities, type RetainedAccount } from '../utils/scope'

export type FullDetailScope = Extract<ReturnType<typeof useScope>, { kind: 'full' }>

export function useScope(
  { walletId, accountId }: ReturnType<typeof useAccountRoute>,
  removing: boolean
) {
  const { accountDisplayNames, wallets, currentWalletId, currentAccountId } = useWalletStore()
  const { catalog, publicCatalog, loading, refresh } = useActiveAccountNetworks()
  const retainedRef = useRef<RetainedAccount | undefined>(undefined)
  const catalogRef = useRef<AccountNetworksView | undefined>(undefined)

  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  let retained = wallet && account ? { wallet, account } : undefined
  if (retained) retainedRef.current = retained
  else if (
    removing &&
    retainedRef.current?.wallet.id === walletId &&
    retainedRef.current.account.id === accountId
  ) {
    retained = retainedRef.current
  }

  let entry = (catalog ?? publicCatalog)?.accounts.find(
    item => item.walletId === walletId && item.accountId === accountId
  )
  if (entry) catalogRef.current = entry
  else if (
    removing &&
    catalogRef.current?.walletId === walletId &&
    catalogRef.current.accountId === accountId
  ) {
    entry = catalogRef.current
  }

  if (walletId === null || accountId === null || (!retained && !entry)) {
    return { kind: 'missing', loading } as const
  }
  const accountName = retained
    ? getAccountDisplayName(walletId, accountId, retained.account.name, accountDisplayNames)
    : catalogAccountDisplayName(entry!, accountDisplayNames)
  const source = retained ? undefined : entry?.walletSource
  if (!retained && source?.kind !== 'private-key' && source?.kind !== 'hardware') {
    return { kind: 'fallback', walletId, accountId, accountName } as const
  }
  return {
    kind: 'full',
    walletId,
    accountId,
    accountName,
    wallet: retained?.wallet,
    account: retained?.account,
    isCurrentAccount: walletId === currentWalletId && accountId === currentAccountId,
    refresh: retained ? rehydrateWalletStore : refresh,
    ...resolveCapabilities(retained, source)
  } as const
}
