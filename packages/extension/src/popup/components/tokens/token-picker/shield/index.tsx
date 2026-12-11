import { useMemo } from 'react'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useActiveZcashBalance, usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { TokenPickerPolicy } from '@/popup/services/token-selector-visibility'
import { TokenPicker } from '../index'
import { ShieldReceivePicker } from './receive'
import {
  listShieldTokenPickerEntries,
  shieldPickerAssetBalance,
  type ShieldPickerQuery,
  type ShieldTokenPickerPurpose,
  type ShieldTokenPickerSelection,
  type ShieldSwapPickerQuery,
  type ShieldTransferPickerQuery
} from '@/popup/pages/shield/model/token-picker-model'

export type {
  ShieldTokenPickerPurpose,
  ShieldTokenPickerSelection,
  ShieldSwapPickerQuery,
  ShieldTransferPickerQuery
} from '@/popup/pages/shield/model/token-picker-model'

export function ShieldTokenPicker({
  purpose,
  selectedKey,
  excludedAssetId,
  swap,
  transfer,
  onSelect,
  emptyAction,
  emptyMessage = 'No tokens found',
  initialNetwork = 'all'
}: {
  readonly purpose: ShieldTokenPickerPurpose
  readonly selectedKey?: string
  readonly excludedAssetId?: string
  readonly swap?: ShieldSwapPickerQuery
  readonly transfer?: ShieldTransferPickerQuery
  readonly onSelect: (selection: ShieldTokenPickerSelection) => void
  readonly emptyAction?: { readonly label: string; readonly onClick: () => void }
  readonly emptyMessage?: string
  readonly initialNetwork?: string
}) {
  if (purpose === 'receive') {
    return <ShieldReceivePicker selectedKey={selectedKey} onSelect={onSelect} />
  }
  return (
    <ShieldAssetPicker
      purpose={purpose}
      selectedKey={selectedKey}
      excludedAssetId={excludedAssetId}
      swap={swap}
      transfer={transfer}
      onSelect={onSelect}
      emptyAction={emptyAction}
      emptyMessage={emptyMessage}
      initialNetwork={initialNetwork}
    />
  )
}

function ShieldAssetPicker({
  purpose,
  selectedKey,
  excludedAssetId,
  swap,
  transfer,
  onSelect,
  emptyAction,
  emptyMessage,
  initialNetwork
}: {
  readonly purpose: Exclude<ShieldTokenPickerPurpose, 'receive'>
  readonly selectedKey?: string
  readonly excludedAssetId?: string
  readonly swap?: ShieldSwapPickerQuery
  readonly transfer?: ShieldTransferPickerQuery
  readonly onSelect: (selection: ShieldTokenPickerSelection) => void
  readonly emptyAction?: { readonly label: string; readonly onClick: () => void }
  readonly emptyMessage: string
  readonly initialNetwork: string
}) {
  const ready = useTokenSelectorReady()
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const keySource = useWalletStore(
    state => state.wallets.find(wallet => wallet.id === state.currentWalletId)?.keySource
  )
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const { activeAccount } = useActiveAccountNetworks()
  const portfolio = usePortfolioSnapshot(walletId, accountId, {
    enabled: ready,
    refreshConfidential: purpose !== 'quick-shield'
  })
  const catalog = useSwapTokenCatalog(ready)
  const prices = useAssetPrices(network, ready)
  const zcashBalance = useActiveZcashBalance()
  const query = useMemo<ShieldPickerQuery>(
    () => ({ purpose, excludedAssetId, swap, transfer }),
    [purpose, excludedAssetId, swap, transfer]
  )
  const entries = useMemo(
    () =>
      ready
        ? listShieldTokenPickerEntries(
            {
              network,
              account: activeAccount,
              portfolio: portfolio.model,
              catalog: catalog ?? [],
              prices,
              zcashBalance,
              keySource,
              enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
            },
            query
          )
        : [],
    [
      ready,
      network,
      activeAccount,
      portfolio.model,
      catalog,
      prices,
      zcashBalance,
      keySource,
      query
    ]
  )
  const byKey = useMemo(
    () => new Map(entries.map(entry => [entry.selection.key, entry.selection])),
    [entries]
  )
  const policy = pickerPolicy(purpose, transfer)
  const loading = !ready || catalog === null || portfolio.status === 'loading'
  return (
    <TokenPicker
      rows={entries.map(entry => entry.asset)}
      selectedKey={selectedKey}
      balancesHidden={balancesHidden}
      loading={loading}
      initialNetwork={initialNetwork}
      emptyMessage={emptyMessage}
      emptyAction={emptyAction}
      visibility={policy ? { policy, balance: shieldPickerAssetBalance } : undefined}
      onSelect={asset => {
        const selection = byKey.get(asset.key)
        if (selection) onSelect(selection)
      }}
    />
  )
}

function pickerPolicy(
  purpose: ShieldTokenPickerPurpose,
  transfer: ShieldTransferPickerQuery | undefined
): TokenPickerPolicy | undefined {
  if (purpose === 'send' || purpose === 'quick-shield') return 'funded'
  if (purpose !== 'transfer') return undefined
  if (transfer?.direction === 'unshield' || transfer?.intent === 'withdraw') return 'withdrawal'
  if (!transfer?.receive && (transfer?.direction || transfer?.intent)) return 'grouped'
  return undefined
}
