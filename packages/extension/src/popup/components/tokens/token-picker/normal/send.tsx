import { useCallback, useMemo, useState } from 'react'
import { useSendCopy } from '@/popup/i18n/send-scope'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { getAssetDomainRaw } from '@/popup/services/asset-domains'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { TokenPicker } from '../index'
import { listNormalSendPicker, type NormalTokenPickerSelection } from './model'

export function SendNormalPicker({
  selectedKey,
  onSelect,
  emptyMessage
}: {
  readonly selectedKey?: string
  readonly onSelect: (selection: NormalTokenPickerSelection) => void
  readonly emptyMessage: string
}) {
  const ready = useTokenSelectorReady()
  const { t } = useSendCopy()
  const [selectedNetwork, setSelectedNetwork] = useState('all')
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const addresses = useWalletStore(state => state.getCurrentAccount()?.addresses)
  const keySource = useWalletStore(
    state => state.wallets.find(wallet => wallet.id === state.currentWalletId)?.keySource
  )
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const account = useActiveAccountNetworks()
  const portfolio = useWalletAssets(walletId, accountId, { enabled: ready })
  const zcashBalance = useZcashBalance(network, walletId, accountId)
  const zcashEnabled =
    !account.contextChanging &&
    (account.activeAccount?.networks.some(item => item.chain.family === 'zcash') ??
      Boolean(addresses?.transparent || addresses?.shielded))
  const listed = useMemo(
    () =>
      ready
        ? listNormalSendPicker({
            network,
            portfolio: portfolio.model,
            prices: portfolio.prices,
            zcashBalance,
            zcashEnabled,
            zcashAddresses: addresses ?? {},
            keySource,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : { rows: [], networks: [], selections: new Map<string, NormalTokenPickerSelection>() },
    [
      ready,
      network,
      portfolio.model,
      portfolio.prices,
      zcashBalance,
      zcashEnabled,
      addresses,
      keySource
    ]
  )
  const loading = !ready || portfolio.status === 'loading' || account.loading
  const failed = portfolio.status === 'error' || account.error
  const refresh = useCallback(
    async (chainId?: string) => {
      if (account.error) await account.refresh()
      await portfolio.refresh(true, chainId ? { chainIds: [chainId] } : {})
    },
    [account, portfolio]
  )
  const selectable = listed.networks.some(item => !item.disabledReason)
  if (!selectable && (loading || failed)) {
    return (
      <div className="flex h-full min-h-0 flex-col pt-2">
        {loading ? (
          <ListSkeleton label={t('loadingTokens')} className="py-2" />
        ) : (
          <TransactionNotice
            message="Unable to load tokens."
            onRetry={() => void refresh()}
            className="mt-2 px-3 py-2.5"
          />
        )}
      </div>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col pt-2">
      <TokenPicker
        rows={listed.rows}
        networks={listed.networks}
        selectedKey={selectedKey}
        balancesHidden={balancesHidden}
        loading={loading}
        emptyMessage={emptyMessage === 'No tokens found' ? t('noAssets') : emptyMessage}
        discovery={
          walletId && accountId
            ? {
                scopeKey: `${network}:${walletId}:${accountId}`,
                chainId: selectedNetwork.startsWith('eip155:') ? selectedNetwork : null,
                onAdded: async () => {
                  await refresh()
                  return 'Added to wallet'
                }
              }
            : undefined
        }
        onFilterChange={({ network: nextNetwork }) => {
          setSelectedNetwork(nextNetwork)
          if (
            nextNetwork.startsWith('eip155:') &&
            portfolio.model?.assets.some(
              asset =>
                asset.asset.chainId === nextNetwork && getAssetDomainRaw(asset, 'public') === null
            )
          )
            void refresh(nextNetwork)
        }}
        onSelect={asset => {
          const selection = listed.selections.get(asset.key)
          if (selection) onSelect(selection)
        }}
        afterRows={
          <>
            {loading && (
              <div
                role="status"
                aria-label={t('loadNetworks')}
                className="flex animate-pulse items-center gap-3 py-3"
              >
                <div className="size-10 rounded-full bg-card" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-16 rounded bg-card" />
                  <div className="h-2.5 w-28 rounded bg-card/70" />
                </div>
              </div>
            )}
            {failed && (
              <TransactionNotice
                message="Additional networks are unavailable."
                onRetry={() => void refresh()}
                className="mt-2 px-3 py-2.5"
              />
            )}
          </>
        }
      />
    </div>
  )
}
