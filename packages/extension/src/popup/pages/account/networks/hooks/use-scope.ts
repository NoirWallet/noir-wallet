import { useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry,
  type ChainDefinition
} from '@/core/chains/registry'
import {
  isRetainedV1UpgradeAccount,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { manageableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountData, Network, WalletItem } from '@/types'
import { readNetworksRoute } from '../route'
import {
  isManageableSoftwareWallet,
  resolveInitialFamilies,
  resolveSuggestedFamilies
} from '../utils/families'

export type UnavailableNetworksScope = {
  readonly kind: 'unavailable'
}

export type ReadyNetworksScope = {
  readonly kind: 'ready'
  readonly walletId: string
  readonly accountId: string
  readonly wallet: WalletItem
  readonly account: AccountData
  readonly available: readonly AccountNetworkFamily[]
  readonly chains: readonly ChainDefinition[]
  readonly initial: readonly AccountNetworkFamily[]
  readonly suggested: readonly AccountNetworkFamily[]
  readonly addFamily: AccountNetworkFamily | undefined
  readonly guideMode: boolean
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly currentNetwork: Network
}

export type NetworksScope = UnavailableNetworksScope | ReadyNetworksScope

export function useScope(): NetworksScope {
  const [params] = useSearchParams()
  const { walletId, accountId, add, guide } = readNetworksRoute(params)
  const wallet = useWalletStore(state => state.wallets.find(item => item.id === walletId))
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const loadSettings = useSettingsStore(state => state.loadSettings)
  const account = wallet?.accounts.find(item => item.id === accountId)
  const available = useMemo<readonly AccountNetworkFamily[]>(manageableSoftwareAccountFamilies, [])
  const addFamily = available.find(family => family === add)
  const guideMode = guide && isRetainedV1UpgradeAccount(wallet, account, currentNetwork)
  const chains = useMemo(
    () =>
      createBuildFeatureGatedChainRegistry(
        createInitialProductChainRegistry(
          DEFAULT_NETWORK,
          resolveEvmNetworkCatalog(DEFAULT_NETWORK, chainEndpointSettings).filter(
            network => network.source === 'custom'
          )
        )
      )
        .list()
        .filter(chain => available.includes(chain.family)),
    [available, chainEndpointSettings]
  )
  const initial = useMemo(() => resolveInitialFamilies(account, available), [account, available])
  const suggested = useMemo(
    () => resolveSuggestedFamilies(available, initial, addFamily),
    [addFamily, available, initial]
  )

  useEffect(() => {
    void loadSettings().catch(() => {})
  }, [loadSettings])

  if (!walletId || !accountId || !account || !isManageableSoftwareWallet(wallet)) {
    return { kind: 'unavailable' }
  }

  return {
    kind: 'ready',
    walletId,
    accountId,
    wallet,
    account,
    available,
    chains,
    initial,
    suggested,
    addFamily,
    guideMode,
    currentWalletId,
    currentAccountId,
    currentNetwork
  }
}
