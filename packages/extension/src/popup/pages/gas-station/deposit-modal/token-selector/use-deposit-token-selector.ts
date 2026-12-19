import { useMemo, useState } from 'react'
import Big from '@/lib/big'
import { findAssetPrice } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import { formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useWalletStore } from '@/store/wallet-store'
import type { DepositAsset } from '../deposit-assets'
import { listDepositAssets, resolveDepositAssetAvailable } from '../deposit-assets'

export interface DepositTokenRow {
  readonly id: string
  readonly section: string
  readonly symbol: string
  readonly network: string
  readonly amount: string
  readonly fiatValue: string
  readonly assetId: string
  readonly iconUrl?: string
  readonly badge?: string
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
  const network = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const {
    catalog,
    activeAccount,
    contextChanging,
    error: accountError,
    refresh: refreshAccounts
  } = useActiveAccountNetworks()
  const [requestedAccount, setRequestedAccount] = useState<{
    scope: string
    walletId: string
    accountId: string
  } | null>(null)
  const accountScope = `${network}:${currentWalletId}:${currentAccountId}`
  const accounts = contextChanging ? [] : (catalog?.accounts ?? [])
  const defaultAccount = accounts.find(
    account => account.walletId === currentWalletId && account.accountId === currentAccountId
  )
  const selectedAccount =
    accounts.find(
      account =>
        requestedAccount?.scope === accountScope &&
        account.walletId === requestedAccount.walletId &&
        account.accountId === requestedAccount.accountId
    ) ?? defaultAccount
  const walletId = selectedAccount?.walletId ?? null
  const accountId = selectedAccount?.accountId ?? null
  const validScope = Boolean(open && walletId && accountId && activeAccount && !contextChanging)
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
  const prices = useAssetPrices(network, open, { kind: 'assets' })
  const tokens = useMemo(() => {
    if (!validScope || !portfolio.model || !walletId || !accountId) return []
    const rows: DepositTokenRow[] = []
    for (const asset of listDepositAssets(portfolio.model, { network, zcash })) {
      const view = portfolio.model.assets.find(item => item.asset.id === asset.assetId)
      if (!view) continue
      const price = findAssetPrice(prices, asset.assetId)?.priceUsd
      const add = (section: string, amount: string, source: string, badge?: string) => {
        rows.push({
          id: `${walletId}:${accountId}:${asset.assetId}:${source}`,
          section,
          symbol: asset.symbol,
          network: asset.chainName,
          amount: formatTokenQuantity(amount),
          fiatValue: usdValue(amount, price),
          assetId: asset.assetId,
          iconUrl: asset.iconUrl,
          badge,
          asset: { ...asset, available: amount },
          walletId,
          accountId,
          disabledReason: ['bitcoin', 'zcash'].includes(view.asset.chainId.split(':')[0])
            ? 'BTC and ZEC deposits are not supported yet'
            : undefined
        })
      }
      if (view.asset.kind === 'native' && view.asset.chainId === getZcashChainId(network)) {
        if (!zcash) continue
        for (const source of ['transparent', 'shielded', 'bonsai'] as const) {
          const amount = resolveDepositAssetAvailable(view, { network, zcash, source })
          if (source === 'bonsai' && !zcash.bonsaiAccount) continue
          if (new Big(amount).eq(0)) continue
          add(
            source === 'shielded' ? 'Shield balance' : 'Public wallet balance',
            amount,
            source,
            source === 'bonsai' ? 'Quantum-Safe' : source === 'transparent' ? 'Legacy' : undefined
          )
        }
      } else {
        const amount = resolveDepositAssetAvailable(view)
        if (new Big(amount).gt(0)) add('Public wallet balance', amount, 'public')
      }
    }
    return rows
  }, [validScope, portfolio.model, network, prices, walletId, accountId, zcash])
  return {
    accounts,
    selectedAccount,
    selectAccount: (walletId: string, accountId: string) =>
      setRequestedAccount({ scope: accountScope, walletId, accountId }),
    tokens,
    loading: open && ((!catalog && !accountError) || (!!selectedAccount && !portfolio.model)),
    error: accountError ? new Error('Accounts unavailable') : null,
    refresh: () => {
      if (accountError) void refreshAccounts()
    }
  }
}
