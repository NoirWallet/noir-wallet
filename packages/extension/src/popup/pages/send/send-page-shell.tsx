import { useTranslation } from '@/i18n'
import type { AssetPriceReadModel } from '@/core/prices'
import type { PortfolioReadModel } from '@/core/portfolio'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import {
  sendModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import {
  ConfidentialSendForm,
  type ShieldWithdrawSourcePickerState
} from '@/popup/components/transaction/ConfidentialSendForm'
import { NetworkSendForm } from '@/popup/components/transaction/NetworkSendForm'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { useSettingsStore } from '@/store/settings-store'
import type { FundingSource } from '@/types'
import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import type { SendAsset } from '@/services/send/send-asset-order'
import type { ShieldTokenPickerItem } from '@/services/confidential/shield-transfer'
import type { PublicSendNetworkOption } from '@/services/send/public-send-networks'
import { createCrossChainSendCapabilities } from '@/services/send/cross-chain-send-assets'
import { readEvmSendDestinationSupport } from '@/services/send/evm-send-catalog'
import { parsePublicPrivateSendDraft } from '@/services/confidential/public-private-send-preview'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '@/services/account/account-networks-client'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import { AssetSelection } from '@/popup/pages/send/components/asset-selection'
import { ZcashSendForm } from '@/popup/pages/send/components/zcash-send-form'
import type { SendDomainSession, SendSourcePicker, SendSubmission } from '@/popup/pages/send/types'
import { availableUsdPrice } from '@/popup/pages/send/utils/available-usd-price'

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export function SendPageShell({
  t,
  nearActive,
  shieldReviewing,
  zcashActive,
  zcashReviewing,
  shieldActive,
  availableShieldProviders,
  switchMode,
  shieldBusy,
  zcashBusy,
  returnToEntry,
  sourcePicker,
  dismissSourcePicker,
  sendEntryKey,
  shieldPickerRows,
  zecShieldEntry,
  nearPicker,
  currentSession,
  selectZcash,
  setDomainSession,
  preferenceScope,
  zecAssetId,
  setSourcePicker,
  loadingSendAssets,
  assets,
  visibleModel,
  handleShieldStateChange,
  publicModeRequest,
  switchSource,
  startCrossChainSend,
  effectiveWalletId,
  effectiveAccountId,
  handleNearSourceOptions,
  confidentialEnabled,
  zcashFundingSelection,
  handleZcashStateChange,
  zcashNetworkOption,
  zcashDestinationNetworks,
  selectNativePublicNetwork,
  assetSelectionProps,
  selectAssetFromPublicZcash,
  accountLoading,
  contextChanging,
  requestedZcashProvider,
  formSelection,
  assetPickerOpen,
  formCatalogAccount,
  accountCatalog,
  setAssetPickerState,
  shieldModeRequest,
  requestDestinationCache,
  destinationNetworks,
  selectDestinationNetwork,
  assetPrices,
  canFundPrivate,
  navigate,
  returnDraft,
  publicPrivateDraft,
  setSubmission,
  accountCatalogLoading,
  refreshAccountCatalog,
  currentReturnedDraft,
  onchainFormKey,
  entryScopeValid,
  requestedAssetId,
  requestedSourceMode,
  searchParamsMode,
  showPublicAssetPicker,
  dismissAssetPicker,
  selectReturnedSource,
  preparingRequestedAsset
}: {
  readonly t: ReturnType<typeof useTranslation>['t']
  readonly nearActive: boolean
  readonly shieldReviewing: boolean
  readonly zcashActive: boolean
  readonly zcashReviewing: boolean
  readonly shieldActive: boolean
  readonly availableShieldProviders: readonly ShieldProvider[]
  readonly switchMode: (mode: 'public' | 'private' | 'shield') => void
  readonly shieldBusy: boolean
  readonly zcashBusy: boolean
  readonly returnToEntry: () => void
  readonly sourcePicker: SendSourcePicker | null
  readonly dismissSourcePicker: () => void
  readonly sendEntryKey: string
  readonly shieldPickerRows: readonly ShieldTokenPickerItem[]
  readonly zecShieldEntry: boolean
  readonly nearPicker: ShieldWithdrawSourcePickerState | null
  readonly currentSession: SendDomainSession
  readonly selectZcash: (source: FundingSource) => void
  readonly setDomainSession: (session: SendDomainSession) => void
  readonly preferenceScope: string | null
  readonly zecAssetId: string
  readonly setSourcePicker: (value: SendSourcePicker | null) => void
  readonly loadingSendAssets: boolean
  readonly assets: readonly SendAsset[]
  readonly visibleModel: PortfolioReadModel | null
  readonly handleShieldStateChange: (next: {
    readonly reviewing: boolean
    readonly busy: boolean
  }) => void
  readonly publicModeRequest: number
  readonly switchSource: (
    sourceMode: 'main' | 'shield',
    assetId: string | null,
    recipient: string,
    networkId?: string,
    amount?: string,
    selectedAsset?: SendAsset
  ) => void
  readonly startCrossChainSend: (draft: {
    sourceAssetId: string
    destinationAssetId: string | null
    destinationChainId: string
    recipient: string
    amount: string
  }) => void
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly handleNearSourceOptions: (value: ShieldWithdrawSourcePickerState) => void
  readonly confidentialEnabled: boolean
  readonly zcashFundingSelection: {
    key: string
    source: FundingSource
    revision: number
    resetDraft: boolean
  } | null
  readonly handleZcashStateChange: (next: {
    readonly reviewing: boolean
    readonly busy: boolean
  }) => void
  readonly zcashNetworkOption: {
    readonly chainId: string
    readonly name: string
    readonly icon: string
    readonly switchesAsset: boolean
  } | null
  readonly zcashDestinationNetworks: readonly { id: string; name: string; icon: string }[]
  readonly selectNativePublicNetwork: (chainId: string) => Promise<void>
  readonly assetSelectionProps: {
    accountScope: ActiveAccountIdentity | null
    assets: readonly SendAsset[]
    zcashSources: readonly FundingSourceOption[]
    zcashEnabled: boolean
    zcashNetwork: 'mainnet' | 'testnet'
    zecPrice: number
    prices: AssetPriceReadModel | null
    loadingAdditional: boolean
    additionalError: boolean
    onRetry: (chainId?: string) => Promise<void>
  }
  readonly selectAssetFromPublicZcash: (asset: SendAsset) => void
  readonly accountLoading: boolean
  readonly contextChanging: boolean
  readonly requestedZcashProvider: boolean
  readonly formSelection: SendAsset | null
  readonly assetPickerOpen: boolean
  readonly formCatalogAccount: AccountNetworksView | null
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly setAssetPickerState: (state: {
    key: string
    open: boolean
    resumeCrossChain?: {
      sourceAssetId: string
      destinationAssetId: string | null
      destinationChainId: string
      recipient: string
      amount: string
    }
    draft?: {
      recipient: string
      amount: string
      destinationAssetId: string | null
      destinationChainId: string
    }
  }) => void
  readonly shieldModeRequest: number
  readonly requestDestinationCache: (updater: (attempt: number) => number) => void
  readonly destinationNetworks: readonly PublicSendNetworkOption[]
  readonly selectDestinationNetwork: (
    destinationChainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => void | Promise<void>
  readonly assetPrices: AssetPriceReadModel | null
  readonly canFundPrivate: boolean
  readonly navigate: (path: string, options?: { replace?: boolean }) => void
  readonly returnDraft:
    | {
        sourceAssetId: string
        destinationAssetId: string | null
        destinationChainId: string
        recipient: string
        amount: string
      }
    | undefined
  readonly publicPrivateDraft: ReturnType<typeof parsePublicPrivateSendDraft>
  readonly setSubmission: (submission: SendSubmission | null) => void
  readonly accountCatalogLoading: boolean
  readonly refreshAccountCatalog: () => Promise<void>
  readonly currentReturnedDraft: { revision: number } | null
  readonly onchainFormKey: string
  readonly entryScopeValid: boolean
  readonly requestedAssetId: string | null
  readonly requestedSourceMode: string | null
  readonly searchParamsMode: string | null
  readonly showPublicAssetPicker: boolean
  readonly dismissAssetPicker: () => void
  readonly selectReturnedSource: (asset: SendAsset | null, zcashSource?: FundingSource) => void
  readonly preparingRequestedAsset: boolean
}) {
  const walletMode = 'public'
  return (
    <>
      {!(nearActive && shieldReviewing) && !(zcashActive && zcashReviewing) && (
        <PageHeader
          title={
            <TransactionModeDropdown
              action="Send"
              labels={sendModeLabels}
              value={shieldActive ? 'shield' : 'public'}
              options={availableShieldProviders.length > 0 ? ['public', 'shield'] : ['public']}
              onChange={switchMode}
              disabled={shieldBusy || shieldReviewing || zcashBusy || zcashReviewing}
            />
          }
          showBack
          backDisabled={shieldBusy || zcashBusy}
          rightContent={
            (shieldActive || !zcashActive) && (
              <SwapSettingsButton disabled={shieldBusy || zcashBusy} />
            )
          }
          onBack={returnToEntry}
        />
      )}
      {sourcePicker && (
        <TokenSelectorDialog open onOpenChange={open => !open && dismissSourcePicker()}>
          <div className="flex h-full min-h-0 flex-col pt-2">
            <ShieldTokenPicker
              key={sendEntryKey}
              rows={shieldPickerRows}
              policy={zecShieldEntry ? 'all' : 'funded'}
              balancesHidden={nearPicker?.balancesHidden ?? false}
              selectedKey={
                currentSession.shieldProvider === 'zcash-shield'
                  ? 'zcash:shielded'
                  : nearPicker?.selectedAssetId
              }
              onSelect={item => {
                if (item.zcashFundingSource) selectZcash(item.zcashFundingSource)
                else {
                  if (!nearPicker) return
                  nearPicker.onSelect(item.assetId)
                  setDomainSession({
                    ...currentSession,
                    source: 'shield',
                    shieldProvider: 'near-confidential'
                  })
                }
                if (preferenceScope && item.assetId === zecAssetId) {
                  useSettingsStore
                    .getState()
                    .setConfidentialZecSend(preferenceScope, !item.zcashFundingSource)
                }
                setSourcePicker(null)
              }}
              emptyMessage={t('common.noTokens')}
              loading={loadingSendAssets}
            />
          </div>
        </TokenSelectorDialog>
      )}
      {currentSession.shieldEntry && (
        <div
          hidden={!nearActive}
          className={nearActive ? 'flex min-h-0 flex-1 flex-col' : undefined}
        >
          <ConfidentialSendForm
            key={sendEntryKey}
            active={nearActive}
            entry={currentSession.shieldEntry}
            model={visibleModel ?? null}
            initialAsset={
              assets.find(item => item.asset.asset.id === currentSession.shieldEntry?.assetId)
                ?.asset ?? null
            }
            onStateChange={handleShieldStateChange}
            publicModeRequest={publicModeRequest}
            onSelectPublic={(assetId, recipient, amount, destinationAssetId) => {
              if (
                assetId &&
                destinationAssetId &&
                assetId !== destinationAssetId &&
                effectiveWalletId &&
                effectiveAccountId
              ) {
                switchSource('main', assetId, recipient, undefined, amount)
                startCrossChainSend({
                  sourceAssetId: assetId,
                  destinationAssetId,
                  destinationChainId: destinationAssetId.split('/')[0],
                  recipient,
                  amount
                })
              } else switchSource('main', assetId, recipient, undefined, amount)
            }}
            onOpenSourcePicker={() => setSourcePicker({})}
            onSourcePickerState={handleNearSourceOptions}
            sourceSelectorActive={Boolean(sourcePicker) && confidentialEnabled}
          />
        </div>
      )}
      {currentSession.zcashVisited && (
        <ZcashSendForm
          key={sendEntryKey}
          active={zcashActive}
          onOpenSourcePicker={
            shieldActive && zecShieldEntry && confidentialEnabled
              ? () => setSourcePicker({})
              : undefined
          }
          initialFundingSource={currentSession.zcashInitialFundingSource}
          fundingSourceSelection={
            zcashFundingSelection?.key === sendEntryKey ? zcashFundingSelection : null
          }
          onStateChange={handleZcashStateChange}
          destinationNetworks={!shieldActive && zcashNetworkOption ? zcashDestinationNetworks : []}
          onSelectDestinationNetwork={selectNativePublicNetwork}
          renderAssets={(receiverControl, close, selectFundingSource) => (
            <AssetSelection
              {...assetSelectionProps}
              toolbar={receiverControl || undefined}
              onSelectZcash={source => {
                if (shieldActive || source === 'shielded') selectZcash(source)
                else selectFundingSource(source)
                close()
              }}
              onSelect={asset => {
                selectAssetFromPublicZcash(asset)
                close()
              }}
            />
          )}
        />
      )}
      {shieldActive &&
        !sourcePicker &&
        !accountLoading &&
        !contextChanging &&
        currentSession.shieldProvider === 'zcash-shield' &&
        !currentSession.zcashVisited && (
          <div className="page-content px-4 pt-4">
            <TransactionNotice
              message={
                requestedZcashProvider
                  ? t('send.shieldZecUnavailable')
                  : t('send.shieldUnavailable')
              }
            />
          </div>
        )}
      {currentSession.publicVisited && formSelection && !currentSession.publicZcash && (
        <div className={shieldActive || assetPickerOpen ? 'hidden' : 'contents'}>
          {formSelection.chain.chain.family === 'evm' && visibleModel ? (
            requestedSourceMode === 'private' ? null : formCatalogAccount ? (
              <NetworkSendForm
                family="evm"
                key={onchainFormKey}
                active={!shieldActive && !assetPickerOpen}
                walletMode={walletMode}
                catalogAccount={formCatalogAccount}
                catalog={accountCatalog}
                onSelectAsset={draft =>
                  setAssetPickerState({
                    key: sendEntryKey,
                    open: true,
                    draft: {
                      ...draft,
                      destinationAssetId: formSelection.asset.asset.id,
                      destinationChainId: formSelection.chain.chain.id
                    }
                  })
                }
                onSelectShield={(recipient, amount) =>
                  switchSource(
                    'shield',
                    formSelection.asset.asset.id,
                    recipient,
                    formSelection.chain.chain.id,
                    amount
                  )
                }
                shieldModeRequest={shieldModeRequest}
                onOpenDestinationNetworks={() => requestDestinationCache(attempt => attempt + 1)}
                destinationNetworks={destinationNetworks}
                onSelectDestinationNetwork={selectDestinationNetwork}
                selection={formSelection}
                portfolio={visibleModel}
                priceUsd={availableUsdPrice(formSelection.asset, assetPrices)}
                sourceMode="main"
                onFundPrivate={
                  canFundPrivate
                    ? () =>
                        navigate(
                          `/transfer?${new URLSearchParams({
                            assetId: formSelection.asset.asset.id,
                            from: 'public',
                            to: 'private',
                            intent: 'deposit',
                            mode: walletMode
                          })}`
                        )
                    : undefined
                }
                initialRecipient={
                  returnDraft?.recipient ??
                  (/^0x[0-9a-fA-F]{40}$/.test(currentSession.publicRecipient)
                    ? currentSession.publicRecipient
                    : undefined)
                }
                initialAmount={returnDraft?.amount ?? currentSession.publicAmount}
                initialDraft={publicPrivateDraft ?? undefined}
                onSubmitted={value => setSubmission({ family: 'evm', value })}
              />
            ) : (
              <div className="px-4 py-6">
                {accountCatalogLoading ? (
                  <ListSkeleton rows={1} label={t('portfolio.loadingAccount')} />
                ) : (
                  <TransactionNotice
                    message={t('portfolio.accountLoadFailed')}
                    onRetry={() => void refreshAccountCatalog()}
                  />
                )}
              </div>
            )
          ) : formSelection?.chain.chain.family === 'bitcoin' ||
            formSelection?.chain.chain.family === 'solana' ||
            formSelection?.chain.chain.family === 'near' ? (
            <NetworkSendForm
              key={onchainFormKey}
              family={formSelection.chain.chain.family}
              accountContext={{
                scope: assetSelectionProps.accountScope,
                catalog: accountCatalog,
                loading: accountLoading
              }}
              active={!shieldActive && !assetPickerOpen}
              selection={formSelection}
              initialRecipient={returnDraft?.recipient ?? publicPrivateDraft?.recipient}
              initialAmount={returnDraft?.amount ?? publicPrivateDraft?.amount}
              initialSendPrivately={
                publicPrivateDraft?.sendPrivately ??
                (entryScopeValid &&
                  !currentReturnedDraft &&
                  requestedAssetId === formSelection.asset.asset.id &&
                  searchParamsMode === 'private')
              }
              destinationNetworks={destinationNetworks.map(
                ({ chainId, switchesAsset, ...option }) => {
                  if (switchesAsset) return { ...option, id: chainId }
                  const support = readEvmSendDestinationSupport({
                    sourceAssetId: formSelection.asset.asset.id,
                    destinationChainId: chainId,
                    capabilities: crossChainCapabilities
                  })
                  return {
                    ...option,
                    id: chainId,
                    disabled:
                      chainId !== formSelection.chain.chain.id && support.status === 'unavailable',
                    note:
                      chainId === formSelection.chain.chain.id ? undefined : support.disabledReason
                  }
                }
              )}
              onSelectDestinationNetwork={selectDestinationNetwork}
              onSelectAsset={
                formSelection.chain.chain.family === 'near'
                  ? draft =>
                      setAssetPickerState({
                        key: sendEntryKey,
                        open: true,
                        draft: {
                          ...draft,
                          destinationAssetId: formSelection.asset.asset.id,
                          destinationChainId: formSelection.chain.chain.id
                        }
                      })
                  : undefined
              }
              onSubmitted={setSubmission}
            />
          ) : null}
        </div>
      )}
      {showPublicAssetPicker && (
        <TokenSelectorDialog open onOpenChange={open => !open && dismissAssetPicker()}>
          <AssetSelection
            key={sendEntryKey}
            {...assetSelectionProps}
            onSelectZcash={source => selectReturnedSource(null, source)}
            onSelect={asset => selectReturnedSource(asset)}
          />
        </TokenSelectorDialog>
      )}
      {!shieldActive && preparingRequestedAsset && (
        <div className="page-content !px-4 pt-4">
          <ListSkeleton label={t('send.loadingAsset')} />
        </div>
      )}
    </>
  )
}
