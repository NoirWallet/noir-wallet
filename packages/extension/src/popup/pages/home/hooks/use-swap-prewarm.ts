import { useEffect } from 'react'
import { useWalletStore } from '@/store/wallet-store'
import { useSwapPreferences } from '@/store/swap-store'
import { prewarmInitialSwapCatalog } from '../../../services/swap-catalog-loading'
import {
  createSwapTokenPreferenceScope,
  resolveSharedSwapPair
} from '../../../services/swap-token-selection'
import type { AccountNetworksView } from '../../../services/account-networks-client'
import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'

export function useSwapPrewarm({
  switchingTo,
  effectiveWalletId,
  effectiveAccountId,
  storageV2Account
}: {
  readonly switchingTo: ReturnType<typeof useAccountSwitch>['switchingTo']
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly storageV2Account: AccountNetworksView | null
}) {
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const swapSelections = useSwapPreferences(state => state.tokenSelections)
  const swapEnabledChains = switchingTo
    ? undefined
    : storageV2Account?.networks.map(network => network.chain)
  const swapEnabledChainKey = swapEnabledChains?.map(chain => chain.id).join('|')

  useEffect(() => {
    if (
      !effectiveWalletId ||
      !effectiveAccountId ||
      !swapEnabledChains?.length ||
      !useSwapPreferences.persist.hasHydrated()
    )
      return
    const scope = createSwapTokenPreferenceScope(
      effectiveWalletId,
      effectiveAccountId,
      currentNetwork
    )
    const selection = resolveSharedSwapPair(
      scope ? swapSelections[scope] : undefined,
      swapEnabledChains
    )
    let active = true
    const warm = () => {
      if (active)
        void prewarmInitialSwapCatalog({
          enabledChains: swapEnabledChains,
          savedSourceAssetId: selection.tokenInId,
          savedDestinationAssetId: selection.tokenOutId
        })
    }
    const idleId = window.requestIdleCallback?.(warm, { timeout: 1500 })
    const timeoutId = idleId === undefined ? window.setTimeout(warm, 250) : undefined
    return () => {
      active = false
      if (idleId !== undefined) window.cancelIdleCallback(idleId)
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    }
  }, [effectiveWalletId, effectiveAccountId, currentNetwork, swapEnabledChainKey, swapSelections])
}
