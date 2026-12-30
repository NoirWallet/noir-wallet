import { useTranslation } from '@/i18n'
import { MARKET_ASSETS } from '@/config/asset-market-assets'
import { Icon } from '@iconify/react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import type { PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { formatSortAddress } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { TokenSelectionItem } from '@/popup/components/tokens/TokenPicker'
import { TokenPicker } from '@/popup/components/tokens/TokenPicker'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { needsHardwareWalletTab } from '@/popup/services/shield-hardware-tab'
import { usesWalletSigning } from '@/popup/services/wallet-signing'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import {
  sendModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenBalanceDisplay } from '@/popup/components/tokens/TokenBalanceDisplay'
import {
  useZcashFundingLabels,
  ZcashFundingBadge,
  ZcashFundingLabel
} from '@/popup/components/zcash/ZcashFundingBadge'
import { isFundingSource } from '@/core/zcash/address'
import type { EvmTransferSubmission } from '@/popup/services/evm-wallet-client'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import {
  getFundingSourceUnavailableReason,
  type FundingSourceOption
} from '@/core/wallet/funding-source'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { FundingSource } from '@/types'
import { getAssetDomainRaw, type ShieldProvider } from '@/popup/services/asset-domains'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { NearConfidentialFeeChoice } from '@/popup/components/transaction/NearConfidentialFeeChoice'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import {
  selectZecSendAlternatives,
  selectZecShieldSendProvider
} from '@/popup/services/shield-action-selection'
import {
  ConfidentialSendForm,
  type ShieldWithdrawEntry,
  type ShieldWithdrawSourcePickerState
} from '@/popup/components/transaction/ConfidentialSendForm'
import { OnchainTransactionResult } from './OnchainTransactionResult'
import {
  NetworkSendForm,
  type SendTransferSubmission
} from '@/popup/components/transaction/NetworkSendForm'
import { SendFormLayout, SendFormSlot } from '@/popup/components/transaction/SendFormLayout'
import { SendFormActions } from '@/popup/components/transaction/SendInputCards'
import { openModal } from '@/popup/provider/ModalManager'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/popup/services/account-networks-client'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { useZcashBalance, useZcashFundingOptions } from '@/popup/hooks/usePortfolioSnapshot'
import { selectZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { offerSaveRecipient } from '@/popup/services/save-recipient-prompt'
import {
  buildSendAssetSelectionModel,
  resolveSendAssetSelection,
  type SendAsset
} from '@/popup/services/send-asset-order'
import { isSelectableChainFamily } from '@/popup/services/chain-selection-availability'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { parsePublicPrivateSendDraft } from '@/popup/services/public-private-send-preview'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  createCrossChainSendCapabilities,
  getCrossChainSendAssetGroup,
  getCrossChainSendDestinationCandidates,
  getCrossChainSendDestinationAssetId,
  listPublicSendRouteChains,
  type CrossChainSendDraft
} from '@/popup/services/cross-chain-send-assets'
import { CrossChainSendAdapter } from '../swap/Swap'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import {
  loadEvmSendDestinationCatalogs,
  readEvmSendDestinationSupport
} from '@/popup/services/evm-send-catalog'
import {
  buildPublicSendDestinationNetworks,
  resolvePublicSendNetworkAction,
  type PublicSendNetworkChain
} from '@/popup/services/public-send-networks'
import {
  getShieldTransferChainIds,
  getZcashTokenPickerChain,
  type ShieldTokenPickerItem
} from '@/popup/services/shield-transfer'
import { homeActivityPath } from '@/lib/wallet-entry'

type SendSubmission =
  | Readonly<{ family: 'evm'; value: EvmTransferSubmission }>
  | SendTransferSubmission

interface SendSourcePicker {
  initial?: boolean
}

interface SendDomainSession {
  key: string
  routeKey: string
  source: 'main' | 'shield'
  publicVisited: boolean
  publicRecipient: string
  publicAmount: string
  shieldEntry: ShieldWithdrawEntry | null
  shieldProvider: ShieldProvider
  zcashVisited: boolean
  publicZcash: boolean
  zcashInitialFundingSource: FundingSource
}

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

function availableUsdPrice(
  asset: PortfolioReadModel['assets'][number],
  prices: AssetPriceReadModel | null
): string | null {
  return findAssetPrice(prices, asset.asset.id)?.priceUsd ?? null
}

