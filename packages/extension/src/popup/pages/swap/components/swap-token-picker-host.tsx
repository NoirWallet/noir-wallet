import { useTranslation } from '@/i18n'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import {
  getSwapDisplayChains,
  getUnavailableSwapNetworks
} from '@/services/swap/swap-catalog-loading'
import { formatChainName } from '@/lib/format'
import { SwapTokenSelector } from '@/popup/pages/swap/components/swap-token-selector'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { useSwapTokenPickers } from '@/popup/pages/swap/hooks/use-swap-token-pickers'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'
import { shieldTokenSelectionItem } from '@/popup/components/tokens/ShieldTokenPicker'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import { shieldTokenPickerBalance } from '@/services/confidential/shield-transfer'
import type { TokenSelectorExtraItem } from '@/popup/pages/swap/components/swap-catalog-token-picker'
import { isZecToken } from '@/services/swap/intents/intents-api'
import {
  isOrdinarySwapDestinationEnabled,
  isOrdinarySwapSourceCatalogToken,
  resolveSwapSelectorBalanceMode
} from '@/services/swap/swap-page-model'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useZcashBalance, useZcashFundingOptions } from '@/popup/hooks/usePortfolioSnapshot'
import { getQuoteDepositCapabilities } from '@/services/swap/quote-deposit-transfer-client'

