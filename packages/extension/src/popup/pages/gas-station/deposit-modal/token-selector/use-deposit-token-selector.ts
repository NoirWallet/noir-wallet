import { useEffect, useMemo, useState } from 'react'
import Big from '@/lib/big'
import { findAssetPrice } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { useGasStationAccountScope } from '../../hooks/use-gas-station-account-scope'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashFundingOptions
} from '@/popup/hooks/usePortfolioSnapshot'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import { useWalletStore } from '@/store/wallet-store'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { FundingSource } from '@/types'
import type { DepositAsset } from '@/services/gas-station/deposit-assets'
import {
  listDepositPickerAssets,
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
  const zcash = useZcashBalance(
    network,
    validScope ? walletId : null,
    validScope ? accountId : null
  )
  const wallets = useWalletStore(state => state.wallets)
  const scopedWallet = wallets.find(wallet => wallet.id === walletId)
  const scopedAccount = scopedWallet?.accounts.find(account => account.id === accountId)
  const catalogZcash = activeAccount?.networks.find(
    item => item.chain.id === getZcashChainId(network)
  )
  const zcashAddresses = useMemo(
    () => ({
      transparent:
        scopedAccount?.addresses.transparent ||
        catalogZcash?.addresses.find(address => address.scheme === 'zcash-transparent-p2pkh')
          ?.value ||
        '',
      shielded:
        scopedAccount?.addresses.shielded ||
        catalogZcash?.addresses.find(address => address.privacy === 'shielded')?.value ||
        ''
    }),
    [catalogZcash, scopedAccount]
  )
  const { keySource: zcashKeySource } = getAccountExecutionCapabilities(
    activeAccount?.walletSource,
    scopedWallet?.keySource
  ).zcash
  const zcashSources = useZcashFundingOptions(zcash, zcashAddresses, zcashKeySource, network, false)
  const unavailableZcashSources = useMemo(() => {
    const unavailable = new Set<FundingSource>()
    for (const source of zcashSources) {
      if (source.disabledReason) unavailable.add(source.type)
    }
    return unavailable
  }, [zcashSources])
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
    for (const asset of listDepositPickerAssets(portfolio.model, {
      network,
      zcash,
      unavailableSources: unavailableZcashSources
    })) {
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
      const amount = resolveDepositAssetAvailable(view, {
        network,
        zcash,
        source: asset.fundingSource
      })
      if (!new Big(amount).gt(0)) continue
      rows.push({
        id: `${walletId}:${accountId}:${asset.key}`,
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
  }, [
    validScope,
    portfolio.model,
    network,
    prices,
    walletId,
    accountId,
    catalog,
    zcash,
    unavailableZcashSources
  ])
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
