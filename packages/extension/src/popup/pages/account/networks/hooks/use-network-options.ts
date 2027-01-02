import { useEffect, useMemo } from 'react'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import {
  isAccountNetworkEnabled,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { manageableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { useSettingsStore } from '@/store/settings-store'
import type { AccountData } from '@/types'

export function useNetworkOptions(account: AccountData | undefined, add: string | null) {
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const loadSettings = useSettingsStore(state => state.loadSettings)
  const available = useMemo<readonly AccountNetworkFamily[]>(manageableSoftwareAccountFamilies, [])
  const addFamily = available.find(family => family === add)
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
  const initial = useMemo(
    () =>
      available.filter(
        family => !!account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, family)
      ),
    [account, available]
  )
  const suggested = useMemo(
    () => available.filter(family => initial.includes(family) || family === addFamily),
    [addFamily, available, initial]
  )

  useEffect(() => {
    void loadSettings().catch(() => {})
  }, [loadSettings])

  return { available, chains, initial, suggested, addFamily }
}