export function SwapTokenPickerHost() {
  const { t } = useTranslation()
  const { picker, pickerKind, close, selectCatalog, selectShield } = useSwapTokenPickers()
  const sourceTokens = useSwapPageStore(state => state.sourceTokens)
  const destinationTokens = useSwapPageStore(state => state.destinationTokens)
  const shieldPickerRows = useSwapPageStore(state => state.shieldPickerRows)
  const tokenIn = useSwapPageStore(state => state.tokenIn)
  const tokenOut = useSwapPageStore(state => state.tokenOut)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const enabledChains = useSwapPageStore(state => state.enabledChains)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effectiveAccount?.walletId ?? null
  const accountId = effectiveAccount?.accountId ?? null
  const walletSourcesScope =
    walletId && accountId
      ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
      : null
  const zcashBalance = useZcashBalance(currentNetwork, walletId, accountId)
  const depositCapabilities = getQuoteDepositCapabilities(activeAccount, currentNetwork)
  const zcashOptions = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    depositCapabilities.zcash.keySource,
    currentNetwork,
    depositCapabilities.zcash.bonsai
  )
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const zecSourceRows = useSwapPageStore(state => state.zecSourceRows)
  const zecDestinationRows = useSwapPageStore(state => state.zecDestinationRows)
  const zecDestinationType = useSwapPageStore(state => state.zecDestinationType)
  const domain = useSwapPageStore(state => state.domain)
  const privatePath = useSwapPageStore(state => state.privatePath)
  const fundingSource = useSwapPageStore(state => state.fundingSource)
  const isZecSource = useSwapPageStore(state => state.isZecSource)
  const sessionSelection = useSwapPageStore(state => state.session.selection)
  const open = picker !== null
  const selected = picker === 'in' ? tokenIn : tokenOut
  const tokens = picker === 'in' ? sourceTokens : destinationTokens
  const extraItems: readonly TokenSelectorExtraItem[] =
    picker === 'in'
      ? sortTokenPickerRows(
          zecSourceRows.filter(
            row => domain !== 'private' || row.zcashFundingSource === 'shielded'
          ),
          shieldTokenPickerBalance,
          'all'
        ).map(row => ({
          ...shieldTokenSelectionItem(row, balancesHidden),
          blockchain: 'zec',
          searchTerms: row.searchTerms,
          selected: isZecSource && row.zcashFundingSource === fundingSource,
          onSelect: () => {
            getSwapPageActions().selectZecSource(row.zcashFundingSource)
          }
        }))
      : []
  const selectorBalanceMode = picker
    ? resolveSwapSelectorBalanceMode({
        purpose: picker,
        sourceMode: domain === 'private' ? 'private' : 'main',
        destinationMode: domain === 'private' ? 'private' : 'main',
        isPrivateFunding: domain === 'shield',
        externalRecipient: false
      })
    : null
  const selectorZcashFundingSource =
    picker === 'in'
      ? (fundingSource ?? 'shielded')
      : domain === 'private' || domain === 'shield'
        ? 'shielded'
        : zecDestinationType
  const zcashAvailable =
    picker === 'in'
      ? (zcashOptions.find(option => option.type === selectorZcashFundingSource)?.available ??
        getFundingBalance(zcashBalance, selectorZcashFundingSource).available)
      : getFundingBalance(zcashBalance, selectorZcashFundingSource).available
  const hasManagedZcashDestination = Boolean(
    currentAccount?.addresses.shielded &&
    currentAccount.addresses.transparent &&
    currentWalletId === activeAccount?.walletId &&
    currentAccountId === activeAccount.accountId &&
    activeAccount.networks.some(network => network.chain.family === 'zcash')
  )

  if (pickerKind === 'shield') {
    return (
      <TokenSelectorDialog open={open} onOpenChange={next => !next && close()}>
        {open && (
          <ShieldTokenPicker
            rows={shieldPickerRows}
            spotPriceNetwork={currentNetwork}
            policy="grouped"
            balancesHidden={balancesHidden}
            selectedKey={
              picker === 'in' && privatePath === 'native-zec'
                ? (zecSourceRows.find(
                    row =>
                      row.zcashFundingSource === fundingSource &&
                      (sessionSelection?.kind !== 'native-zec' ||
                        !sessionSelection.address ||
                        row.option.address === sessionSelection.address)
                  )?.key ?? selected?.assetId)
                : selected?.assetId
            }
            onSelect={({ key }) => selectShield(key)}
          />
        )}
      </TokenSelectorDialog>
    )
  }

  return (
    <TokenSelectorDialog open={open} onOpenChange={next => !next && close()}>
      {open && picker && (
        <SwapTokenSelector
          scopeNetwork={currentNetwork}
          spotPriceNetwork={currentNetwork}
          openingWalletPointer={{ walletId: currentWalletId, accountId: currentAccountId }}
          accountScope={effectiveAccount}
          onScopeInvalidated={close}
          initialTokens={tokens}
          catalogDirection={picker === 'in' ? 'from' : 'cross-chain-to'}
          balanceScope={
            walletSourcesScope && walletId && accountId && selectorBalanceMode
              ? {
                  scopeKey: walletSourcesScope,
                  walletId,
                  accountId,
                  receiveTargets: null,
                  zcashAvailable,
                  executionMode: selectorBalanceMode
                }
              : undefined
          }
          availableNetworks={getSwapDisplayChains(enabledChains ?? []).map(chain => ({
            id: chain.blockchain,
            label: formatChainName(chain.blockchain),
            iconChain: chain.blockchain
          }))}
          unavailableNetworks={getUnavailableSwapNetworks()}
          selectedToken={selected ?? undefined}
          extraItems={extraItems}
          filterLocalTokens={
            domain === 'shield'
              ? undefined
              : picker === 'out'
                ? tokens =>
                    tokens.filter(token =>
                      isOrdinarySwapDestinationEnabled(token, enabledChains, currentNetwork)
                    )
                : tokens =>
                    tokens.filter(token =>
                      isOrdinarySwapSourceCatalogToken(token, {
                        zecSourceRowCount: zecSourceRows.length,
                        hasManagedZcashDestination
                      })
                    )
          }
          resolveItems={
            picker === 'out' && domain !== 'shield'
              ? catalogTokens => {
                  const zec = catalogTokens.find(isZecToken)
                  if (!zec) return { tokens: catalogTokens, extraItems: [] }
                  const rows =
                    !isZecSource && zecDestinationRows.length > 0
                      ? zecDestinationRows.filter(
                          row => domain !== 'private' || row.zcashFundingSource === 'shielded'
                        )
                      : []
                  return {
                    tokens: rows.length
                      ? catalogTokens.filter(token => !isZecToken(token))
                      : catalogTokens,
                    extraItems: sortTokenPickerRows(rows, shieldTokenPickerBalance, 'all').map(
                      row => ({
                        ...shieldTokenSelectionItem(row, balancesHidden),
                        blockchain: 'zec',
                        searchTerms: row.searchTerms,
                        selected:
                          Boolean(tokenOut && isZecToken(tokenOut)) &&
                          zecDestinationType === row.zcashFundingSource,
                        onSelect: () => {
                          getSwapPageActions().selectZecDestination(row.zcashFundingSource)
                        }
                      })
                    )
                  }
                }
              : undefined
          }
          emptyMessage={picker === 'in' ? t('swap.noSource') : t('swap.noDestination')}
          loadTokens={(filter, onTokens, isCancelled) =>
            getSwapPageActions().loadCatalogTokens(filter, onTokens, isCancelled)
          }
          onSelect={token => {
            selectCatalog(token)
            getSwapPageActions().applyCatalogToken(picker, token)
          }}
        />
      )}
    </TokenSelectorDialog>
  )
}
