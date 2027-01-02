import { useTranslation } from '@/i18n'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import { useSettingsStore } from '@/store/settings-store'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import {
  getSwapDisplayChains,
  getUnavailableSwapNetworks
} from '@/services/swap/swap-catalog-loading'
import { formatChainName } from '@/lib/format'
import { SwapTokenSelector } from '@/popup/pages/swap/components/swap-token-selector'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'
import { shieldTokenSelectionItem } from '@/popup/components/tokens/ShieldTokenPicker'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import { shieldTokenPickerBalance } from '@/services/shield/transfer'
import type { TokenSelectorExtraItem } from '@/popup/pages/swap/components/swap-catalog-token-picker'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { resolveSwapSelectorBalanceMode } from '@/services/swap/swap-page-model'

export function SwapTokenPicker({ actions }: { readonly actions: SwapInteractions }) {
  const { t } = useTranslation()
  const picker = useSwapWorkflowState(state => state.picker)
  const pickerKind = useSwapWorkflowState(state => state.pickerKind)
  const patch = useSwapWorkflowState(state => state.patch)
  const close = () => patch({ picker: null })
  const sourceTokens = useSwapWorkflowState(state => state.sourceTokens)
  const destinationTokens = useSwapWorkflowState(state => state.destinationTokens)
  const shieldPickerRows = useSwapWorkflowState(state => state.shieldPickerRows)
  const shieldPickerSelectedKey = useSwapWorkflowState(state => state.shieldPickerSelectedKey)
  const tokenIn = useSwapWorkflowState(state => state.tokenIn)
  const tokenOut = useSwapWorkflowState(state => state.tokenOut)
  const {
    currentNetwork,
    currentWalletId,
    currentAccountId,
    effective: effectiveAccount,
    walletId,
    accountId,
    walletSourcesScope,
    zcashBalance
  } = useSwapAccount()
  const enabledChains = useSwapWorkflowState(state => state.enabledChains)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const zecSourceRows = useSwapWorkflowState(state => state.zecSourceRows)
  const zecDestinationRows = useSwapWorkflowState(state => state.zecDestinationRows)
  const zecDestinationType = useSwapWorkflowState(state => state.zecDestinationType)
  const domain = useSwapWorkflowState(state => state.domain)
  const privatePath = useSwapWorkflowState(state => state.privatePath)
  const fundingSource = useSwapWorkflowState(state => state.fundingSource)
  const isZecSource = useSwapWorkflowState(state => state.isZecSource)
  const selectedZecSource = useSwapWorkflowState(state => state.selectedZecSource)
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
          selected: isZecSource && row.key === selectedZecSource?.key,
          onSelect: () => {
            actions.selectZecSource(row.zcashFundingSource, row.option.address)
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
      ? (selectedZecSource?.option.available ?? '0')
      : getFundingBalance(zcashBalance, selectorZcashFundingSource).available

  if (pickerKind === 'shield') {
    return (
      <TokenSelectorDialog open={open} onOpenChange={next => !next && close()}>
        {open && (
          <ShieldTokenPicker
            rows={shieldPickerRows}
            spotPriceNetwork={currentNetwork}
            policy={privatePath === 'native-zec' ? 'all' : 'grouped'}
            balancesHidden={balancesHidden}
            selectedKey={shieldPickerSelectedKey}
            onSelect={({ key }) => actions.applyShieldPickerKey(picker, key)}
          />
        )}
      </TokenSelectorDialog>
    )
  }

  return (
    <TokenSelectorDialog position="bottom" open={open} onOpenChange={next => !next && close()}>
      {open && picker && (
        <SwapTokenSelector
          enableTokenSearch={domain === 'public'}
          scopeNetwork={currentNetwork}
          spotPriceNetwork={currentNetwork}
          zcashFundingSource={selectorZcashFundingSource}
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
          unavailableNetworks={getUnavailableSwapNetworks(enabledChains)}
          selectedToken={selected ?? undefined}
          extraItems={extraItems}
          filterLocalTokens={tokens => actions.filterCatalogTokens(picker, tokens)}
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
                          actions.selectZecDestination(row.zcashFundingSource)
                        }
                      })
                    )
                  }
                }
              : undefined
          }
          emptyMessage={picker === 'in' ? t('swap.noSource') : t('swap.noDestination')}
          loadTokens={(filter, onTokens, isCancelled) =>
            actions.loadCatalogTokens(picker, filter, onTokens, isCancelled)
          }
          onSelect={token => actions.applyCatalogToken(picker, token)}
        />
      )}
    </TokenSelectorDialog>
  )
}