function AssetSelection({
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

export function Send({ multiChainEnabled }: { readonly multiChainEnabled: boolean }) {
  const [searchParams] = useSearchParams()
  const requestedSourceMode = searchParams.get('sourceMode') ?? searchParams.get('mode')
  return (
    <SendFormLayout>
      {multiChainEnabled ? (
        <SendAssetFlow requestedSourceMode={requestedSourceMode} />
      ) : requestedSourceMode === 'private' || searchParams.get('source') === 'incognito' ? (
        <PrivateWithdrawStatus />
      ) : (
        <ZcashSendForm
          standalone
          initialFundingSource={
            searchParams.get('sourceMode') === 'shield' ? 'shielded' : 'transparent'
          }
        />
      )}
    </SendFormLayout>
  )
}

function PrivateWithdrawStatus({ loading, onBack }: { loading?: boolean; onBack?: () => void }) {
  const { t } = useTranslation()
  return (
    <>
      <PageHeader title={t('portfolio.withdraw')} showBack onBack={onBack} />
      {loading ? (
        <ListSkeleton rows={1} label={t('portfolio.loadingAccount')} />
      ) : (
        <TransactionNotice message={t('swap.withdrawUnavailable')} />
      )}
    </>
  )
}

function ZcashSendForm({
  standalone = false,
  active = true,
  renderAssets,
  onOpenSourcePicker,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  ...options
}: Omit<NonNullable<Parameters<typeof useZcashTransfer>[0]>, 'shieldReceive'> & {
  readonly standalone?: boolean
  readonly onOpenSourcePicker?: () => void
  readonly renderAssets?: (
    receiverControl: ReactNode,
    close: () => void,
    selectFundingSource: (source: FundingSource) => void
  ) => ReactNode
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string) => void | Promise<void>
}) {
  const transfer = useZcashTransfer({ ...options, active })
  const zcashFundingLabels = useZcashFundingLabels()
  const { funding, recipient, memoField, route, action } = transfer
  const { t } = useTranslation()
  const [destinationPickerOpen, setDestinationPickerOpen] = useState(false)
  const [assetPickerOpen, setAssetPickerOpen] = useState(false)
  const closeAssetPicker = () => setAssetPickerOpen(false)
  const receivers = funding.receivers ?? []
  const receiverControl = receivers.length > 1 && (
    <label className="mt-3 flex min-w-0 items-center gap-2 text-xs text-wallet-field-label">
      <span className="shrink-0">{t('send.sendFrom')}</span>
      <select
        className="h-9 min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-wallet-surface px-2 text-foreground"
        value={funding.selectedReceiver}
        onChange={event => {
          funding.onSelectReceiver(event.target.value)
          closeAssetPicker()
        }}
        disabled={funding.disabled}
      >
        {receivers.map(receiver => (
          <option key={receiver.address} value={receiver.address}>
            {formatSortAddress(receiver.address)} · {receiver.available} ZEC
          </option>
        ))}
      </select>
    </label>
  )
  const canSelectDestination =
    !recipient.restrictedRecipient &&
    funding.source !== 'shielded' &&
    destinationNetworks.length > 1 &&
    onSelectDestinationNetwork
  const recipientError = (recipient.znsInput && recipient.zns.error) || recipient.formatError
  const memoError = !transfer.privacy?.checked && memoField.invalid
  const showRouteNotices =
    !recipientError &&
    !recipient.fundingError &&
    !transfer.amountError &&
    !memoError &&
    !transfer.balanceError
  const globalNotice = transfer.balanceError ?? (showRouteNotices ? route.error : null)
  if (!active) return null

  const selectRecipient = async () => {
    await openModal<string>({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (resolve, close) => (
        <RecipientSelector
          chainId={recipient.chainId}
          sendingAddress={recipient.fromAddress}
          onSelect={(address, name) => {
            recipient.setRecipient(address, name)
            close()
            resolve(address)
          }}
        />
      )
    })
  }

  return (
    <>
      {standalone && (
        <PageHeader
          title={
            transfer.available ? (
              <TransactionModeDropdown
                action="Send"
                labels={zcashFundingLabels}
                value={funding.source}
                options={funding.options
                  .filter(option => !option.disabledReason)
                  .map(option => option.type)}
                onChange={funding.onSelect}
                disabled={funding.disabled}
              />
            ) : (
              t('common.send')
            )
          }
          showBack
          onBack={transfer.available ? transfer.leaveSend : undefined}
          rightContent={
            (!transfer.available || funding.source === 'shielded') && (
              <SwapSettingsButton disabled={funding.disabled} />
            )
          }
        />
      )}
      {transfer.available ? (
        <SendFormSlot
          adapter={{
            recipient: {
              id: 'zcash-send-recipient',
              value: recipient.address,
              onChange: recipient.setRecipient,
              placeholder: t('send.recipientAddress'),
              invalid: Boolean(recipient.fundingError || recipientError),
              onSelectRecipient: selectRecipient,
              network: {
                name: transfer.networkName,
                icon: 'zcash',
                onSelect: canSelectDestination ? () => setDestinationPickerOpen(true) : undefined,
                disabled: funding.disabled
              },
              notice: recipient.fundingError
                ? { message: recipient.fundingError, tone: 'warning' }
                : recipientError
                  ? {
                      message: recipientError,
                      onRetry:
                        recipient.znsInput && recipient.zns.retryable
                          ? recipient.zns.retry
                          : undefined,
                      retrying: recipient.zns.loading
                    }
                  : null,
              feedback: (
                <>
                  {recipient.znsInput && recipient.zns.loading && (
                    <div
                      role="status"
                      aria-label={t('send.resolvingName')}
                      className="mt-1.5 px-1 text-muted"
                    >
                      <Icon
                        icon="lucide:loader-2"
                        width={12}
                        height={12}
                        className="animate-spin"
                        aria-hidden
                      />
                    </div>
                  )}
                  {recipient.znsInput && recipient.zns.address && (
                    <p className="text-primary text-xs mt-1.5 px-1 flex items-center gap-1.5">
                      <Icon icon="lucide:check-circle" width={12} height={12} />
                      {formatSortAddress(recipient.zns.address)}
                    </p>
                  )}
                </>
              )
            },
            amount: {
              testId: 'zcash-amount-card',
              ariaLabel: t('send.assetAmount', { symbol: 'ZEC' }),
              ...transfer.amountField,
              notice: transfer.amountError
                ? { message: transfer.amountError, tone: 'warning' }
                : showRouteNotices
                  ? route.maximumError
                  : null
            },
            memo: recipient.memoAllowed
              ? {
                  id: 'zcash-send-memo',
                  ...memoField,
                  notice: memoError ? { message: t('send.noMemo'), tone: 'warning' } : null
                }
              : undefined,
            asset: {
              symbol: 'ZEC',
              sourceLabel: <ZcashFundingLabel source={funding.source} />,
              networkName: transfer.networkName,
              nativeChain: 'zcash',
              blockchain: 'zec',
              onSelectAsset:
                onOpenSourcePicker ??
                (renderAssets || receiverControl ? () => setAssetPickerOpen(true) : undefined),
              disabled: funding.disabled,
              ariaLabel: t('send.selectZecSource', {
                source: zcashFundingLabels[funding.source],
                network: transfer.networkName
              })
            },
            balance: { value: transfer.balance },
            maximum: transfer.maximum
          }}
          globalNotice={globalNotice}
          footer={
            <>
              <ZcashTransferSyncStatus progress={transfer.sync.progress} />
              <SendFormActions
                {...action}
                privacy={
                  transfer.privacy && {
                    ...transfer.privacy,
                    label: t('send.sendPrivately')
                  }
                }
              />
            </>
          }
        >
          {transfer.feeCoverage ? (
            <NearConfidentialFeeChoice showProvider={false} {...transfer.feeCoverage} />
          ) : null}
          <ZcashTransferRoute
            route={route}
            networkFeeNotice={showRouteNotices ? route.feeError : null}
          />
        </SendFormSlot>
      ) : (
        <div className="flex-1 flex items-center justify-center px-5">
          <p className="text-muted text-center">{t('send.noAccount')}</p>
        </div>
      )}
      {assetPickerOpen && transfer.available && (
        <TokenSelectorDialog
          open
          onOpenChange={open => !open && closeAssetPicker()}
          title={renderAssets ? undefined : t('send.sendFrom')}
        >
          {renderAssets
            ? renderAssets(receiverControl, closeAssetPicker, funding.onSelect)
            : receiverControl}
        </TokenSelectorDialog>
      )}
      {transfer.available && <ZcashTransferReview transfer={transfer} />}
      {transfer.available && canSelectDestination && (
        <ChainSelector
          open={destinationPickerOpen}
          onOpenChange={setDestinationPickerOpen}
          options={destinationNetworks}
          selectedId={recipient.chainId}
          onSelect={onSelectDestinationNetwork}
        />
      )}
    </>
  )
}

function SendAssetFlow({ requestedSourceMode }: { requestedSourceMode: string | null }) {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const requestedAssetId = searchParams.get('assetId')
  const requestedNetworkId = searchParams.get('networkId')
  const { goBack, navigate, replace } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const appliedRequestedAssetRef = useRef<string | null>(null)
  const [selectionSnapshot, setSelectionSnapshot] = useState<{
    scopeKey: string
    entryKey: string
    requestedAssetId: string | null
    value: SendAsset | null
  } | null>(null)
  const [submission, setSubmission] = useState<SendSubmission | null>(null)
  const [crossChainSession, setCrossChainSession] = useState<{
    key: string
    draft: CrossChainSendDraft & { walletId: string; accountId: string }
  } | null>(null)
  const [returnedDraft, setReturnedDraft] = useState<{
    key: string
    draft: CrossChainSendDraft
    revision: number
  } | null>(null)
  const [destinationCacheAttempt, requestDestinationCache] = useState(0)
  const [, refreshDestinationSupport] = useState(0)
  const [assetPickerState, setAssetPickerState] = useState<{
    key: string
    open: boolean
    resumeCrossChain?: CrossChainSendDraft
    draft?: {
      recipient: string
      amount: string
      destinationAssetId: string | null
      destinationChainId: string
    }
  } | null>(null)
  const [sourcePickerState, setSourcePickerState] = useState<{
    key: string
    value: SendSourcePicker | null
  } | null>(null)
  const [nearSourceOptions, setNearSourceOptions] = useState<{
    key: string
    value: ShieldWithdrawSourcePickerState
  } | null>(null)
  const [zcashFundingSelection, setZcashFundingSelection] = useState<{
    key: string
    source: FundingSource
    revision: number
    resetDraft: boolean
  } | null>(null)
  const [publicModeRequest, requestPublicMode] = useState(0)
  const [shieldModeRequest, requestShieldMode] = useState(0)
  const {
    activeAccount: storageV2Account,
    catalog: accountCatalog,
    loading: accountCatalogLoading,
    error: accountCatalogError,
    refresh: refreshAccountCatalog,
    contextChanging
  } = useActiveAccountNetworks()
  const { keySource: zcashKeySource, bonsai } = getAccountExecutionCapabilities(
    storageV2Account?.walletSource,
    currentWallet?.keySource
  ).zcash
  const zcashEnabled =
    !contextChanging &&
    (storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
      Boolean(currentAccount?.addresses.transparent || currentAccount?.addresses.shielded))
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const confidentialEnabled = canAuthorizeNearConfidentialShield(
    storageV2Account,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const resolvedEffectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const retainedEffectiveAccount = useRef(resolvedEffectiveAccount)
  if (!contextChanging && resolvedEffectiveAccount) {
    retainedEffectiveAccount.current = resolvedEffectiveAccount
  }
  const retainedMatchesCurrent =
    retainedEffectiveAccount.current !== null &&
    retainedEffectiveAccount.current.walletId === currentWalletId &&
    retainedEffectiveAccount.current.accountId === currentAccountId
  // Keep the current send scope during a same-account catalog refresh.
  const effectiveAccount =
    contextChanging && retainedMatchesCurrent
      ? retainedEffectiveAccount.current
      : contextChanging
        ? null
        : resolvedEffectiveAccount
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const retainedCatalogAccount = useRef(storageV2Account)
  if (
    storageV2Account &&
    storageV2Account.walletId === currentWalletId &&
    storageV2Account.accountId === currentAccountId
  ) {
    retainedCatalogAccount.current = storageV2Account
  }
  const formCatalogAccount =
    storageV2Account ??
    ((accountCatalogLoading || contextChanging) &&
    retainedCatalogAccount.current &&
    retainedCatalogAccount.current.walletId === currentWalletId &&
    retainedCatalogAccount.current.accountId === currentAccountId
      ? retainedCatalogAccount.current
      : null)
  const {
    model,
    status: loadStatus,
    refresh,
    readLatest,
    prices: assetPrices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId)
  const zcashBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const zecPrice = selectZcashUsdPrice(assetPrices, currentNetwork)
  const zcashSources = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    zcashKeySource,
    currentNetwork,
    bonsai
  )
  const publicZcashSource = zcashSources.find(
    source => source.type !== 'shielded' && !source.disabledReason
  )?.type
  const defaultZcashFundingSource: FundingSource =
    publicZcashSource ??
    zcashSources.find(source => !source.disabledReason)?.type ??
    (getFundingSourceUnavailableReason(zcashKeySource, 'transparent') ? 'shielded' : 'transparent')
  const accountLoading =
    !storageV2Account && !accountCatalogError && (accountCatalogLoading || contextChanging)
  const entryScope = location.state as {
    walletId?: unknown
    accountId?: unknown
  } | null
  const entryScopeValid =
    (!searchParams.get('sourceWalletId') ||
      searchParams.get('sourceWalletId') === effectiveWalletId) &&
    (!searchParams.get('sourceAccountId') ||
      searchParams.get('sourceAccountId') === effectiveAccountId) &&
    (typeof entryScope?.walletId !== 'string' || entryScope.walletId === effectiveWalletId) &&
    (typeof entryScope?.accountId !== 'string' || entryScope.accountId === effectiveAccountId)
  const requestedRecipient = entryScopeValid ? searchParams.get('recipient') : null
  const requestedAmount = entryScopeValid ? (searchParams.get('amount') ?? '') : ''
  const requestedOriginPath = searchParams.get('originPath')
  const originPath =
    requestedOriginPath?.startsWith('/') &&
    !requestedOriginPath.startsWith('//') &&
    !requestedOriginPath.includes('\\') &&
    !requestedOriginPath.startsWith('/send') &&
    !requestedOriginPath.startsWith('/transaction-result') &&
    entryScopeValid
      ? requestedOriginPath
      : null
  const sendOriginHistory = (
    location.state as {
      sendOriginHistory?: {
        originPath?: unknown
        network?: unknown
        walletId?: unknown
        accountId?: unknown
        entryKey?: unknown
      }
    } | null
  )?.sendOriginHistory
  const canReturnToOriginHistory = Boolean(
    originPath &&
    sendOriginHistory?.originPath === originPath &&
    sendOriginHistory.network === currentNetwork &&
    sendOriginHistory.walletId === effectiveWalletId &&
    sendOriginHistory.accountId === effectiveAccountId &&
    typeof sendOriginHistory.entryKey === 'string' &&
    sendOriginHistory.entryKey.length > 0
  )
  const scopeKey = JSON.stringify([
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    chainEndpointRuntimeKey
  ])
  const sendEntryKey = `${location.key}:${scopeKey}`
  const activeCrossChainSend = crossChainSession?.key === sendEntryKey ? crossChainSession : null
  const currentAssetPicker = assetPickerState?.key === sendEntryKey ? assetPickerState : null
  const assetPickerOpen = currentAssetPicker?.open ?? false
  const setAssetPickerOpen = (open: boolean) => setAssetPickerState({ key: sendEntryKey, open })
  useEffect(() => {
    setNearSourceOptions(null)
    setZcashFundingSelection(null)
  }, [sendEntryKey])
  const [domainSession, setDomainSession] = useState<SendDomainSession | null>(null)
  const requestedProvider = searchParams.get('provider')
  const requestedZcashProvider =
    entryScopeValid && zcashEnabled && requestedProvider === 'zcash-shield'
  const requestedNearProvider = requestedProvider === 'near-confidential'
  const requestedFrom = searchParams.get('from')
  const initialZcashSource = isFundingSource(requestedFrom) ? requestedFrom : undefined
  const publicZcashRequested =
    requestedZcashProvider && !!initialZcashSource && initialZcashSource !== 'shielded'
  const initialPublicZcash =
    publicZcashRequested && !getFundingSourceUnavailableReason(zcashKeySource, initialZcashSource)
  const shieldedZcash = zcashEnabled
    ? zcashSources.find(source => source.type === 'shielded' && !source.disabledReason)
    : undefined
  const shieldedZcashAvailable = Boolean(shieldedZcash)
  const initialSource =
    domainSession?.routeKey === location.key
      ? domainSession.source
      : publicZcashRequested
        ? 'main'
        : requestedZcashProvider || requestedSourceMode === 'shield'
          ? 'shield'
          : 'main'
  const zecAssetId = `${getZcashChainId(currentNetwork)}/slip44:133`
  const zecShieldEntry =
    entryScopeValid && requestedSourceMode === 'shield' && requestedAssetId === zecAssetId
  const preferenceScope =
    entryScopeValid && effectiveAccount
      ? JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
      : null
  const preferConfidential = useSettingsStore(state =>
    Boolean(preferenceScope && state.confidentialZecSendScopes[preferenceScope])
  )
  const initialShieldProvider: ShieldProvider = zecShieldEntry
    ? selectZecShieldSendProvider({
        requested: requestedProvider ?? (initialZcashSource === 'shielded' ? 'zcash-shield' : null),
        preferConfidential,
        nativeAvailable: shieldedZcashAvailable,
        confidentialAvailable: confidentialEnabled
      })
    : requestedZcashProvider
      ? 'zcash-shield'
      : requestedNearProvider || confidentialEnabled || accountLoading || contextChanging
        ? 'near-confidential'
        : 'zcash-shield'
  const currentSession: SendDomainSession =
    domainSession?.key === sendEntryKey
      ? domainSession
      : {
          key: sendEntryKey,
          routeKey: location.key,
          source: initialSource,
          publicVisited: initialSource !== 'shield',
          publicRecipient: requestedRecipient ?? '',
          publicAmount: requestedAmount,
          shieldProvider: initialShieldProvider,
          zcashVisited:
            initialPublicZcash ||
            (initialSource === 'shield' &&
              initialShieldProvider === 'zcash-shield' &&
              shieldedZcashAvailable),
          publicZcash: initialPublicZcash,
          zcashInitialFundingSource:
            initialZcashSource &&
            !getFundingSourceUnavailableReason(zcashKeySource, initialZcashSource)
              ? initialZcashSource
              : initialSource === 'shield' && initialShieldProvider === 'zcash-shield'
                ? 'shielded'
                : defaultZcashFundingSource,
          shieldEntry:
            initialSource === 'shield'
              ? {
                  assetId: initialShieldProvider === 'zcash-shield' ? zecAssetId : requestedAssetId,
                  networkId: requestedNetworkId,
                  recipient: requestedRecipient ?? '',
                  amount: requestedAmount,
                  provider: 'near-confidential'
                }
              : null
        }
  const shieldActive = currentSession.source === 'shield'
  const { t } = useTranslation()
  const initialShieldPicker =
    shieldActive &&
    requestedSourceMode === 'shield' &&
    !requestedAssetId &&
    !searchParams.has('provider')
  const sourcePicker: SendSourcePicker | null =
    sourcePickerState?.key === sendEntryKey
      ? sourcePickerState.value
      : initialShieldPicker
        ? { initial: true }
        : null
  const setSourcePicker = (value: SendSourcePicker | null) =>
    setSourcePickerState({ key: sendEntryKey, value })
  const zcashActive =
    ((shieldActive && currentSession.shieldProvider === 'zcash-shield') ||
      (!shieldActive && currentSession.publicZcash)) &&
    !sourcePicker
  const nearActive =
    shieldActive && currentSession.shieldProvider === 'near-confidential' && !sourcePicker
  const selectZcash = (source: FundingSource) => {
    if (!zcashEnabled || getFundingSourceUnavailableReason(zcashKeySource, source)) return
    const publicSource = source !== 'shielded'
    setAssetPickerOpen(false)
    setZcashFundingSelection(previous => ({
      key: sendEntryKey,
      source,
      revision: (previous?.revision ?? 0) + 1,
      resetDraft: publicSource && !shieldActive && !currentSession.publicZcash
    }))
    setDomainSession({
      ...currentSession,
      source: publicSource ? 'main' : 'shield',
      shieldProvider: 'zcash-shield',
      zcashVisited: true,
      publicVisited: currentSession.publicVisited || publicSource,
      publicZcash: currentSession.publicZcash || publicSource,
      zcashInitialFundingSource: currentSession.zcashVisited
        ? currentSession.zcashInitialFundingSource
        : source,
      shieldEntry: currentSession.shieldEntry ?? {
        assetId: zecAssetId,
        networkId: null,
        recipient: '',
        provider: 'near-confidential'
      }
    })
  }
  const [{ reviewing: shieldReviewing, busy: shieldBusy }, setShieldState] = useState({
    reviewing: false,
    busy: false
  })
  const handleShieldStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setShieldState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const [{ reviewing: zcashReviewing, busy: zcashBusy }, setZcashState] = useState({
    reviewing: false,
    busy: false
  })
  const handleZcashStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setZcashState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const handleNearSourceOptions = useCallback(
    (value: ShieldWithdrawSourcePickerState) => {
      setNearSourceOptions({ key: sendEntryKey, value })
    },
    [sendEntryKey]
  )
  const setSelection = (value: SendAsset | null) =>
    setSelectionSnapshot({ scopeKey, entryKey: location.key, requestedAssetId, value })
  const returnToEntry = originPath
    ? canReturnToOriginHistory
      ? goBack
      : () => navigate(originPath, { replace: true })
    : !entryScopeValid
      ? () => navigate(shieldActive ? '/?domain=shield' : '/', { replace: true })
      : goBack
  const modelScope = `${effectiveWalletId ?? ''}:${effectiveAccountId ?? ''}:${currentNetwork}`
  const retainedModel = useRef<{ scope: string; model: NonNullable<typeof model> } | null>(null)
  if (model && effectiveWalletId && effectiveAccountId) {
    retainedModel.current = { scope: modelScope, model }
  }
  const visibleModel =
    model ??
    ((loadStatus === 'loading' || contextChanging || accountCatalogLoading) &&
    retainedModel.current?.scope === modelScope
      ? retainedModel.current.model
      : null)
  const loadingSendAssets = accountLoading || loadStatus === 'loading'
  const sendAssetsError =
    !loadingSendAssets && !visibleModel && (loadStatus === 'error' || !effectiveAccount)
  const availableShieldProviders: ShieldProvider[] = [
    ...(confidentialEnabled ? (['near-confidential'] as const) : []),
    ...(shieldedZcashAvailable ? (['zcash-shield'] as const) : [])
  ]

  const load = useCallback(
    async (forceRefresh = false, refreshChainId?: string) => {
      await refresh(forceRefresh, refreshChainId ? { chainIds: [refreshChainId] } : {})
    },
    [refresh]
  )
  const retrySendAssets = async (chainId?: string) => {
    if (!storageV2Account && (!effectiveAccount || accountCatalogError)) {
      await refreshAccountCatalog()
    }
    await load(true, chainId)
  }

  useEffect(() => {
    setSelectionSnapshot(null)
    setSubmission(null)
    setAssetPickerState(null)
  }, [effectiveWalletId, effectiveAccountId, chainEndpointRuntimeKey])

  const incognito = getIncognito(storageV2Account, currentNetwork)
  const nearPrivateSource = searchParams.get('source') === 'incognito'
  const privateSource = nearPrivateSource || requestedSourceMode === 'private'
  const mainSendChainIds = useMemo(
    () =>
      new Set(
        storageV2Account?.networks.flatMap(({ chain }) =>
          getNetworkExecutionCapabilities(storageV2Account, chain.id, 'main', currentNetwork)
            .transaction
            ? [chain.id]
            : []
        )
      ),
    [storageV2Account, currentNetwork]
  )
  const assets = useMemo<readonly SendAsset[]>(() => {
    if (!visibleModel) return []
    const chainById = new Map(visibleModel.chains.map(chain => [chain.chain.id, chain]))
    return visibleModel.assets.flatMap(asset => {
      const chain = chainById.get(asset.asset.chainId)
      return chain &&
        isSelectableChainFamily(chain.chain.family, __ENABLED_CHAIN_FEATURE_FLAGS__) &&
        (chain.chain.family === 'evm' ||
          chain.chain.family === 'bitcoin' ||
          chain.chain.family === 'solana' ||
          chain.chain.family === 'near') &&
        (mainSendChainIds.has(chain.chain.id) ||
          (privateSource &&
            incognito.transactionNetworks.some(item => item.chain.id === chain.chain.id)))
        ? [{ asset, chain }]
        : []
    })
  }, [visibleModel, mainSendChainIds, privateSource, incognito])
  const selectedSnapshot =
    selectionSnapshot?.scopeKey === scopeKey &&
    selectionSnapshot.entryKey === location.key &&
    selectionSnapshot.requestedAssetId === requestedAssetId
      ? selectionSnapshot
      : null
  const selectedAssetId = selectedSnapshot
    ? (selectedSnapshot.value?.asset.asset.id ?? null)
    : requestedAssetId
  const selection = resolveSendAssetSelection(
    assets,
    selectedAssetId,
    selectedSnapshot?.value && mainSendChainIds.has(selectedSnapshot.value.chain.chain.id)
      ? selectedSnapshot.value
      : null
  )
  const retainedSelection = useRef<{
    scopeKey: string
    entryKey: string
    value: NonNullable<typeof selection>
  } | null>(null)
  if (selection) {
    retainedSelection.current = { scopeKey, entryKey: location.key, value: selection }
  }
  const formSelection =
    selection ??
    ((loadingSendAssets || contextChanging || accountCatalogLoading) &&
    retainedSelection.current?.scopeKey === scopeKey &&
    retainedSelection.current.entryKey === location.key
      ? retainedSelection.current.value
      : null)
  const zcashNetworkOption =
    zcashEnabled &&
    isSelectableChainFamily('zcash', __ENABLED_CHAIN_FEATURE_FLAGS__) &&
    publicZcashSource
      ? {
          chainId: getZcashChainId(currentNetwork),
          name: currentNetwork === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
          icon: 'zcash',
          switchesAsset: true
        }
      : null
  const accountSendChains: readonly PublicSendNetworkChain[] = (
    storageV2Account?.networks ?? []
  ).map(({ chain }) => ({
    id: chain.id,
    family: chain.family,
    displayName: chain.displayName,
    transactionAvailable: mainSendChainIds.has(chain.id)
  }))
  const currentReturnedDraft =
    returnedDraft?.key === sendEntryKey &&
    returnedDraft.draft.sourceAssetId === formSelection?.asset.asset.id
      ? returnedDraft
      : null
  const returnDraft = currentReturnedDraft?.draft
  const onchainFormKey = `${sendEntryKey}:${formSelection?.asset.asset.id}:${currentReturnedDraft?.revision ?? 0}`
  const supportsCrossChainDestination = Boolean(
    selection &&
    (selection.chain.chain.family === 'evm' ||
      (selection.chain.chain.family === 'near' && crossChainCapabilities.near) ||
      (selection.chain.chain.family === 'solana' &&
        crossChainCapabilities.solana &&
        getCrossChainSendAssetGroup(selection.asset.asset) === MARKET_ASSETS.usdc))
  )
  const publicSendRouteChains = useMemo(
    () => listPublicSendRouteChains(storageV2Account?.networks ?? []),
    [storageV2Account]
  )
  const destinationCandidates = useMemo(
    () =>
      selection && supportsCrossChainDestination && currentNetwork === 'mainnet' && storageV2Account
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: selection.chain.chain.id,
            chains: publicSendRouteChains,
            enabledChainIds: publicSendRouteChains.map(network => network.chain.id),
            capabilities: crossChainCapabilities,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : [],
    [
      currentNetwork,
      publicSendRouteChains,
      selection,
      storageV2Account,
      supportsCrossChainDestination
    ]
  )
  useEffect(() => {
    if (
      !selection ||
      !supportsCrossChainDestination ||
      currentNetwork !== 'mainnet' ||
      shieldActive ||
      assetPickerOpen
    )
      return
    let cancelled = false
    void loadEvmSendDestinationCatalogs({
      sourceChain: selection.chain.chain,
      destinationChains: destinationCandidates.map(item => item.chain.chain)
    }).then(() => {
      if (!cancelled) refreshDestinationSupport(revision => revision + 1)
    })
    return () => {
      cancelled = true
    }
  }, [
    selection,
    supportsCrossChainDestination,
    destinationCandidates,
    sendEntryKey,
    currentNetwork,
    shieldActive,
    assetPickerOpen,
    destinationCacheAttempt
  ])
  const destinationNetworks = selection
    ? buildPublicSendDestinationNetworks({
        source: {
          id: selection.chain.chain.id,
          family: selection.chain.chain.family,
          displayName: selection.chain.chain.displayName,
          transactionAvailable: mainSendChainIds.has(selection.chain.chain.id)
        },
        accountChains: accountSendChains,
        crossChainChains: destinationCandidates.map(item => ({
          id: item.chain.chain.id,
          family: item.chain.chain.family,
          displayName: item.chain.chain.displayName,
          transactionAvailable: item.chain.chain.capabilities.transaction.status === 'available'
        })),
        zcash: zcashNetworkOption,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      })
    : []
  const zcashDestinationNetworks =
    currentSession.publicZcash && zcashNetworkOption
      ? buildPublicSendDestinationNetworks({
          source: {
            id: zcashNetworkOption.chainId,
            family: 'zcash',
            displayName: zcashNetworkOption.name,
            transactionAvailable: true
          },
          accountChains: accountSendChains,
          crossChainChains: [],
          zcash: zcashNetworkOption,
          enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
        }).map(({ chainId, name, icon }) => ({ id: chainId, name, icon }))
      : []
  const selectDestinationNetwork = async (
    destinationChainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => {
    if (!selection || !effectiveWalletId || !effectiveAccountId) return
    const action = resolvePublicSendNetworkAction({
      destinationChainId,
      sourceChainId: selection.chain.chain.id,
      options: destinationNetworks,
      zcashChainId: zcashNetworkOption?.chainId ?? null,
      crossChainChainIds: destinationCandidates.map(item => item.chain.chain.id)
    })
    if (action === 'zcash') {
      openPublicZcash()
      return
    }
    if (action === 'native') {
      await selectNativePublicNetwork(destinationChainId)
      return
    }
    if (action !== 'cross-chain') return
    const sourceAssetId = selection.asset.asset.id
    const availability = readEvmSendDestinationSupport({
      sourceAssetId,
      destinationChainId,
      capabilities: crossChainCapabilities
    })
    if (availability.status === 'unavailable') return
    const destinationChain = publicSendRouteChains.find(
      network => network.chain.id === destinationChainId
    )
    startCrossChainSend({
      ...draft,
      recipient:
        destinationChain && destinationChain.chain.family !== selection.chain.chain.family
          ? ''
          : draft.recipient,
      sourceAssetId,
      destinationChainId,
      destinationAssetId: availability.destinationAssetId ?? null
    })
  }

  const startCrossChainSend = (draft: CrossChainSendDraft) => {
    if (currentNetwork !== 'mainnet' || !effectiveWalletId || !effectiveAccountId) return
    setAssetPickerOpen(false)
    setCrossChainSession({
      key: sendEntryKey,
      draft: { ...draft, walletId: effectiveWalletId, accountId: effectiveAccountId }
    })
  }

  const applyReturnedDraft = (draft: CrossChainSendDraft) => {
    setReturnedDraft(previous => ({
      key: sendEntryKey,
      draft,
      revision: (previous?.revision ?? 0) + 1
    }))
  }

  const openPublicZcash = () => {
    if (!zcashNetworkOption || !publicZcashSource) return
    setCrossChainSession(null)
    setSelection(null)
    selectZcash(publicZcashSource)
  }

  const selectAssetFromPublicZcash = (asset: SendAsset) => {
    const assetId = asset.asset.asset.id
    switchSource('main', assetId, '', undefined, '', asset)
    applyReturnedDraft({
      sourceAssetId: assetId,
      destinationAssetId: assetId,
      destinationChainId: asset.chain.chain.id,
      recipient: '',
      amount: ''
    })
  }

  const selectNativePublicNetwork = async (chainId: string) => {
    const network = storageV2Account?.networks.find(item => item.chain.id === chainId)
    const family = network?.chain.family
    if (
      !network ||
      (family !== 'evm' && family !== 'solana' && family !== 'near') ||
      !isSelectableChainFamily(family, __ENABLED_CHAIN_FEATURE_FLAGS__) ||
      !mainSendChainIds.has(network.chain.id)
    )
      return
    const isNativeAsset = (entry: SendAsset['asset']) =>
      entry.asset.chainId === chainId && entry.asset.kind === 'native'
    const applyNative = (asset: SendAsset) => {
      setCrossChainSession(null)
      selectAssetFromPublicZcash(asset)
    }
    const cached = assets.find(({ asset }) => isNativeAsset(asset))
    if (cached) {
      applyNative(cached)
      return
    }
    await refresh(false, { chainIds: [chainId] })
    const latest = await readLatest()
    if (!isPortfolioModelForScope(latest, effectiveWalletId, effectiveAccountId)) return
    const chain = latest?.chains.find(item => item.chain.id === chainId)
    const asset = chain?.assets.find(isNativeAsset)
    if (!asset || !chain) throw new Error('Unable to load the asset for this network.')
    applyNative({ asset, chain })
  }

  const selectReturnedSource = (
    asset: SendAsset | null,
    zcashSource: FundingSource = defaultZcashFundingSource
  ) => {
    const draft = currentAssetPicker?.draft
    if (!draft || !effectiveWalletId || !effectiveAccountId) {
      if (asset) {
        setSelection(asset)
        setAssetPickerOpen(false)
      } else {
        selectZcash(zcashSource)
      }
      return
    }
    if (
      !currentAssetPicker.resumeCrossChain &&
      asset?.chain.chain.family === 'near' &&
      asset.asset.asset.id === selection?.asset.asset.id &&
      asset.chain.chain.id === selection.chain.chain.id
    ) {
      setAssetPickerOpen(false)
      return
    }

    const sourceAssetId = asset?.asset.asset.id ?? ZEC_ZCASH_ASSET
    const requestedDestinationChainId = draft.destinationChainId
    const destinationSupport =
      asset && requestedDestinationChainId
        ? readEvmSendDestinationSupport({
            sourceAssetId,
            destinationChainId: requestedDestinationChainId,
            capabilities: crossChainCapabilities
          })
        : null
    const destinationChainId =
      destinationSupport?.status === 'unavailable'
        ? asset?.chain.chain.id
        : requestedDestinationChainId
    const routeChains = listPublicSendRouteChains(storageV2Account?.networks ?? [])
    const returnedDestinationCandidates =
      asset && currentNetwork === 'mainnet'
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: asset.chain.chain.id,
            chains: routeChains,
            enabledChainIds: routeChains.map(network => network.chain.id),
            capabilities: crossChainCapabilities,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : []
    const destinationCandidate = returnedDestinationCandidates.find(
      item => item.chain.chain.id === destinationChainId
    )
    const destinationChain = destinationCandidate?.chain ?? null
    const group = asset ? getCrossChainSendAssetGroup(asset.asset.asset) : null
    const matchingDestinationAssetId =
      destinationChainId === requestedDestinationChainId &&
      destinationSupport?.status === 'available'
        ? destinationSupport.destinationAssetId
        : destinationChainId && group
          ? getCrossChainSendDestinationAssetId(destinationChainId, group)
          : null
    const validDestinationChain =
      currentNetwork === 'mainnet' &&
      asset &&
      destinationChainId &&
      storageV2Account?.networks.some(network => network.chain.id === asset.chain.chain.id) &&
      destinationCandidate
        ? destinationCandidate.chain
        : null
    const previousDestination = routeChains.find(
      network => network.chain.id === requestedDestinationChainId
    )
    const recipient =
      requestedDestinationChainId !== destinationChainId &&
      previousDestination?.chain.family !== destinationChain?.chain.family
        ? ''
        : (draft.recipient ?? requestedRecipient ?? '')
    const amount = draft?.amount ?? requestedAmount
    if (!asset) {
      selectZcash(zcashSource)
      return
    }
    setSelection(asset)
    setDomainSession({ ...currentSession, source: 'main', publicVisited: true, publicZcash: false })
    if (validDestinationChain && asset.chain.chain.id !== destinationChainId) {
      startCrossChainSend({
        sourceAssetId,
        destinationChainId: validDestinationChain.chain.id,
        destinationAssetId: matchingDestinationAssetId,
        recipient,
        amount
      })
      return
    }
    setAssetPickerOpen(false)
    applyReturnedDraft({
      sourceAssetId,
      destinationAssetId: sourceAssetId,
      destinationChainId: asset.chain.chain.id,
      recipient: previousDestination?.chain.family === asset.chain.chain.family ? recipient : '',
      amount
    })
  }

  const selectedChainId = selection?.chain.chain.id
  const intentTransfer =
    selection && privateIdentityPolicy(selection.chain.chain)?.transfer === 'intent'
  const canFundPrivate = incognito.transferNetworks.some(item => item.chain.id === selectedChainId)
  const canSpendPrivate =
    entryScopeValid &&
    !contextChanging &&
    incognito.transactionNetworks.some(item => item.chain.id === selectedChainId)
  const privateWithdraw =
    requestedSourceMode === 'private' &&
    !nearPrivateSource &&
    (searchParams.has('sourceMode') || !intentTransfer)
  const canWithdrawToShield =
    privateWithdraw &&
    canSpendPrivate &&
    selectedChainId !== undefined &&
    getShieldTransferChainIds(storageV2Account, currentNetwork === 'mainnet').includes(
      selectedChainId
    )
  useEffect(() => {
    if (!selection || !canWithdrawToShield) return
    replace(
      `/transfer?${new URLSearchParams({
        assetId: selection.asset.asset.id,
        from: 'private',
        to: 'shield',
        mode: 'private',
        intent: 'withdraw'
      })}`
    )
  }, [replace, canWithdrawToShield, selection])

  const leaveOnchainResult = useCallback(
    (activityPath: string | null, submitted: boolean) => {
      const graph = submission?.value.graph
      const recipient = graph?.root.intent?.recipient
      const sender = graph?.root.intent?.sender
      const chain = selection?.chain.chain
      const retryPath = selection
        ? `/send?${new URLSearchParams({ assetId: selection.asset.asset.id, sourceMode: 'main' })}`
        : '/send'
      setSubmission(null)
      if (!activityPath && canReturnToOriginHistory) goBack()
      else navigate(activityPath ?? originPath ?? (submitted ? '/' : retryPath), { replace: true })
      if (
        !submitted ||
        !recipient ||
        !chain ||
        (chain.family !== 'evm' && chain.family !== 'bitcoin') ||
        (chain.network.kind !== 'mainnet' && chain.network.kind !== 'testnet')
      ) {
        return
      }
      void offerSaveRecipient({
        chainId: chain.id,
        chainFamily: chain.family,
        network: chain.network.kind,
        networkName: chain.displayName,
        address: recipient.address,
        name: 'Recipient',
        selfTransfer:
          graph?.root.intent?.direction === 'self' ||
          (sender?.address.toLowerCase() === recipient.address.toLowerCase() &&
            sender.chainId === recipient.chainId)
      })
    },
    [canReturnToOriginHistory, goBack, navigate, originPath, selection, submission]
  )

  useEffect(() => {
    if (
      shieldActive ||
      currentSession.publicZcash ||
      !selectedAssetId ||
      !visibleModel ||
      appliedRequestedAssetRef.current === `${sendEntryKey}:${selectedAssetId}`
    ) {
      return
    }
    const requested = visibleModel.assets.find(asset => asset.asset.id === selectedAssetId)
    if (!requested) {
      if (loadStatus !== 'loading')
        appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
      return
    }
    const chain = visibleModel.chains.find(item => item.chain.id === requested.asset.chainId)
    appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
    if (chain?.chain.family === 'zcash') {
      const source = zecShieldEntry ? publicZcashSource : currentSession.zcashInitialFundingSource
      if (source) selectZcash(source)
    }
  }, [
    loadStatus,
    visibleModel,
    selectedAssetId,
    shieldActive,
    zecShieldEntry,
    publicZcashSource,
    currentSession.publicZcash,
    sendEntryKey
  ])

  const nearPicker = nearSourceOptions?.key === sendEntryKey ? nearSourceOptions.value : null
  const shieldPickerRows = useMemo((): readonly ShieldTokenPickerItem[] => {
    if (!sourcePicker) return []
    const confidential = confidentialEnabled ? (nearPicker?.items ?? []) : []
    return [
      ...(shieldedZcash
        ? [
            {
              ...getZcashTokenPickerChain(currentNetwork),
              key: 'zcash:shielded',
              assetId: zecAssetId,
              symbol: 'ZEC',
              nativeIconChain: 'zcash',
              zcashFundingSource: 'shielded' as const,
              decimals: ZEC_DECIMALS,
              displayBalance: shieldedZcash.available,
              priceUsd: zecPrice
            }
          ]
        : []),
      ...(zecShieldEntry ? selectZecSendAlternatives(confidential, zecAssetId) : confidential)
    ]
  }, [
    sourcePicker,
    zecShieldEntry,
    zecAssetId,
    shieldedZcash,
    currentNetwork,
    zecPrice,
    confidentialEnabled,
    nearPicker?.items
  ])

  if (needsHardwareWalletTab(usesWalletSigning(storageV2Account?.walletSource))) {
    const query = searchParams.toString()
    return (
      <>
        <PageHeader title={t('common.send')} showBack onBack={returnToEntry} />
        <ShieldHardwareTabNotice
          path={query ? `/send?${query}` : '/send'}
          surface="hardware-wallet"
        />
      </>
    )
  }

  if (submission && formSelection && submission.family === formSelection.chain.chain.family) {
    return (
      <OnchainTransactionResult
        key={submission.value.graph.root.id}
        family={submission.family}
        asset={formSelection.asset}
        chain={formSelection.chain}
        submission={submission.value}
        onDone={outcome => leaveOnchainResult(null, outcome !== 'failed')}
        onViewActivity={transactionId =>
          leaveOnchainResult(homeActivityPath('public', transactionId), true)
        }
      />
    )
  }

  const walletMode = 'public'
  const publicPrivateDraft =
    selection && !currentReturnedDraft && effectiveWalletId && effectiveAccountId
      ? parsePublicPrivateSendDraft(searchParams, {
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          network: currentNetwork,
          assetId: selection.asset.asset.id
        })
      : null
  const preparingRequestedAsset = Boolean(
    !assetPickerOpen && requestedAssetId && !formSelection && loadingSendAssets
  )
  const showPublicAssetPicker =
    !shieldActive &&
    !sourcePicker &&
    (assetPickerOpen || (!formSelection && !currentSession.publicZcash && !preparingRequestedAsset))
  const assetSelectionProps = {
    accountScope: effectiveAccount,
    assets,
    zcashSources,
    zcashEnabled,
    zcashNetwork: currentNetwork,
    zecPrice,
    prices: assetPrices,
    loadingAdditional: loadingSendAssets,
    additionalError: sendAssetsError,
    onRetry: retrySendAssets
  }
  const dismissAssetPicker = () => {
    if (currentAssetPicker?.resumeCrossChain) {
      startCrossChainSend(currentAssetPicker.resumeCrossChain)
    } else if (selection || currentSession.publicZcash) {
      setAssetPickerOpen(false)
    } else {
      returnToEntry()
    }
  }
  const dismissSourcePicker = () => {
    if (sourcePicker?.initial) returnToEntry()
    else setSourcePicker(null)
  }
  const switchSource = (
    sourceMode: 'main' | 'shield',
    assetId: string | null,
    recipient: string,
    networkId?: string,
    amount = '',
    selectedAsset?: SendAsset
  ) => {
    setAssetPickerOpen(false)
    if (selectedAsset) setSelection(selectedAsset)
    else if (sourceMode === 'main' && assetId)
      setSelection(assets.find(item => item.asset.asset.id === assetId) ?? null)
    setDomainSession({
      ...currentSession,
      source: sourceMode,
      publicVisited: currentSession.publicVisited || sourceMode === 'main',
      publicZcash:
        sourceMode === 'main' && assetId && assetId !== ZEC_ZCASH_ASSET
          ? false
          : currentSession.publicZcash,
      shieldProvider:
        sourceMode === 'shield' && currentSession.source === 'main'
          ? (availableShieldProviders[0] ?? currentSession.shieldProvider)
          : currentSession.shieldProvider,
      publicRecipient:
        sourceMode === 'main' && !currentSession.publicVisited
          ? recipient
          : currentSession.publicRecipient,
      publicAmount:
        sourceMode === 'main' && !currentSession.publicVisited
          ? amount
          : currentSession.publicAmount,
      shieldEntry:
        currentSession.shieldEntry ??
        (sourceMode === 'shield'
          ? {
              assetId,
              recipient,
              amount,
              networkId: networkId ?? null,
              provider: 'near-confidential'
            }
          : null)
    })
  }
  const switchMode = (mode: 'public' | 'private' | 'shield') => {
    if (mode === 'private' || (mode === 'shield') === shieldActive) return
    if (mode === 'shield') {
      if ((zcashActive || !confidentialEnabled) && shieldedZcashAvailable) {
        selectZcash('shielded')
      } else if (selection?.chain.chain.family === 'evm' && !currentSession.publicZcash) {
        requestShieldMode(value => value + 1)
      } else {
        switchSource('shield', selection?.asset.asset.id ?? null, '', undefined, '')
      }
    } else if (zcashActive && publicZcashSource) {
      selectZcash(publicZcashSource)
    } else if (nearActive) {
      requestPublicMode(value => value + 1)
    } else if (zcashActive) {
      setDomainSession({
        ...currentSession,
        source: 'main',
        publicVisited: true,
        publicZcash: false
      })
    } else {
      switchSource('main', null, '', undefined, '')
    }
  }
  if (privateWithdraw || (nearPrivateSource && (!canSpendPrivate || !intentTransfer))) {
    return (
      <PrivateWithdrawStatus
        loading={loadingSendAssets || canWithdrawToShield}
        onBack={returnToEntry}
      />
    )
  }
  if (activeCrossChainSend) {
    return (
      <CrossChainSendAdapter
        draft={activeCrossChainSend.draft}
        originPath={originPath}
        localDestinations={
          zcashNetworkOption
            ? [
                {
                  option: {
                    id: zcashNetworkOption.chainId,
                    name: zcashNetworkOption.name,
                    icon: zcashNetworkOption.icon
                  },
                  onSelect: openPublicZcash
                }
              ]
            : []
        }
        onBack={returnToEntry}
        onReturn={(draft, action) => {
          setCrossChainSession(null)
          applyReturnedDraft(draft)
          if (action === 'asset') {
            setAssetPickerState({ key: sendEntryKey, open: true, draft, resumeCrossChain: draft })
          } else if (action === 'shield') {
            const asset = assets.find(item => item.asset.asset.id === draft.sourceAssetId)
            switchSource(
              'shield',
              draft.sourceAssetId,
              draft.recipient,
              draft.destinationChainId,
              draft.amount,
              asset
            )
          }
        }}
      />
    )
  }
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
                scope: effectiveAccount,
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
                  searchParams.get('mode') === 'private')
              }
              initialSwapType={publicPrivateDraft?.swapType}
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
