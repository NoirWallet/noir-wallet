import { useLocation, useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import type { Network } from '@/types/wallet'
import {
  readNearAccessKeyScope,
  type NearAccessKeyScope
} from '@/popup/pages/near/access-keys/access-key-screen'
import { readShieldProviderRoute, type ShieldProviderMode } from '../route'

export type ShieldProviderSendOriginState = {
  readonly sendOriginHistory: {
    readonly originPath: string
    readonly network: Network
    readonly walletId: string
    readonly accountId: string
    readonly entryKey: string
  }
}

export type ShieldProviderScope = {
  readonly kind: 'loading' | 'ready'
  readonly provider: ShieldProvider | null
  readonly requestedAssetId: string | null
  readonly mode: ShieldProviderMode
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly currentNetwork: Network
  readonly activeAccount: AccountNetworksView | null
  readonly account: { readonly walletId: string; readonly accountId: string } | null
  readonly sendOriginPath: string
  readonly sendOriginState: ShieldProviderSendOriginState | undefined
  readonly scopeKey: string
  readonly manageKeysScope: NearAccessKeyScope | null
}

export type ReadyShieldProviderScope = ShieldProviderScope & {
  readonly kind: 'ready'
  readonly provider: ShieldProvider
  readonly activeAccount: AccountNetworksView
}

export function useScope(): ShieldProviderScope {
  const location = useLocation()
  const sendOriginPath = `${location.pathname}${location.search}`
  const [searchParams] = useSearchParams()
  const { provider, assetId: requestedAssetId, mode } = readShieldProviderRoute(searchParams)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const { activeAccount, loading: accountLoading } = useActiveAccountNetworks()
  const account = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const sendOriginState = account
    ? {
        sendOriginHistory: {
          originPath: sendOriginPath,
          network: currentNetwork,
          walletId: account.walletId,
          accountId: account.accountId,
          entryKey: location.key
        }
      }
    : undefined
  const scopeKey = `${currentNetwork}:${account?.walletId ?? ''}:${account?.accountId ?? ''}`
  const manageKeysScope =
    provider === 'near-confidential' && account
      ? readNearAccessKeyScope(account.walletId, account.accountId)
      : null

  return {
    kind: provider && !activeAccount && accountLoading ? 'loading' : 'ready',
    provider,
    requestedAssetId,
    mode,
    currentWalletId,
    currentAccountId,
    currentNetwork,
    activeAccount,
    account,
    sendOriginPath,
    sendOriginState,
    scopeKey,
    manageKeysScope
  }
}

export function isReadyScope(scope: ShieldProviderScope): scope is ReadyShieldProviderScope {
  return scope.kind === 'ready' && Boolean(scope.provider && scope.activeAccount)
}
