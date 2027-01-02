import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getAccountDisplayName } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import {
  accountNetworksClient,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { readNearAccessKeyScope, type NearAccessKeyScope } from './access-key-screen'

export function useNearAccessKeyRoute(): {
  readonly scope: NearAccessKeyScope | null
  readonly publicKey: string | null
  readonly displayName: string
  readonly keySource: AccountNetworksView['walletSource']['kind'] | undefined
  readonly network: Network
  readonly accountIndex: number
  readonly sheet: 'add' | 'import' | null
} {
  const [params] = useSearchParams()
  const wallets = useWalletStore(state => state.wallets)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const network = useWalletStore(state => state.currentNetwork)
  const scope = readNearAccessKeyScope(params.get('walletId'), params.get('accountId'))
  const publicKey = params.get('publicKey')
  const requestedSheet = params.get('sheet')
  const sheet = requestedSheet === 'add' || requestedSheet === 'import' ? requestedSheet : null
  const wallet = scope ? wallets.find(item => item.id === scope.walletId) : undefined
  const account = wallet?.accounts.find(item => item.id === scope?.accountId)
  const [catalogAccount, setCatalogAccount] = useState<AccountNetworksView | null>(null)

  useEffect(() => {
    if (!scope) return
    let alive = true
    void accountNetworksClient
      .getCatalog({ deriveMissingAddresses: false })
      .then(catalog => {
        if (!alive || !catalog) return
        setCatalogAccount(
          catalog.accounts.find(
            item => item.walletId === scope.walletId && item.accountId === scope.accountId
          ) ?? null
        )
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [scope?.walletId, scope?.accountId])

  if (!scope) {
    return {
      scope: null,
      publicKey,
      displayName: '',
      keySource: undefined,
      network,
      accountIndex: 0,
      sheet
    }
  }
  const source = wallet?.keySource
  const displayName =
    wallet && account
      ? getAccountDisplayName(wallet.id, account.id, account.name, accountDisplayNames)
      : (catalogAccount?.accountDisplayName ?? scope.accountId)
  return {
    scope,
    publicKey,
    displayName,
    keySource:
      source === undefined
        ? catalogAccount?.accountId === scope.accountId &&
          catalogAccount.walletId === scope.walletId
          ? catalogAccount.walletSource.kind
          : undefined
        : source === 'software' || source === 'private-key'
          ? source
          : 'hardware',
    network,
    accountIndex: catalogAccount?.accountIndex ?? account?.derivationIndex ?? 0,
    sheet
  }
}
