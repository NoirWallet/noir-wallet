import { useMemo, useState } from 'react'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useShieldReceiveCatalog } from '@/popup/hooks/useShieldReceiveCatalog'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import {
  canReceiveNearShield,
  createShieldReceiveBalanceReader,
  listShieldReceiveTokens,
  resolveShieldReceiveSelection,
  type ShieldReceiveToken
} from '@/services/confidential/shield-receive'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import { useSwapPreferences } from '@/store/swap-store'
import type { Network } from '@/types/wallet'
import type { ShieldReceiveEntry } from '../route'
import {
  nextPickerAfterTokenSelect,
  resolveRouteAfterNetworkSelect,
  resolveRouteAfterProviderSelect,
  routesForSelectedChain,
  selectionAfterTokenSelect,
  shouldCloseReceiveOnTokenPickerDismiss,
  uniqueReceiveNetworks,
  type ShieldReceivePicker,
  type ShieldReceiveSelection
} from '../utils/selection'

export function useForm({
  account,
  network,
  entry,
  onBack
}: {
  readonly account: AccountNetworksView
  readonly network: Network
  readonly entry: ShieldReceiveEntry
  readonly onBack: () => void
}) {
  const slippageBps = useSwapPreferences(state => Math.round(state.slippage * 100))
  const nearMessageKey = useNearMessageKeyFacts(account)
  const catalog = useShieldReceiveCatalog(canReceiveNearShield(network, account, nearMessageKey))
  const tokens = useMemo(
    () => listShieldReceiveTokens(network, account, catalog.tokens, nearMessageKey),
    [network, account, catalog.tokens, nearMessageKey]
  )
  const { model } = usePortfolioSnapshot(account.walletId, account.accountId, {
    autoRefresh: false
  })
  const prices = useAssetPrices(network)
  const orderedTokens = useMemo(
    () => sortTokenPickerRows(tokens, createShieldReceiveBalanceReader(model, prices), 'grouped'),
    [tokens, model, prices]
  )
  const [picker, setPicker] = useState<ShieldReceivePicker | null>(() =>
    entry.assetId || entry.provider ? null : 'token'
  )
  const [selection, setSelection] = useState<ShieldReceiveSelection | null>(null)
  const closePicker = () => {
    if (
      shouldCloseReceiveOnTokenPickerDismiss({
        picker,
        hasSelection: Boolean(selection),
        assetId: entry.assetId,
        provider: entry.provider
      })
    ) {
      onBack()
      return
    }
    setPicker(null)
  }
  const { token, route } = resolveShieldReceiveSelection(tokens, selection, entry, !catalog.loading)
  const networks = uniqueReceiveNetworks(token)
  const chain = route?.chain
  const providerRoutes = routesForSelectedChain(token, chain?.id)

  const selectToken = (item: ShieldReceiveToken) => {
    setSelection(selectionAfterTokenSelect(item))
    setPicker(nextPickerAfterTokenSelect(item))
  }
  const selectNetwork = (id: string) => {
    const next = resolveRouteAfterNetworkSelect({
      token,
      chainId: id,
      currentChainId: chain?.id,
      preferredProvider: selection?.provider
    })
    if (token && next) setSelection({ tokenId: token.id, routeId: next.id })
  }
  const selectProvider = (provider: ShieldProvider) => {
    const next = resolveRouteAfterProviderSelect({
      token,
      provider,
      currentProvider: route?.provider,
      providerRoutes
    })
    if (token && next) setSelection({ tokenId: token.id, routeId: next.id })
    closePicker()
  }

  return {
    catalog,
    tokens,
    orderedTokens,
    picker,
    setPicker,
    selection,
    closePicker,
    token,
    route,
    networks,
    chain,
    providerRoutes,
    slippageBps,
    selectToken,
    selectNetwork,
    selectProvider
  }
}

export type ShieldReceiveFormState = ReturnType<typeof useForm>
