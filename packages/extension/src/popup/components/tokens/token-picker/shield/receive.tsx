import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatShieldSymbol } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import { swapTokenCatalogClient } from '@/popup/pages/swap/client/token-catalog-client'
import {
  canReceiveNearShield,
  listShieldReceiveTokens,
  sortShieldReceiveTokens,
  type ShieldReceiveToken
} from '@/popup/pages/shield/model/receive'
import { useWalletStore } from '@/store/wallet-store'
import { TokenPicker, type TokenSelectorNetwork } from '../index'
import type { TokenPickerAsset } from '../token-picker-list'
import type { ShieldTokenPickerSelection } from '@/popup/pages/shield/model/token-picker-model'

const EMPTY_CATALOG: readonly NearIntentsToken[] = []

export type ShieldReceiveCatalogState = {
  readonly tokens: readonly NearIntentsToken[]
  readonly loading: boolean
  readonly error: boolean
  readonly retry: () => void
}

export function useReceiveCatalog(enabled: boolean): ShieldReceiveCatalogState {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    attempt: number
    tokens: readonly NearIntentsToken[] | null
  } | null>(null)
  const retry = useCallback(() => setAttempt(value => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    let active = true
    void swapTokenCatalogClient.refresh().then(
      tokens => {
        if (active) setResult({ attempt, tokens })
      },
      () => {
        if (active) setResult({ attempt, tokens: null })
      }
    )
    return () => {
      active = false
    }
  }, [attempt, enabled])

  const current = enabled && result?.attempt === attempt ? result : null
  return useMemo(
    () => ({
      tokens: current?.tokens ?? EMPTY_CATALOG,
      loading: enabled && !current,
      error: current?.tokens === null,
      retry
    }),
    [current, enabled, retry]
  )
}

export function receiveTokenIcon(token: ShieldReceiveToken) {
  return token.id === 'native-zec' ? (
    <ChainIcon chain="zcash" width={32} height={32} showTooltip={false} />
  ) : (
    <TokenIcon
      assetId={token.routes[0]?.assetId}
      symbol={formatShieldSymbol(token.symbol)}
      icon={token.iconUrl}
      size={32}
    />
  )
}

function receiveAsset(token: ShieldReceiveToken): TokenPickerAsset {
  const chains = [...new Map(token.routes.map(route => [route.chain.id, route.chain])).values()]
  return {
    key: token.id,
    symbol: token.symbol,
    name: token.name,
    assetId: token.routes[0]?.assetId ?? token.id,
    chainId: 'shield-receive',
    chainIds: chains.map(item => item.id),
    chainLabel: token.subtitle ? undefined : '',
    subtitle: token.subtitle,
    contractAddress: token.contractAddress,
    iconUrl: token.iconUrl,
    nativeIconChain: token.id === 'native-zec' ? 'zcash' : undefined,
    searchTerms: token.routes.flatMap(route =>
      route.provider === 'near-confidential'
        ? [route.chain.displayName, route.asset.token.contractAddress ?? '']
        : [route.chain.displayName]
    )
  }
}

export function ShieldReceivePicker({
  selectedKey,
  onSelect
}: {
  readonly selectedKey?: string
  readonly onSelect: (selection: ShieldTokenPickerSelection) => void
}) {
  const ready = useTokenSelectorReady()
  const network = useWalletStore(state => state.currentNetwork)
  const { activeAccount } = useActiveAccountNetworks()
  const catalog = useReceiveCatalog(
    activeAccount ? canReceiveNearShield(network, activeAccount) : false
  )
  const portfolio = usePortfolioSnapshot(
    activeAccount?.walletId ?? null,
    activeAccount?.accountId ?? null,
    { autoRefresh: false }
  )
  const prices = useAssetPrices(network)
  const tokens = useMemo(
    () => (activeAccount ? listShieldReceiveTokens(network, activeAccount, catalog.tokens) : []),
    [activeAccount, catalog.tokens, network]
  )
  const orderedTokens = useMemo(
    () => sortShieldReceiveTokens(tokens, portfolio.model, prices),
    [portfolio.model, prices, tokens]
  )
  const byId = useMemo(
    () => new Map(orderedTokens.map(token => [token.id, token])),
    [orderedTokens]
  )
  const rows = useMemo(() => orderedTokens.map(receiveAsset), [orderedTokens])
  const networks = useMemo(() => {
    const seen = new Map<string, TokenSelectorNetwork>()
    for (const token of orderedTokens) {
      for (const route of token.routes) {
        if (seen.has(route.chain.id)) continue
        seen.set(route.chain.id, {
          id: route.chain.id,
          label: route.chain.displayName,
          iconChain: resolveChainIconAlias(
            route.chain.family,
            route.chain.displayName,
            route.chain.id
          )
        })
      }
    }
    return [...seen.values()]
  }, [orderedTokens])
  const status = catalog.error ? (
    <TransactionNotice message="Could not load NEAR Confidential tokens." onRetry={catalog.retry} />
  ) : null

  return (
    <TokenPicker
      rows={ready ? rows : []}
      networks={networks}
      selectedKey={selectedKey}
      loading={!ready || catalog.loading}
      status={status}
      emptyMessage="No tokens found"
      onSelect={asset => {
        const token = byId.get(asset.key)
        if (!token) return
        onSelect({
          key: token.id,
          assetId: token.routes[0]?.assetId ?? token.id,
          chainIds: token.routes.map(route => route.chain.id)
        })
      }}
    />
  )
}
