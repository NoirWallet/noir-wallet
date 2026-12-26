import { useTranslation } from '@/i18n'
import { useDeferredValue, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { AssetPriceReadModel } from '@/core/prices'
import { formatSortAddress } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { TokenSelectionItem } from '@/popup/components/tokens/TokenPicker'
import { TokenPicker } from '@/popup/components/tokens/TokenPicker'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenBalanceDisplay } from '@/popup/components/tokens/TokenBalanceDisplay'
import {
  useZcashFundingLabels,
  ZcashFundingBadge
} from '@/popup/components/zcash/ZcashFundingBadge'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import type { FundingSource } from '@/types'
import { getAssetDomainRaw } from '@/services/portfolio/asset-domains'
import { buildSendAssetSelectionModel, type SendAsset } from '@/services/send/send-asset-order'

export function AssetSelection({
  accountScope,
  assets,
  zcashSources,
  zcashEnabled,
  zcashNetwork,
  zecPrice,
  prices,
  loadingAdditional,
  additionalError,
  toolbar,
  onSelectZcash,
  onSelect,
  onRetry
}: {
  accountScope: Readonly<{ walletId: string; accountId: string }> | null
  assets: readonly SendAsset[]
  zcashSources: readonly FundingSourceOption[]
  zcashEnabled: boolean
  zcashNetwork: 'mainnet' | 'testnet'
  zecPrice: number
  prices: AssetPriceReadModel | null
  loadingAdditional: boolean
  additionalError: boolean
  toolbar?: ReactNode
  onSelectZcash: (source: FundingSource) => void
  onSelect: (asset: SendAsset) => void
  onRetry: (chainId?: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const zcashFundingLabels = useZcashFundingLabels()
  const deferredQuery = useDeferredValue(query)
  const [selectedNetwork, setSelectedNetwork] = useState('all')
  const filterKey = `${selectedNetwork}:${deferredQuery}`
  const runtimeNetwork = useWalletStore(state => state.currentNetwork)
  const { networkOptions, orderedRows } = useMemo(
    () =>
      buildSendAssetSelectionModel({
        assets,
        zcashSources,
        zcashEnabled,
        zcashNetwork,
        zecPrice,
        prices,
        selectedNetwork,
        searchQuery: deferredQuery,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      }),
    [
      assets,
      prices,
      deferredQuery,
      selectedNetwork,
      zcashSources,
      zcashEnabled,
      zcashNetwork,
      zecPrice
    ]
  )
  if (!networkOptions.some(option => !option.disabled) && (loadingAdditional || additionalError)) {
    return (
      <div className="flex h-full min-h-0 flex-col pt-2">
        {loadingAdditional ? (
          <ListSkeleton label={t('send.loadingTokens')} className="py-2" />
        ) : (
          <TransactionNotice
            message={t('swap.loadTokensFailed')}
            onRetry={() => void onRetry()}
            className="mt-2 px-3 py-2.5"
          />
        )}
      </div>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col pt-2">
      <TokenPicker
        toolbar={toolbar}
        networks={networkOptions.map(option => ({
          id: option.id,
          label: option.label,
          iconChain: option.iconAlias,
          disabledReason: option.disabled ? t('common.comingSoon') : undefined
        }))}
        filter={{
          search: query,
          onSearchChange: setQuery,
          selectedNetwork,
          onNetworkChange: chainId => {
            setSelectedNetwork(chainId)
            if (
              chainId.startsWith('eip155:') &&
              assets.some(
                entry =>
                  entry.chain.chain.id === chainId &&
                  getAssetDomainRaw(entry.asset, 'public') === null
              )
            )
              onRetry(chainId)
          },
          queryKey: filterKey
        }}
        discovery={
          accountScope
            ? {
                scopeKey: `${runtimeNetwork}:${accountScope.walletId}:${accountScope.accountId}`,
                chainIds: selectedNetwork.startsWith('eip155:') ? [selectedNetwork] : [],
                rpcOnly: true,
                onAdded: async () => {
                  await onRetry()
                  return t('send.addedToWallet')
                }
              }
            : undefined
        }
        rows={orderedRows}
        toItem={(row): TokenSelectionItem => {
          if (row.kind === 'zcash') {
            const networkName = zcashNetwork === 'testnet' ? 'Zcash Testnet' : 'Zcash'
            return {
              key: row.key,
              symbol: 'ZEC',
              symbolSuffix: <ZcashFundingBadge source={row.source} />,
              ariaLabel: t('send.sendZec', {
                source: zcashFundingLabels[row.source],
                network: networkName
              }),
              subtitle: networkName,
              icon: (
                <TokenIcon
                  symbol="ZEC"
                  nativeChain="zcash"
                  blockchain="zec"
                  size={32}
                  className="shrink-0"
                />
              ),
              balance: (
                <TokenBalanceDisplay
                  amount={row.amount}
                  symbol="ZEC"
                  priceUsd={row.priceUsd}
                  showSymbol={false}
                />
              )
            }
          }
          const { entry } = row
          const { asset, metadata, source } = entry.asset
          const customToken = asset.kind === 'token' && source === 'user-added'
          const networkName = entry.chain.chain.displayName
          return {
            key: row.key,
            symbol: metadata.symbol,
            symbolSuffix: customToken ? (
              <span className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[9px] text-muted">
                {t('send.customToken')}
              </span>
            ) : undefined,
            ariaLabel: t(customToken ? 'send.sendCustomAsset' : 'send.sendAsset', {
              symbol: metadata.symbol,
              network: networkName
            }),
            subtitle: `${networkName}${customToken ? ` · ${formatSortAddress(asset.reference)}` : ''}`,
            icon: (
              <TokenIcon
                assetId={asset.id}
                symbol={metadata.symbol}
                icon={metadata.iconUrl}
                blockchain={resolveChainIconAlias(
                  entry.chain.chain.family,
                  networkName,
                  entry.chain.chain.id
                )}
                size={32}
                className="shrink-0"
              />
            ),
            balance: (
              <TokenBalanceDisplay
                amount={row.amount}
                symbol={metadata.symbol}
                priceUsd={row.priceUsd}
                showSymbol={false}
              />
            )
          }
        }}
        onSelect={row => {
          if (row.kind === 'zcash') onSelectZcash(row.source)
          else onSelect(row.entry)
        }}
        emptyMessage={t('send.noAssets')}
        loading={loadingAdditional}
        afterRows={
          <>
            {loadingAdditional && (
              <div
                role="status"
                aria-label={t('send.loadNetworks')}
                className="flex animate-pulse items-center gap-3 py-3"
              >
                <div className="size-10 rounded-full bg-card" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-16 rounded bg-card" />
                  <div className="h-2.5 w-28 rounded bg-card/70" />
                </div>
              </div>
            )}
            {additionalError && (
              <TransactionNotice
                message={t('send.moreNetworksUnavailable')}
                onRetry={onRetry}
                className="mt-2 px-3 py-2.5"
              />
            )}
          </>
        }
      />
    </div>
  )
}
