import { useEffect, useMemo, useState } from 'react'
import Big from '@/lib/big'
import { findAssetPrice } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import { formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { useGasStationAccountScope } from '../../hooks/use-gas-station-account-scope'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { DepositAsset } from '@/services/gas-station/deposit-assets'
import {
  listDepositAssets,
  resolveDepositAssetAvailable
} from '@/services/gas-station/deposit-assets'
import { resolveGasStationDepositOrigin } from '@/services/gas-station/deposit-quote'

export interface DepositTokenRow {
  readonly id: string
  readonly symbol: string
  readonly network: string
  readonly chainIcon: string
  readonly amount: string
  readonly fiatValue: string
  readonly assetId: string
  readonly iconUrl?: string
  readonly asset: DepositAsset
  readonly walletId: string
  readonly accountId: string
  readonly disabledReason?: string
}

function usdValue(amount: string, price: string | undefined): string {
  if (!price) return '—'
  try {
    return formatFiatAmount(new Big(amount).times(price).toFixed(), { showSign: true })
  } catch {
    return '—'
  }
}

export function useDepositTokenSelector(open: boolean) {
  const {
    network,
    walletId,
    accountId,
    activeAccount,
    contextChanging,
    error: accountError,
    refresh: refreshAccounts
  } = useGasStationAccountScope()
  const validScope = Boolean(
    open &&
    walletId &&
    accountId &&
    activeAccount &&
    !contextChanging &&
    activeAccount.walletId === walletId &&
    activeAccount.accountId === accountId
  )
  const portfolio = usePortfolioSnapshot(
    validScope ? walletId : null,
    validScope ? accountId : null,
    {
      enabled: validScope,
      refreshConfidential: false
    }
  )
  const prices = useAssetPrices(network, open, { kind: 'assets' })
  const [catalog, setCatalog] = useState<readonly SwapToken[]>(() =>
    swapTokenCatalogClient.getCachedTokens()
  )
  const [catalogError, setCatalogError] = useState(false)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const loadCatalog = () => {
    setCatalogLoading(true)
    setCatalogError(false)
    return swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        setCatalog(tokens)
        setCatalogError(false)
      })
      .catch(() => {
        const cached = swapTokenCatalogClient.getCachedTokens()
        setCatalog(cached)
        setCatalogError(cached.length === 0)
      })
      .finally(() => {
        setCatalogLoading(false)
      })
  }
  useEffect(() => {
    if (!open) return
    void loadCatalog()
  }, [open])
  const tokens = useMemo(() => {
    if (!validScope || !portfolio.model || !walletId || !accountId || catalog.length === 0)
      return []
    const rows: Array<DepositTokenRow & { sortAmount: string; priceUsd?: string }> = []
    const zcashChainId = getZcashChainId(network)
    for (const asset of listDepositAssets(portfolio.model, { network })) {
      // Quote and send still settle through EVM, Solana, or NEAR.
      if (asset.chainId === zcashChainId) continue
      if (
        !resolveGasStationDepositOrigin({
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          requireFresh: false
        })
      )
        continue
      const view = portfolio.model.assets.find(item => item.asset.id === asset.assetId)
      if (!view) continue
      const price = findAssetPrice(prices, asset.assetId)?.priceUsd
      const amount = resolveDepositAssetAvailable(view)
      if (!new Big(amount).gt(0)) continue
      rows.push({
        id: `${walletId}:${accountId}:${asset.assetId}:public`,
        symbol: asset.symbol,
        network: asset.chainName,
        chainIcon: asset.chainIcon,
        amount: formatTokenQuantity(amount),
        fiatValue: usdValue(amount, price),
        assetId: asset.assetId,
        iconUrl: asset.iconUrl,
        asset: { ...asset, available: amount },
        walletId,
        accountId,
        sortAmount: amount,
        priceUsd: price
      })
    }
    return sortTokenPickerRows(
      rows,
      row => ({
        amount: row.sortAmount,
        symbol: row.symbol,
        decimals: row.asset.decimals,
        priceUsd: row.priceUsd
      }),
      'funded'
    ).map(({ sortAmount: _, priceUsd: __, ...row }) => row)
  }, [validScope, portfolio.model, network, prices, walletId, accountId, catalog])
  return {
    tokens,
    loading:
      open &&
      ((!activeAccount && !accountError) ||
        (!!activeAccount && !portfolio.model) ||
        (catalog.length === 0 && catalogLoading)),
    error: accountError || catalogError ? new Error('Tokens unavailable') : null,
    refresh: () => {
      if (accountError) void refreshAccounts()
      void loadCatalog()
    }
  }
}
