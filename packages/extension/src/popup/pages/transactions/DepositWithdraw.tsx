import { useTranslation } from '@/i18n'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { useLocation, useNavigate as useRouterNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { findAssetPrice } from '@/core/prices'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  formatTokenQuantity,
  formatFiatAmount,
  isAmountDraft,
  parseDisplayUnitAmount,
  parsePositiveDisplayUnitAmount
} from '@/lib/number-format'
import {
  formatSortAddress,
  formatSymbol,
  formatWalletNameAtIndex,
  getAccountDisplayName
} from '@/lib/format'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { cn } from '@/lib/utils'
import {
  INCOGNITO_VIEWER_UNAUTHORIZED,
  NEAR_ML_DSA_VIEWER_UNAVAILABLE
} from '@/core/services/rhea-swap/rhea-swap-protocol'
import {
  getSwapQuoteFailureMessage,
  getSwapQuoteNotice,
  isSwapRouteUnavailable,
  presentNearBalanceShortage,
  readNearBalanceShortage,
  NO_SWAP_ROUTE_NOTICE
} from '@/popup/services/swap-quote-error-message'
import { signingFailureMessage } from '@/popup/services/signing-error'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { useNavigate } from '@/popup/provider/Router'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/popup/services/account-networks-client'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { useZcashBalance, useZcashFundingOptions } from '@/popup/hooks/usePortfolioSnapshot'
import { useBalanceTransferEstimate } from '@/popup/hooks/useBalanceTransferEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import {
  clusterTransferEstimate,
  estimateDirectTransfer,
  formatBalanceTransferFee,
  formatTransferQuoteMinimumError,
  type BalanceTransferEstimate
} from '@/popup/services/balance-transfer-estimate'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/services/near-access-key-unavailable'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import {
  needsHardwareWalletTab,
  needsShieldHardwareTab
} from '@/popup/services/shield-hardware-tab'
import { usesWalletSigning, runWalletConfirm } from '@/popup/services/wallet-signing'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { TokenPicker, type TokenPickerAdapter } from '@/popup/components/tokens/TokenPicker'
import {
  shieldTokenSelectionItem,
  shieldTokenPickerAdapter
} from '@/popup/components/tokens/ShieldTokenPicker'
import {
  shieldTokenPickerBalance,
  type ShieldTokenPickerItem
} from '@/popup/services/shield-transfer'
import { ShieldProviderDialog } from '@/popup/components/portfolio/ShieldProviderPicker'
import { ShieldProviderLogo, SHIELD_PROVIDERS } from '@/popup/components/portfolio/shield-providers'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import {
  listExternalShieldReceiveAssets,
  resolveShieldReceiveProvider,
  shieldDepositSource
} from '@/popup/services/shield-deposit-route'
import { ShieldReceiveAddress } from '@/popup/components/portfolio/ShieldReceiveAddress'
import {
  BalanceTransferAccountCard,
  BalanceTransferAccounts,
  BalanceTransferAmount
} from '@/popup/components/transaction/BalanceTransferFields'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'
import { useReviewSnapshot } from '@/popup/hooks/useReviewSnapshot'
import type { FundingSource } from '@/types'
import { canFundNativeZecConfidential } from '@/popup/services/shield-swap-zec-sources'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { ExecutionAccountIcon } from '@/popup/components/account/ExecutionAccountSelector'
import { Button } from '@/popup/components/ui/button'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { NetworkFeePreviews } from '@/popup/services/network-fee-presentation'
import { areEvmFeeSelectionsEqual, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { toWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import type { SwapToken } from '@/core/services/intents-api'
import { resolvePortfolioTransferAvailability } from '@/popup/services/transfer-availability'
import {
  createNativeTransferSource,
  estimateNearMoveMaximum,
  estimateRheaRouteMaximum
} from '@/popup/services/transfer-maximum'
import {
  fallbackTransferMaximum,
  spendableNativeMaximumRaw
} from '@/core/transactions/transfer-maximum'
import { selectZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import {
  listBalanceTransferAssetPickerRows,
  listPrivateTransferDestinationAssets
} from '@/popup/services/balance-transfer-asset-picker'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewClusterFeeTier,
  previewReviewedConfidentialDepositFeeTiers,
  type PrepareConfidentialFundingRequest
} from '@/popup/services/confidential-funding-client'
import {
  createGasStationPreview,
  GasStationFeeUsd,
  GasStationNetworkFee,
  formatGasStationFeeUsd,
  gasStationSubmissionCopy,
  resolveGasPayerBalanceNotice,
  swapFormStationPaysGas,
  useGasStationFormFeeBalance,
  useGasStationPayment,
  useGasStationSupport,
  nearGasStationReviewDraft,
  nearGasStationPreviewFundingAmount
} from '@/popup/pages/gas-station/gas-panel'
import type {
  ConfidentialFundingPlan,
  ConfidentialFundingReview
} from '@/core/services/confidential-funding'
import {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  getConfidentialAvailableForAsset
} from '@/core/services/confidential-funding'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import { resolveManagedIntentsCatalog } from '@/popup/services/intents-asset-manager-client'
import type { IntentsManagedAsset } from '@/core/services/intents-managed-assets'
import {
  buildShieldTransferRequest,
  formatShieldQuoteTime,
  getZcashTokenPickerChain,
  canOpenShieldActivity,
  getShieldTransferChainIds,
  hasShieldTransferStarted,
  isClusterTransferRoute,
  isNearIncognitoCatalogAsset,
  isUnsignedShieldTerminal,
  isShieldTransferRoute,
  listNearShieldPickerAssets,
  listShieldFundingAssets,
  listShieldMoveDestinations,
  listShieldSolanaWithdrawAssets,
  listShieldTokenPickerNetworks,
  matchesShieldReview,
  resolveShieldManagedAsset,
  shieldTransferSearchFields,
  shieldFundingSources,
  shieldPortfolioBalances,
  shieldCreditDisplaySymbol,
  shieldQuoteFeeRaw
} from '@/popup/services/shield-transfer'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { TransactionReviewView } from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  ConfidentialActivityView,
  type ConfidentialActivityDisplay
} from '@/popup/components/transaction/ConfidentialActivitySheet'
import { homeActivityPath } from '@/lib/wallet-entry'
import { homeAssetDomainPath } from '@/popup/services/home-navigation'
import {
  balanceTransferDomainLabel as domainLabel,
  incognitoAddressFamilyLabel,
  buildCrossChainPrivateWithdrawReviewPath,
  buildNearPrivateDepositReviewPath,
  buildNearPrivateWithdrawReviewPath,
  buildPrivateDepositReviewPath,
  fixedTransferSide,
  getNearMoveChainIds,
  getTransferDomainBalanceRaw,
  resolvePrivateBalanceTransferAmount,
  resolvePrivateBalanceTransferSource,
  resolveBalanceTransferIntent,
  selectDefaultTransferAssetId,
  type PrivateBalanceTransferDirection,
  type TransferDomain
} from '@/popup/services/private-balance-transfer'
import {
  buildMoveToMainEvmPath,
  getEvmTokenFeeBalanceError
} from '@/popup/services/evm-send-validation'
import {
  BALANCE_TRANSFER_AMOUNT_MAX_LENGTH,
  initialBalanceTransferDraft,
  readBalanceTransferAssetHint,
  readBalanceTransferDraft
} from '@/popup/services/balance-transfer-draft'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import {
  getConfidentialZcashTransferRecipients,
  getZcashShieldSources,
  resolveZcashSelfTransfer
} from '@/popup/services/zcash-self-transfer'
import {
  migrationAddresses,
  migrationEntryState,
  migrationPath,
  parseMigrationAmount,
  quoteMigration,
  type MigrationDraft
} from '@/popup/services/quantum-safe-migration'
import {
  buildFixedShieldFundsRequest,
  fixedShieldFundsDomains,
  matchesFixedShieldFundsRecipient,
  selectShieldFundsAsset,
  shieldFundsPath,
  type ShieldFundsFormProps
} from '@/popup/services/shield-funds-route'
import { getZcashChainId } from '@/core/chains/registry'
import { ZEC_DECIMALS } from '@/config/wallet'
import {
  readShieldTransferPreference,
  selectShieldTransferAssetId,
  shieldTransferPreferenceKey,
  type ShieldTransferPreference
} from '@/popup/services/shield-transfer-preference'
import { NEAR_CONFIDENTIAL_CHAIN_ASSET_ID } from '@/background/confidential-near-quote'
import {
  nearDirectQuoteAsset,
  nearWrappedClusterAsset,
  resolveNearIncognitoMove
} from '@/core/chains/near/near-incognito-move'
import { nearClusterNativeMaximumRaw } from '@/core/chains/near/near-intents-deposit-actions'

type TransferAsset = { asset: PortfolioAssetView; chain: PortfolioChainView }

type TransferPickerRow =
  | ReturnType<typeof listBalanceTransferAssetPickerRows>[number]
  | ShieldTokenPickerItem

const transferAssetSearch: TokenPickerAdapter<TransferPickerRow> = {
  chainId: item => ('key' in item ? shieldTokenPickerAdapter.chainId(item) : item.chain.chain.id),
  searchFields: item =>
    'key' in item ? shieldTokenPickerAdapter.searchFields(item) : shieldTransferSearchFields(item)
}

function TransferBalanceOption({
  label,
  ariaLabel,
  icon,
  address,
  addressFamily,
  balance,
  selected = false,
  disabled,
  onSelect
}: {
  label: string
  ariaLabel?: string
  icon: ReactNode
  address?: string
  addressFamily?: 'near' | 'evm' | 'zcash'
  balance?: string | null
  selected?: boolean
  disabled: boolean
  onSelect?: () => void
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'wallet-interactive flex min-h-[65px] w-full items-center justify-between gap-3 rounded-lg border bg-white/5 px-3 py-2 text-left enabled:hover:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45',
        selected ? 'border-primary bg-wallet-selected ring-1 ring-primary' : 'border-white/10'
      )}
    >
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-base font-medium leading-[21px]">
          <span className="shrink-0" aria-hidden="true">
            {icon}
          </span>
          <span>{label}</span>
        </span>
        {address !== undefined && (
          <span
            className="mt-1 flex min-w-0 items-baseline gap-1 font-mono text-xs font-medium leading-4 text-muted"
            title={address || undefined}
          >
            {address && addressFamily ? <span className="shrink-0">{addressFamily}:</span> : null}
            <span className="truncate">{address ? formatSortAddress(address) : '—'}</span>
          </span>
        )}
      </span>
      <span className="flex max-w-[48%] shrink-0 items-center gap-2">
        {balance !== undefined && (
          <span
            className={cn(
              'min-w-0 break-words text-right text-base font-medium',
              !balance && 'text-muted'
            )}
          >
            {balance ?? '—'}
          </span>
        )}
        {selected && (
          <Icon icon="lucide:check" width={16} height={16} className="shrink-0 text-primary" />
        )}
      </span>
    </button>
  )
}

function MethodCard({
  title,
  detail,
  recommended,
  selected,
  estimate,
  fee,
  networkFeeUsd,
  loading,
  disabled,
  unavailableReason,
  onClick
}: {
  title: 'Cluster' | 'Directly'
  detail: string
  recommended: boolean
  selected: boolean
  estimate: BalanceTransferEstimate | null
  fee: ReturnType<typeof formatBalanceTransferFee>
  networkFeeUsd?: string | null
  loading?: boolean
  disabled?: boolean
  unavailableReason?: string | null
  onClick: () => void
}) {
  const { t } = useTranslation()
  const methodTitle = title === 'Cluster' ? title : t('swap.direct')
  const networkFee =
    networkFeeUsd !== undefined
      ? networkFeeUsd
      : 'networkFee' in fee && typeof fee.networkFee === 'string'
        ? fee.networkFee
        : null
  return (
    <button
      type="button"
      role="radio"
      aria-label={methodTitle}
      aria-checked={selected}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'relative flex min-w-0 flex-col rounded-xl border bg-wallet-surface px-3 py-3 text-left text-xs leading-4 disabled:cursor-not-allowed disabled:opacity-50 max-[359px]:px-2',
        selected ? 'border-primary/60' : 'border-white/10'
      )}
    >
      {recommended && !disabled && (
        <span className="absolute -top-2.5 left-3 rounded-full bg-primary px-2 py-0.5 text-primary-foreground">
          {t('swap.recommended')}
        </span>
      )}
      <span className="flex items-center justify-between gap-1 font-medium leading-[18px]">
        <span>{methodTitle}</span>
        <Icon
          icon={selected ? 'lucide:circle-check' : 'lucide:circle'}
          width={17}
          height={17}
          className={selected ? 'text-primary' : 'text-muted'}
        />
      </span>
      <span className="mt-2 text-muted">{unavailableReason ?? detail}</span>
      <span className="mt-4 flex justify-between gap-2">
        <span className="text-muted">{t('settings.privacy')}</span>
        <span>{title === 'Cluster' ? t('swap.strong') : t('send.feeStandard')}</span>
      </span>
      <span className="mt-2 flex justify-between gap-1">
        <span className="shrink-0 text-muted">{t('send.time')}</span>
        <span className="min-w-0 text-right">
          {loading ? (
            <Skeleton className="ml-auto h-4 w-12 max-w-full" />
          ) : (
            <span className="block">{estimate?.time ?? '—'}</span>
          )}
        </span>
      </span>
      <span className="mt-2 flex justify-between gap-2">
        <span className="shrink-0 text-muted">{t('send.fee')}</span>
        <span className="min-w-0 break-words text-right">
          {loading ? (
            <Skeleton className="ml-auto h-4 w-20 max-w-full" />
          ) : (
            <>
              <span className="block">{fee.value}</span>
            </>
          )}
        </span>
      </span>
      {networkFee && !loading && (
        <span className="mt-2 flex justify-between gap-2">
          <span className="shrink-0 text-muted">{t('send.networkFee')}</span>
          <span className="min-w-0 break-words text-right">{networkFee}</span>
        </span>
      )}
    </button>
  )
}

export function DepositWithdraw({
  receiveEntry = false,
  fixedShield
}: {
  readonly receiveEntry?: boolean
  readonly fixedShield?: ShieldFundsFormProps
}) {
  const [params] = useSearchParams()
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const scope = `${network}:${walletId}:${accountId}`
  const entryKey = fixedShield
    ? JSON.stringify([fixedShield.direction, fixedShield.assetId, fixedShield.provider])
    : params.toString()
  return (
    <DepositWithdrawForm
      key={`${scope}:${entryKey}`}
      receiveEntry={receiveEntry}
      fixedShield={fixedShield}
    />
  )
}

function ZcashPublicAddressPicker({
  label,
  accountName,
  addresses,
  value,
  onChange,
  disabled
}: {
  readonly label: 'From' | 'To'
  readonly accountName: string
  readonly addresses: readonly string[]
  readonly value: string
  readonly onChange: (address: string) => void
  readonly disabled: boolean
}) {
  const { t } = useTranslation()
  const title = label === 'From' ? t('swap.shieldSource') : t('swap.unshieldDestination')
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={
            label === 'From' ? t('swap.selectShieldSource') : t('swap.selectUnshieldDestination')
          }
          disabled={disabled}
          className="wallet-interactive group w-full min-w-0 rounded-xl border border-white/5 bg-wallet-surface px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="block text-xs text-muted">
            {label === 'From' ? t('swap.from') : t('swap.to')}
          </span>
          <span className="mt-2 flex min-w-0 items-center gap-2.5">
            <ExecutionAccountIcon mode="main" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-xs text-muted">
                <span className="truncate">{accountName}</span>
                <ZcashFundingBadge address={value} />
              </span>
              <span className="mt-0.5 block truncate text-base font-medium" title={value}>
                {formatSortAddress(value)}
              </span>
            </span>
            <Icon
              icon="lucide:chevron-down"
              className="size-4 shrink-0 text-muted group-data-[state=open]:rotate-180"
            />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[254px]" aria-label={title}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {addresses.map(address => (
            <DropdownMenuRadioItem
              key={address}
              value={address}
              className="min-h-11 data-[state=checked]:bg-wallet-selected"
            >
              <span className="truncate" title={address}>
                {formatSortAddress(address)}
              </span>
              <ZcashFundingBadge address={address} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function NativeZcashMoveForm({
  destination,
  fundingSource,
  sourceAddress,
  retryPath,
  asset,
  accounts,
  onStateChange,
  actionLabel,
  resultReturnPath,
  slippageBps,
  migration
}: {
  readonly destination: 'transparent' | 'shielded' | 'confidential'
  readonly fundingSource: FundingSource
  readonly sourceAddress?: string
  readonly retryPath: string
  readonly asset: ReactNode
  readonly accounts: ReactNode
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly actionLabel?: 'Shield' | 'Unshield'
  readonly resultReturnPath?: string
  readonly slippageBps?: number
  readonly migration?: {
    readonly maximum: ReturnType<typeof useMaximumSelection>
    readonly open: (draft: MigrationDraft) => void
  }
}) {
  const { t } = useTranslation()
  const transfer = useZcashTransfer({
    active: !migration,
    shieldReceive: {
      destination,
      fundingSource,
      sourceAddress,
      retryPath,
      actionLabel,
      resultReturnPath,
      slippageBps
    },
    onStateChange
  })
  const { action, amountField } = transfer
  const { route, sync } = transfer
  const selectedAmount = migration?.maximum.selectedAmount ?? null
  const maxSelected = migration?.maximum.maxSelected ?? false
  const loadingMaximum = migration?.maximum.estimation.loading ?? false
  const maximumError = maxSelected ? migration?.maximum.estimation.error : null
  const migrationAmountError = migration && !maxSelected ? transfer.amountError : undefined
  const amount = selectedAmount ?? amountField.value
  const notice = migration
    ? maximumError
      ? {
          message: maximumError instanceof Error ? maximumError.message : t('swap.maxFailed')
        }
      : migrationAmountError
        ? { message: migrationAmountError }
        : transfer.balanceError
    : (transfer.depositErrors.find(Boolean) ??
      transfer.balanceError ??
      route.maximumError ??
      route.error ??
      route.feeError)
  if (!transfer.available) {
    return (
      <div className="flex flex-1 items-center justify-center px-5">
        <p className="text-center text-muted">{t('send.noAccount')}</p>
      </div>
    )
  }

  return (
    <>
      <div className="page-content min-h-0 !px-4 pt-4">
        <div className="space-y-2">
          <BalanceTransferAmount
            asset={asset}
            amount={{
              label: t('send.assetAmount', { symbol: 'ZEC' }),
              ...amountField,
              ...(migration && {
                value: amount,
                invalid: Boolean(migrationAmountError),
                disabled: loadingMaximum,
                onChange: value => {
                  migration.maximum.clearMaximum()
                  amountField.onChange(value)
                }
              })
            }}
            balance={transfer.balance ?? '—'}
            max={
              migration
                ? {
                    disabled: !transfer.balance || Number(transfer.balance) <= 0 || loadingMaximum,
                    loading: loadingMaximum,
                    selected: selectedAmount !== null,
                    onClick: migration.maximum.selectMaximum
                  }
                : transfer.maximum
            }
          />
          {accounts}
          {!migration && <ZcashTransferRoute route={route} />}
          {notice && <TransactionNotice {...notice} />}
        </div>
      </div>
      <div className="page-footer">
        {!migration && <ZcashTransferSyncStatus progress={sync.progress} />}
        <Button
          size="wallet"
          disabled={
            migration
              ? loadingMaximum ||
                migration.maximum.maximumPending ||
                Boolean(migrationAmountError) ||
                !parseMigrationAmount(amount)
              : action.disabled
          }
          isLoading={!migration && action.loading}
          onClick={
            migration
              ? () => migration.open({ kind: maxSelected ? 'max' : 'exact', amount })
              : action.onContinue
          }
          className="h-[45px] w-full"
        >
          {action.label}
        </Button>
      </div>
      {!migration && <ZcashTransferReview transfer={transfer} />}
    </>
  )
}

function DepositWithdrawForm({
  receiveEntry,
  fixedShield
}: {
  readonly receiveEntry: boolean
  readonly fixedShield?: ShieldFundsFormProps
}) {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const swapSlippageBps = useSwapPreferences(state => Math.round(state.slippage * 100))
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const location = useLocation()
  const routerNavigate = useRouterNavigate()
  const fixedDirection = fixedShield?.direction
  const [publicAddress, setPublicAddress] = useState<string>(
    () => location.state?.retryDraft?.sourceAddress ?? ''
  )
  const [shieldSlippageBps, setShieldSlippageBps] = useState(1)
  const slippageBps = fixedDirection === 'shield' ? shieldSlippageBps : swapSlippageBps
  const fixedDomains = fixedDirection ? fixedShieldFundsDomains(fixedDirection) : null
  const walletMode =
    !fixedDirection &&
    (params.get('mode') === 'private' || (receiveEntry && params.get('from') === 'private'))
      ? 'private'
      : 'public'
  const routeFrom = fixedDomains?.from ?? params.get('from')
  const routeTo = fixedDomains?.to ?? (receiveEntry ? 'shield' : params.get('to'))
  const intent = fixedDirection
    ? null
    : receiveEntry
      ? 'deposit'
      : resolveBalanceTransferIntent(params.get('intent'))
  const fixedSide = fixedTransferSide(intent)
  const routeAssetId = fixedShield ? (fixedShield.assetId ?? null) : params.get('assetId')
  const startsWithPicker =
    !receiveEntry && !routeAssetId && (fixedDirection === 'unshield' || intent === 'withdraw')
  const entry = receiveEntry ? 'shield' : params.get('entry')
  const shieldEntry =
    Boolean(fixedDirection) ||
    receiveEntry ||
    (entry === 'shield' &&
      (params.get('provider') === null || params.get('provider') === 'near-confidential'))
  const { getPreviousPath, goBack, goBackSteps, navigate } = useNavigate()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const wallets = useWalletStore(state => state.wallets)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount, catalog, loading: accountLoading } = useActiveAccountNetworks()
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const incognito = getIncognito(activeAccount, currentNetwork)
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(
    activeAccount?.walletSource,
    currentWallet?.keySource
  )
  const scopeKey = `${currentNetwork}:${effective?.walletId ?? ''}:${effective?.accountId ?? ''}:${endpointRuntimeKey}`
  const preferenceKey =
    shieldEntry && !receiveEntry && !fixedDirection && effective
      ? shieldTransferPreferenceKey(currentNetwork, effective.walletId, effective.accountId)
      : null
  const draftState = fixedDirection ? null : location.state
  const initialDraft = initialBalanceTransferDraft({
    state: draftState,
    scope: scopeKey,
    mode: walletMode,
    routeFrom,
    routeTo,
    routeAssetId,
    intent
  })
  const initialRouteState = useRef(draftState).current
  const launchDraft = initialBalanceTransferDraft({
    state: initialRouteState,
    scope: scopeKey,
    mode: walletMode,
    routeFrom,
    routeTo,
    routeAssetId,
    intent
  })
  const restoredLaunchDraft = readBalanceTransferDraft(initialRouteState, scopeKey)
  const launchHasDraft =
    restoredLaunchDraft !== null &&
    (!fixedSide || restoredLaunchDraft[fixedSide] === launchDraft[fixedSide])
  const moveAssetHint = readBalanceTransferAssetHint(location.state, scopeKey, initialDraft.assetId)
  const latestScopeKey = useRef(scopeKey)
  latestScopeKey.current = scopeKey
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [assetPickerOpen, setAssetPickerOpen] = useState(startsWithPicker)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [destinationAssetId, setDestinationAssetId] = useState<string | null>(
    initialDraft.destinationAssetId ?? null
  )
  const [domainPicker, setDomainPicker] = useState<'from' | 'to' | null>(null)
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [receiveExternal, setReceiveExternal] = useState(
    () => shieldDepositSource(routeFrom) === 'external'
  )
  const [receiveFundingSource, setReceiveFundingSource] = useState<FundingSource>(() =>
    routeFrom === 'zcash-shield' ? 'shielded' : 'transparent'
  )
  const [preferredReceiveProvider, setPreferredReceiveProvider] = useState<ShieldProvider | null>(
    () => {
      if (fixedShield) return fixedShield.provider ?? null
      const provider = params.get('provider')
      return provider === 'zcash-shield' || provider === 'near-confidential' ? provider : null
    }
  )
  const [nativeReceiveState, setNativeReceiveState] = useState({ reviewing: false, busy: false })
  const [shieldActivity, setShieldActivity] = useState<{
    plan: ConfidentialFundingPlan
    display?: ConfidentialActivityDisplay
  } | null>(null)
  const [pickerAccountId, setPickerAccountId] = useState<string | null>(null)
  const [draftScope, setDraftScope] = useState(scopeKey)
  const [selectedAssetId, setSelectedAssetId] = useState(initialDraft.assetId)
  const [from, setFrom] = useState<TransferDomain>(initialDraft.from)
  const [to, setTo] = useState<TransferDomain>(initialDraft.to)
  const usesConfidentialBalances =
    (from === 'shield' || to === 'shield') &&
    (!receiveEntry || (!receiveExternal && preferredReceiveProvider !== 'zcash-shield'))
  const {
    model: portfolio,
    status: loadState,
    settled: portfolioSettled,
    refresh: refreshPortfolio,
    prices: assetPrices
  } = useWalletAssets(effective?.walletId ?? null, effective?.accountId ?? null, {
    refreshConfidential: usesConfidentialBalances
  })
  const zcashBalance = useZcashBalance(
    currentNetwork,
    effective?.walletId ?? null,
    effective?.accountId ?? null
  )
  const zecPrice = selectZcashUsdPrice(assetPrices, currentNetwork)
  const fixedActionLabel =
    fixedDirection === 'shield' ? 'Shield' : fixedDirection ? 'Unshield' : undefined
  const actionLabel = t(
    `portfolio.${fixedDirection ?? intent ?? (to === 'public' ? 'withdraw' : 'deposit')}`
  )
  const [manualAmount, setAmount] = useState(initialDraft.amount)
  const [method, setMethod] = useState<'cluster' | 'directly'>(initialDraft.method)
  const [evmMoveFee, setEvmMoveFee] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const [loadedPreference, setLoadedPreference] = useState<{
    key: string
    value: ShieldTransferPreference | null
  } | null>(null)
  const rememberedMove = loadedPreference?.key === preferenceKey ? loadedPreference.value : null
  const preferenceReady = loadedPreference?.key === preferenceKey
  const [preferenceAppliedScope, setPreferenceAppliedScope] = useState<string | null>(null)
  const userEditedMove = useRef(false)
  const explicitAssetSelection = useRef(Boolean(routeAssetId))
  const userPickedMethod = useRef(launchHasDraft)
  const [catalogReady, setCatalogReady] = useState(false)
  const [managedAssets, setManagedAssets] = useState<readonly IntentsManagedAsset[]>([])
  const [catalogTokens, setCatalogTokens] = useState<readonly SwapToken[]>([])
  const shieldChainIds = useMemo(
    () => getShieldTransferChainIds(activeAccount, currentNetwork === 'mainnet'),
    [activeAccount, currentNetwork]
  )
  const privateChainIds = useMemo(
    () => incognito.transferNetworks.map(item => item.chain.id),
    [incognito]
  )
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const blockIntentWithdraw =
    resolveShieldLoginKind(activeAccount, nearMessageKey) === 'near-key-unsupported' &&
    (fixedDirection === 'unshield' || intent === 'withdraw')
  const canLoadShield =
    shieldChainIds.length > 0 ||
    canAuthorizeNearConfidentialShield(activeAccount, currentNetwork === 'mainnet', nearMessageKey)
  const hardwareShield = canLoadShield && interactionRequired
  const shieldPickerOpen =
    domainPicker !== null &&
    !receiveEntry &&
    !fixedDirection &&
    pickerAccountId === effective?.accountId
  const shieldBalanceKey = `${currentNetwork}:${effective?.walletId ?? ''}:${effective?.accountId ?? ''}`
  const {
    balances: shieldBalances,
    spendableBalances: shieldSpendableBalances,
    loading: loadingShieldBalances,
    connecting: shieldConnecting,
    error: shieldBalanceError,
    errorCode: shieldBalanceErrorCode,
    refreshBalances: loadShieldBalances
  } = useShieldBalances({
    hardware: hardwareShield,
    active: usesConfidentialBalances || shieldPickerOpen,
    enabled: canLoadShield,
    scope: effective
      ? { network: currentNetwork, keyDomainId: effective.walletId, accountId: effective.accountId }
      : null
  })
  const [hardwareReviewNeedsAuthorization, setHardwareReviewNeedsAuthorization] = useState(false)
  const shieldNeedsAuthorization =
    hardwareShield &&
    (shieldBalanceErrorCode === 'authorization_required' || hardwareReviewNeedsAuthorization)
  const shieldConnection = shieldNeedsAuthorization
    ? 'required'
    : shieldBalances
      ? 'connected'
      : accountLoading || loadingShieldBalances
        ? 'checking'
        : 'required'
  const [shieldError, setShieldError] = useState<string | null>(null)
  const [preparingShield, setPreparingShield] = useState(false)
  const [confirmingShield, setConfirmingShield] = useState(false)
  const confirmingShieldRef = useRef(false)
  const preparingShieldRef = useRef(false)
  const [confirmUncertain, setConfirmUncertain] = useState(false)
  const [cancellingShield, setCancellingShield] = useState(false)
  const confirmAttemptedPlanId = useRef<string | null>(null)
  const reviewAttempt = useRef<{ key: string; dedupKey: string } | null>(null)
  const [feeRefresh, setFeeRefresh] = useState<{
    planId: string
    selection: EvmFeeSelection
    cancelled: boolean
  } | null>(null)
  const feeRefreshRef = useRef(feeRefresh)
  const updateFeeRefresh = (next: typeof feeRefresh) => {
    feeRefreshRef.current = next
    setFeeRefresh(next)
  }
  const [preparedShield, setPreparedShield] = useState<{
    key: string
    review: ConfidentialFundingReview
    sourcePriceUsd: string | null
  } | null>(null)
  const [stationShieldDraft, setStationShieldDraft] = useState<{
    key: string
    sourceAmountRaw: string
    expectedOutputRaw: string
    minimumOutputRaw: string
    sourceNetworkFee: {
      raw: string
      symbol: string
      decimals: number
      gasLimit?: string
      maxFeePerGasWei?: string | null
      maxPriorityFeePerGasWei?: string | null
      gasPriceWei?: string | null
      transactionType?: 'legacy' | 'eip1559'
      l1FeeWei?: string
      storageReserveRaw?: string
      attachedDepositsRaw?: string
    }
    expiresAt: number
    quoteTimeEstimateSeconds?: number
    quoteAppFeeBps?: number
    request: PrepareConfidentialFundingRequest
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    setCatalogReady(false)
    void (async () => {
      try {
        const cached = await swapTokenCatalogClient.readCached()
        if (!cancelled && cached.length) {
          setCatalogTokens(cached)
          setManagedAssets(resolveManagedIntentsCatalog(cached))
        }
        const tokens = await swapTokenCatalogClient.refresh()
        if (!cancelled) {
          setCatalogTokens(tokens)
          setManagedAssets(resolveManagedIntentsCatalog(tokens))
        }
      } catch {
        if (!cancelled) {
          setCatalogTokens([])
          setManagedAssets([])
        }
      } finally {
        if (!cancelled) setCatalogReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [currentNetwork, endpointRuntimeKey])

  useEffect(() => {
    if (!preferenceKey) return
    let cancelled = false
    void chrome.storage.local
      .get(preferenceKey)
      .then(result => {
        if (cancelled) return
        setLoadedPreference({
          key: preferenceKey,
          value: readShieldTransferPreference(result[preferenceKey])
        })
      })
      .catch(() => {
        if (!cancelled) setLoadedPreference({ key: preferenceKey, value: null })
      })
    return () => {
      cancelled = true
    }
  }, [preferenceKey])

  useEffect(() => {
    setHardwareReviewNeedsAuthorization(false)
    setShieldError(null)
  }, [shieldBalanceKey, usesConfidentialBalances])

  useEffect(() => {
    if (!shieldBalances) return
    setHardwareReviewNeedsAuthorization(false)
  }, [shieldBalances])

  useEffect(() => {
    userEditedMove.current = false
    explicitAssetSelection.current = Boolean(routeAssetId)
    userPickedMethod.current = launchHasDraft
    const draft = initialBalanceTransferDraft({
      state: draftState,
      scope: scopeKey,
      mode: walletMode,
      routeFrom,
      routeTo,
      routeAssetId,
      intent
    })
    setDraftScope(scopeKey)
    setFrom(draft.from)
    setTo(draft.to)
    setSelectedAssetId(draft.assetId)
    setDestinationAssetId(draft.destinationAssetId ?? null)
    setAmount(draft.amount)
    setShieldSlippageBps(1)
    setMethod(draft.method)
    setEvmMoveFee({ kind: 'tier', tier: 'standard' })
    if (draft.maxSelected) restoreMaximum(draft.amount, null)
    else clearMaximum()
    setPreparingShield(false)
    setConfirmingShield(false)
    setCancellingShield(false)
    setShieldActivity(null)
    setShieldError(null)
    setConfirmUncertain(false)
    reviewAttempt.current = null
    setAssetPickerOpen(startsWithPicker)
    setNetworkPickerOpen(false)
    setDomainPicker(null)
    setProviderPickerOpen(false)
    setPickerAccountId(null)
    setPreferenceAppliedScope(null)
  }, [scopeKey, location.pathname, location.search])

  const nearMoveChainIds = useMemo(
    () =>
      getNearMoveChainIds({
        account: activeAccount,
        mainnet: currentNetwork === 'mainnet',
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      }),
    [activeAccount, currentNetwork]
  )
  const privateNetworks = useMemo(() => {
    const networks =
      from === 'private' || isShieldTransferRoute(from, to)
        ? incognito.transactionNetworks
        : incognito.networks
    return networks.filter(
      item => privateChainIds.includes(item.chain.id) || nearMoveChainIds.includes(item.chain.id)
    )
  }, [from, to, incognito, privateChainIds, nearMoveChainIds])
  const eligibleChainIds = isShieldTransferRoute(from, to) ? shieldChainIds : privateChainIds
  const moveChainIds = useMemo(() => {
    const chains = [...eligibleChainIds, ...nearMoveChainIds]
    return from === 'private'
      ? chains.filter(id => privateNetworks.some(item => item.chain.id === id))
      : chains
  }, [eligibleChainIds, from, nearMoveChainIds, privateNetworks])
  const currentShieldBalances = useMemo(
    () =>
      from === 'shield'
        ? (shieldSpendableBalances ?? shieldPortfolioBalances(portfolio, 'spendableRaw'))
        : (shieldBalances ?? shieldPortfolioBalances(portfolio)),
    [from, shieldBalances, shieldSpendableBalances, portfolio]
  )
  const shieldAssets = useMemo(
    () => listShieldFundingAssets(portfolio, managedAssets, catalogTokens, currentNetwork),
    [portfolio, managedAssets, catalogTokens, currentNetwork]
  )
  const shieldSolanaAssets = useMemo(
    () =>
      fixedDirection === 'unshield'
        ? listShieldSolanaWithdrawAssets(portfolio, catalogTokens, currentNetwork)
        : [],
    [fixedDirection, portfolio, catalogTokens, currentNetwork]
  )
  const assets = useMemo<TransferAsset[]>(() => {
    if (!portfolio) return []
    const chains = new Map(portfolio.chains.map(chain => [chain.chain.id, chain]))
    const publicAssets = portfolio.assets.flatMap(asset => {
      const chain = chains.get(asset.asset.chainId)
      if (
        !chain ||
        !moveChainIds.includes(chain.chain.id) ||
        chain.chain.capabilities.transaction.status !== 'available' ||
        (chain.chain.family === 'near' &&
          (!catalogReady ||
            !isNearIncognitoCatalogAsset(asset, managedAssets, catalogTokens, currentNetwork)))
      )
        return []
      return [{ asset, chain }]
    })
    const fallbackAssets =
      shieldEntry || intent
        ? shieldAssets
        : shieldFundingSources(shieldAssets, currentShieldBalances)
    const existing = new Set(publicAssets.map(item => item.asset.asset.id))
    return [
      ...publicAssets,
      ...fallbackAssets
        .filter(
          item =>
            (moveChainIds.includes(item.chain.chain.id) ||
              (fixedDirection === 'unshield' &&
                item.chain.chain.id === getZcashChainId(currentNetwork) &&
                eligibleChainIds.length > 0)) &&
            !existing.has(item.asset.asset.id)
        )
        .map(({ asset, chain }) => ({ asset, chain })),
      ...shieldSolanaAssets.map(({ asset, chain }) => ({ asset, chain }))
    ]
  }, [
    portfolio,
    currentShieldBalances,
    shieldAssets,
    shieldSolanaAssets,
    eligibleChainIds,
    moveChainIds,
    shieldEntry,
    intent,
    fixedDirection,
    currentNetwork,
    catalogReady,
    managedAssets,
    catalogTokens
  ])
  const defaultAssetId = useMemo(
    () =>
      shieldEntry
        ? selectShieldTransferAssetId({
            assets,
            from,
            eligibleChainIds,
            managedAssets,
            catalogTokens,
            network: currentNetwork,
            shieldBalances: currentShieldBalances
          })
        : selectDefaultTransferAssetId({
            assets,
            from,
            to,
            eligibleChainIds,
            nearChainIds: nearMoveChainIds
          }),
    [
      assets,
      from,
      to,
      eligibleChainIds,
      nearMoveChainIds,
      shieldEntry,
      managedAssets,
      catalogTokens,
      currentNetwork,
      currentShieldBalances
    ]
  )
  useEffect(() => {
    if (
      !preferenceKey ||
      !effective ||
      !preferenceReady ||
      !catalogReady ||
      !portfolioSettled ||
      assets.length === 0 ||
      (usesConfidentialBalances &&
        rememberedMove?.from === 'shield' &&
        shieldConnection === 'checking') ||
      preferenceAppliedScope === scopeKey ||
      draftScope !== scopeKey
    )
      return
    if (!userEditedMove.current && !launchHasDraft) {
      const useRememberedDomains = !fixedSide && !routeFrom && !routeTo && rememberedMove !== null
      const preferredFrom = useRememberedDomains ? rememberedMove.from : launchDraft.from
      const preferredTo = useRememberedDomains ? rememberedMove.to : launchDraft.to
      const preferredAssetId = routeAssetId ?? rememberedMove?.assetId ?? null
      const preferredAsset = selectShieldTransferAssetId({
        assets,
        from: preferredFrom,
        eligibleChainIds,
        managedAssets,
        catalogTokens,
        network: currentNetwork,
        shieldBalances: currentShieldBalances,
        preferredAssetId
      })
      const fallbackToPublic = !fixedSide && preferredFrom === 'shield' && !preferredAsset
      const nextFrom = fallbackToPublic ? 'public' : preferredFrom
      const nextTo = fallbackToPublic ? 'shield' : preferredTo
      const nextAsset = fallbackToPublic
        ? selectShieldTransferAssetId({
            assets,
            from: 'public',
            eligibleChainIds,
            managedAssets,
            catalogTokens,
            network: currentNetwork,
            preferredAssetId: routeAssetId
          })
        : preferredAsset
      if (!nextAsset && !routeAssetId) return
      setFrom(nextFrom)
      setTo(nextTo)
      if (!routeAssetId) setSelectedAssetId(nextAsset)
      setDestinationAssetId(
        !routeAssetId && nextFrom === 'shield' ? (rememberedMove?.destinationAssetId ?? null) : null
      )
    }
    setPreferenceAppliedScope(scopeKey)
  }, [
    preferenceKey,
    effective,
    preferenceReady,
    catalogReady,
    portfolioSettled,
    usesConfidentialBalances,
    shieldConnection,
    currentShieldBalances,
    preferenceAppliedScope,
    draftScope,
    scopeKey,
    launchHasDraft,
    launchDraft,
    routeFrom,
    routeTo,
    routeAssetId,
    fixedSide,
    rememberedMove,
    assets,
    eligibleChainIds,
    managedAssets,
    catalogTokens,
    currentNetwork
  ])
  const zcashAssetId = `${getZcashChainId(currentNetwork)}/slip44:133`
  const zcashMoveRecipients = getConfidentialZcashTransferRecipients(activeAccount, currentNetwork)
  const zcashPublicAddress = zcashMoveRecipients.find(
    item => item.privacy === 'transparent'
  )?.address
  const zcashReceiveAddress = zcashMoveRecipients.find(item => item.privacy === 'shielded')?.address
  const currentZcashAccount = currentWallet?.accounts.find(
    account => account.id === currentAccountId
  )
  const fundingOptions = useZcashFundingOptions(
    zcashBalance,
    currentZcashAccount?.addresses,
    zcash.keySource,
    currentNetwork,
    zcash.bonsai && preferredReceiveProvider !== 'near-confidential'
  )
  const shieldSources =
    fixedDirection === 'shield' ? getZcashShieldSources(fundingOptions, zcashBalance) : []
  const reviewScope = nativeReceiveState.reviewing || nativeReceiveState.busy ? scopeKey : null
  const shieldSource = useReviewSnapshot(
    reviewScope,
    shieldSources.find(item => item.address === publicAddress) ??
      shieldSources.find(item => Number(item.available) > 0) ??
      shieldSources[0]
  )
  const fixedZcashSource =
    fixedDirection === 'unshield' ? 'shielded' : (shieldSource?.type ?? 'transparent')
  const fixedZcashSelfTransfer = fixedDirection
    ? resolveZcashSelfTransfer(
        currentZcashAccount?.addresses,
        fixedZcashSource,
        currentNetwork,
        shieldSource?.address
      )
    : null
  const fixedZcashNativeAvailable = Boolean(
    fixedZcashSelfTransfer && !getFundingSourceUnavailableReason(zcash.keySource, fixedZcashSource)
  )
  const fixedZcashAvailable =
    fixedDirection === 'unshield'
      ? getFundingBalance(zcashBalance, 'shielded').available
      : (shieldSource?.available ?? '0')
  const fixedNearZecAsset =
    fixedDirection === 'unshield' && zcashPublicAddress
      ? shieldAssets.find(item => item.asset.asset.id === zcashAssetId)
      : undefined
  const fixedNearZecRaw =
    fixedNearZecAsset && currentShieldBalances
      ? getConfidentialAvailableForAsset(
          currentShieldBalances,
          fixedNearZecAsset.managed.protocolAssetId
        )
      : null
  const canSpendPublicZec = Boolean(
    zcashPublicAddress && !getFundingSourceUnavailableReason(zcash.keySource, 'transparent')
  )
  const supportsConfidentialZec =
    (receiveEntry || fixedDirection === 'shield') &&
    canLoadShield &&
    Boolean(zcashPublicAddress) &&
    canFundNativeZecConfidential({
      account: activeAccount,
      network: currentNetwork,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      keySource: zcash.keySource,
      fundingSource: fixedDirection === 'shield' ? fixedZcashSource : receiveFundingSource
    })
  const canSpendShieldedZec = Boolean(
    zcashReceiveAddress &&
    supportsConfidentialZec &&
    !getFundingSourceUnavailableReason(zcash.keySource, 'shielded')
  )
  const defaultReceiveZec =
    zcashReceiveAddress && (preferredReceiveProvider === 'zcash-shield' || !canLoadShield)
  const receiveAssetId = receiveEntry
    ? (selectedAssetId ?? (defaultReceiveZec ? zcashAssetId : defaultAssetId))
    : null
  const receiveZec = receiveAssetId === zcashAssetId
  const shieldedZecReceive = receiveZec && receiveFundingSource === 'shielded' && !receiveExternal
  const externalReceive =
    receiveEntry && (receiveExternal || (receiveZec && !shieldedZecReceive && !canSpendPublicZec))
  const receiveSource = externalReceive
    ? 'external'
    : shieldedZecReceive
      ? 'zcash-shield'
      : receiveZec
        ? 'public'
        : from
  const { assetId: fixedAssetId, provider: fixedProvider } = useReviewSnapshot(
    reviewScope,
    selectShieldFundsAsset({
      direction: fixedDirection,
      selectedAssetId,
      defaultAssetId,
      zcashAssetId,
      preferredProvider: preferredReceiveProvider,
      nativeAvailable: fixedZcashNativeAvailable,
      nativeFunded: Number(fixedZcashAvailable) > 0,
      confidentialZecFunded: BigInt(fixedNearZecRaw ?? '0') > 0n
    })
  )
  const fixedZec = fixedAssetId === zcashAssetId
  const fixedAvailableProviders = {
    'zcash-shield': fixedZec && fixedZcashNativeAvailable,
    'near-confidential':
      fixedZec &&
      (fixedDirection === 'shield'
        ? supportsConfidentialZec && canSpendPublicZec
        : Boolean(fixedNearZecAsset && fixedNearZecRaw && BigInt(fixedNearZecRaw) > 0n))
  }
  const fixedZecForm = fixedZec && (fixedDirection === 'shield' || fixedProvider === 'zcash-shield')
  const migrationTarget =
    fixedDirection === 'unshield' &&
    fixedZec &&
    fixedProvider === 'zcash-shield' &&
    fixedZcashNativeAvailable
      ? migrationAddresses(currentNetwork, currentWallet, currentZcashAccount, 'shielded')
      : null
  const publicAddresses =
    migrationTarget && fixedZcashSelfTransfer
      ? [migrationTarget.to, fixedZcashSelfTransfer.toAddress]
      : shieldSources.map(item => item.address)
  const selectedPublicAddress =
    shieldSource?.address ??
    (publicAddresses.includes(publicAddress) ? publicAddress : publicAddresses[0])
  const unshieldMigration =
    migrationTarget && migrationTarget.to === selectedPublicAddress ? migrationTarget : undefined
  const selected =
    (fixedZecForm
      ? null
      : assets.find(
          item =>
            item.asset.asset.id ===
            (fixedDirection
              ? fixedAssetId
              : receiveEntry
                ? receiveAssetId
                : (selectedAssetId ?? defaultAssetId))
        )) ?? null
  const externalAssets = useMemo(
    () =>
      receiveEntry && canLoadShield && activeAccount
        ? listExternalShieldReceiveAssets(currentNetwork, catalogTokens)
        : [],
    [receiveEntry, canLoadShield, activeAccount, currentNetwork, catalogTokens, endpointRuntimeKey]
  )
  const externalAsset = externalAssets.find(item => item.assetId === receiveAssetId) ?? null
  useEffect(() => {
    setEvmMoveFee({ kind: 'tier', tier: 'standard' })
  }, [selected?.chain.chain.id])
  const requestedChainId = selectedAssetId?.split('/')[0]
  const requestedChain = portfolio?.chains.find(chain => chain.chain.id === requestedChainId)
  const requestedAssetKnown =
    portfolio?.assets.some(asset => asset.asset.id === selectedAssetId) ||
    portfolio?.confidential?.assets.some(asset => asset.assetId === selectedAssetId)
  const requestedNearMoveUnsupported = Boolean(
    catalogReady &&
    selectedAssetId &&
    portfolio?.assets.some(
      asset =>
        asset.asset.id === selectedAssetId &&
        asset.asset.chainId.startsWith('near:') &&
        !isNearIncognitoCatalogAsset(asset, managedAssets, catalogTokens, currentNetwork)
    )
  )
  const requestedAssetUnavailable = Boolean(
    portfolioSettled &&
    portfolio &&
    activeAccount &&
    selectedAssetId &&
    (requestedNearMoveUnsupported ||
      !requestedChain ||
      (requestedChain.status === 'ready' &&
        (!moveChainIds.includes(requestedChain.chain.id) ||
          requestedChain.chain.capabilities.transaction.status !== 'available' ||
          !requestedAssetKnown)))
  )
  const pendingAssetHint =
    !selected && !requestedAssetUnavailable && selectedAssetId === initialDraft.assetId
      ? moveAssetHint
      : null
  const pickerRows = useMemo(
    () =>
      listBalanceTransferAssetPickerRows({
        assets: fixedDirection
          ? [
              ...assets.filter(
                item =>
                  item.chain.chain.family === 'evm' &&
                  resolveShieldManagedAsset(
                    item.asset,
                    managedAssets,
                    catalogTokens,
                    currentNetwork
                  )
              ),
              ...listNearShieldPickerAssets({
                assets,
                managedAssets,
                catalogTokens,
                network: currentNetwork,
                from,
                shieldBalances: currentShieldBalances
              })
            ]
          : assets,
        includeEmpty: receiveEntry || Boolean(fixedDirection || intent),
        from,
        network: currentNetwork,
        prices: assetPrices,
        portfolio,
        shieldBalances: currentShieldBalances,
        managedAssets,
        catalogTokens
      }),
    [
      assets,
      receiveEntry,
      from,
      currentNetwork,
      assetPrices,
      portfolio,
      currentShieldBalances,
      managedAssets,
      catalogTokens,
      fixedDirection,
      intent
    ]
  )
  const shieldAssetPicker = shieldEntry || from === 'shield' || to === 'shield'
  const withdrawalPicker = fixedDirection === 'unshield' || intent === 'withdraw'
  const evmShieldPickerRows: ShieldTokenPickerItem[] = pickerRows.map(item => ({
    key: item.asset.asset.id,
    assetId: item.asset.asset.id,
    contractAddress:
      item.asset.asset.namespace === 'erc20' ? item.asset.asset.reference : undefined,
    name: item.asset.metadata.name,
    symbol: item.asset.metadata.symbol,
    iconUrl: item.asset.metadata.iconUrl,
    chainName: item.chain.chain.displayName,
    subtitle:
      !receiveEntry && from === 'shield' ? SHIELD_PROVIDERS['near-confidential'].name : undefined,
    chainId: item.chain.chain.id,
    badgeBlockchain: resolveChainIconAlias(
      item.chain.chain.family,
      item.chain.chain.displayName,
      item.chain.chain.id
    ),
    availableRaw: item.sourceRaw,
    decimals: item.asset.metadata.decimals,
    priceUsd: findAssetPrice(assetPrices, item.asset.asset.id)?.priceUsd,
    disabledReason:
      withdrawalPicker && BigInt(item.sourceRaw) === 0n ? t('swap.noBalance') : undefined
  }))
  const receivePickerRows: ShieldTokenPickerItem[] = receiveEntry
    ? [
        ...(externalReceive
          ? externalAssets
              .filter(item => !zcashReceiveAddress || item.assetId !== zcashAssetId)
              .map(item => ({
                key: item.assetId,
                assetId: item.assetId,
                symbol: item.token.symbol,
                chainName: item.chain.displayName,
                chainId: item.chain.id,
                badgeBlockchain: resolveChainIconAlias(
                  item.chain.family,
                  item.chain.displayName,
                  item.chain.id
                ),
                decimals: item.token.decimals
              }))
          : evmShieldPickerRows),
        ...(zcashReceiveAddress
          ? [
              {
                key: zcashAssetId,
                assetId: zcashAssetId,
                symbol: 'ZEC',
                ...getZcashTokenPickerChain(currentNetwork),
                nativeIconChain: 'zcash',
                decimals: ZEC_DECIMALS,
                ...(externalReceive
                  ? {}
                  : {
                      availableRaw: parseDisplayUnitAmount(
                        getFundingBalance(zcashBalance, receiveFundingSource).available,
                        ZEC_DECIMALS
                      ),
                      priceUsd: zecPrice
                    })
              }
            ]
          : [])
      ]
    : []
  const providerAssetRows: readonly ShieldTokenPickerItem[] = fixedDirection
    ? [
        ...evmShieldPickerRows,
        ...(fixedZcashNativeAvailable || (fixedDirection === 'shield' && supportsConfidentialZec)
          ? [
              {
                key: zcashAssetId,
                assetId: zcashAssetId,
                symbol: 'ZEC',
                ...getZcashTokenPickerChain(currentNetwork),
                nativeIconChain: 'zcash',
                zcashFundingSource: fixedZcashSource,
                availableRaw: parseDisplayUnitAmount(fixedZcashAvailable, ZEC_DECIMALS),
                decimals: ZEC_DECIMALS,
                priceUsd: zecPrice,
                disabledReason:
                  withdrawalPicker && Number(fixedZcashAvailable) <= 0
                    ? t('swap.noBalance')
                    : undefined
              } satisfies ShieldTokenPickerItem
            ]
          : []),
        ...(fixedDirection === 'unshield' && fixedNearZecAsset
          ? [
              {
                key: `near-confidential:${zcashAssetId}`,
                assetId: zcashAssetId,
                symbol: 'ZEC',
                ...getZcashTokenPickerChain(currentNetwork),
                subtitle: SHIELD_PROVIDERS['near-confidential'].name,
                nativeIconChain: 'zcash',
                availableRaw: fixedNearZecRaw ?? '0',
                decimals: ZEC_DECIMALS,
                priceUsd: zecPrice,
                disabledReason:
                  BigInt(fixedNearZecRaw ?? '0') > 0n ? undefined : t('swap.noBalance')
              }
            ]
          : []),
        ...shieldSolanaAssets.map(item => {
          const availableRaw =
            (currentShieldBalances &&
              getConfidentialAvailableForAsset(
                currentShieldBalances,
                item.managed.protocolAssetId
              )) ??
            '0'
          return {
            key: item.asset.asset.id,
            assetId: item.asset.asset.id,
            name: item.asset.metadata.name,
            symbol: item.asset.metadata.symbol,
            iconUrl: item.asset.metadata.iconUrl,
            chainName: item.chain.chain.displayName,
            subtitle: SHIELD_PROVIDERS['near-confidential'].name,
            chainId: item.chain.chain.id,
            badgeBlockchain: resolveChainIconAlias(
              item.chain.chain.family,
              item.chain.chain.displayName,
              item.chain.chain.id
            ),
            ...(item.asset.asset.kind === 'native' ? { nativeIconChain: 'solana' } : {}),
            availableRaw,
            decimals: item.asset.metadata.decimals,
            priceUsd: findAssetPrice(assetPrices, item.asset.asset.id)?.priceUsd,
            disabledReason: BigInt(availableRaw) > 0n ? undefined : t('swap.noBalance')
          } satisfies ShieldTokenPickerItem
        })
      ]
    : receiveEntry
      ? receivePickerRows
      : evmShieldPickerRows
  const groupedAssetPicker = Boolean(fixedDirection || intent)
  const getTokenPickerBalance = (item: TransferPickerRow) =>
    'key' in item
      ? shieldTokenPickerBalance({ ...item, pinned: item.key === zcashAssetId })
      : {
          availableRaw: item.sourceRaw,
          symbol: item.asset.metadata.symbol,
          decimals: item.asset.metadata.decimals,
          isNative: item.asset.asset.kind === 'native',
          valueUsd: item.valueUsd
        }
  const selectionRows: readonly TransferPickerRow[] = shieldAssetPicker
    ? providerAssetRows
    : pickerRows
  const withdrawalReady =
    withdrawalPicker &&
    loadState === 'ready' &&
    catalogReady &&
    (from !== 'shield' || currentShieldBalances !== null || !canLoadShield)
  const accountNetwork = activeAccount?.networks.find(
    item => item.chain.id === selected?.chain.chain.id
  )
  const mainAddress =
    accountNetwork?.addresses.find(address => address.preferredForReceive)?.value ?? ''
  const privateAddress =
    privateNetworks.find(item => item.chain.id === selected?.chain.chain.id)
      ?.privateExecutionAddress ?? ''
  const shieldAccountAddress = from === 'private' ? privateAddress : mainAddress
  const fixedNearZecWithdraw = Boolean(
    fixedNearZecAsset && fixedZec && fixedProvider === 'near-confidential'
  )
  // SOL and Solana USDC leave Shield only for this account's own Solana address.
  const fixedSolanaAsset = shieldSolanaAssets.find(item => item.asset.asset.id === fixedAssetId)
  const fixedSolanaWithdraw = Boolean(fixedSolanaAsset)
  const eligible = Boolean(
    selected &&
    (from !== 'private' || privateAddress) &&
    (from !== 'public' ||
      getNetworkExecutionCapabilities(
        activeAccount,
        selected.chain.chain.id,
        'main',
        currentNetwork
      ).transaction) &&
    (moveChainIds.includes(selected.chain.chain.id) ||
      ((fixedNearZecWithdraw || fixedSolanaWithdraw) && canLoadShield))
  )
  const direction: PrivateBalanceTransferDirection =
    from === 'private' ? 'private-to-main' : 'main-to-private'
  const publicRaw = selected ? getTransferDomainBalanceRaw(selected.asset, 'public') : null
  const privateRaw = selected ? getTransferDomainBalanceRaw(selected.asset, 'private') : null
  const sourceRaw = selected ? getTransferDomainBalanceRaw(selected.asset, from) : null
  const nativeFeeAsset =
    selected?.chain.chain.family === 'evm' || selected?.chain.chain.family === 'near'
      ? (portfolio?.assets.find(
          asset =>
            asset.asset.chainId === selected.asset.asset.chainId && asset.asset.kind === 'native'
        ) ?? null)
      : null
  const nativeFeeRaw =
    nativeFeeAsset && from !== 'shield' ? getTransferDomainBalanceRaw(nativeFeeAsset, from) : null
  const tokenFeeBalanceError =
    selected?.chain.chain.family === 'evm' &&
    selected.asset.asset.kind === 'token' &&
    nativeFeeAsset &&
    nativeFeeRaw !== null
      ? getEvmTokenFeeBalanceError(
          'token',
          nativeFeeRaw,
          formatSymbol(nativeFeeAsset.metadata.symbol)
        )
      : null
  const supportedPair = isClusterTransferRoute(from, to)
  const nearPublicPrivate = Boolean(
    selected && nearMoveChainIds.includes(selected.chain.chain.id) && supportedPair
  )
  const nearMove = nearPublicPrivate
    ? resolveNearIncognitoMove({
        network: currentNetwork,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
        method,
        from,
        to,
        mainAccountId: mainAddress,
        peaAccountId: privateAddress || null,
        accountIndex: activeAccount?.accountIndex ?? 0,
        walletSource:
          activeAccount?.walletSource.kind === 'private-key'
            ? { ...activeAccount.walletSource, accountIndex: activeAccount.accountIndex }
            : (activeAccount?.walletSource ?? null)
      })
    : null
  const source =
    selected && privateChainIds.includes(selected.chain.chain.id) && mainAddress && privateAddress
      ? resolvePrivateBalanceTransferSource({
          direction,
          mainBalanceRaw: publicRaw ?? '0',
          privateBalanceRaw: privateRaw ?? '0',
          mainAddress,
          privateAddress
        })
      : nearMove?.ok
        ? {
            availableRaw: (from === 'private' ? privateRaw : publicRaw) ?? '0',
            sender: nearMove.sender,
            recipient: nearMove.recipient,
            executionMode: nearMove.executionMode
          }
        : nearPublicPrivate &&
            direction === 'main-to-private' &&
            destinationAssetId !== null &&
            mainAddress
          ? {
              availableRaw: publicRaw ?? '0',
              sender: mainAddress,
              recipient: mainAddress,
              executionMode: 'main' as const
            }
          : null
  const shieldPair =
    !externalReceive &&
    eligible &&
    isShieldTransferRoute(from, to) &&
    ((selected && shieldChainIds.includes(selected.chain.chain.id)) ||
      fixedNearZecWithdraw ||
      fixedSolanaWithdraw ||
      (selected &&
        nearMoveChainIds.includes(selected.chain.chain.id) &&
        (selected.asset.asset.id === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID ||
          resolveShieldManagedAsset(
            selected.asset,
            managedAssets,
            catalogTokens,
            currentNetwork
          ) !== null)))
  const gasStationFundingAddress =
    shieldPair && from !== 'shield' ? shieldAccountAddress : (source?.sender ?? '')
  const privateTransferChainIds = useMemo(
    () =>
      to === 'private'
        ? privateNetworks.map(item => item.chain.id)
        : [...privateChainIds, ...nearMoveChainIds],
    [privateNetworks, privateChainIds, nearMoveChainIds, to]
  )
  const privateTransferChains = useMemo(
    () =>
      activeAccount?.networks.map(network => ({
        chain: network.chain,
        status: 'ready' as const,
        assets: [],
        errorCodes: []
      })) ?? [],
    [activeAccount]
  )
  const privateTransferOptions = useMemo(
    () =>
      supportedPair && selected && eligible
        ? listPrivateTransferDestinationAssets({
            source: selected,
            assets,
            catalogAssets: shieldAssets,
            eligibleChainIds: privateTransferChainIds,
            chains: privateTransferChains,
            catalogProtocolAssetIds: catalogTokens.map(token => token.assetId)
          })
        : [],
    [
      supportedPair,
      selected,
      eligible,
      assets,
      shieldAssets,
      privateTransferChainIds,
      privateTransferChains,
      catalogTokens
    ]
  )
  const privateTransferDestination = supportedPair
    ? destinationAssetId
      ? (privateTransferOptions.find(item => item.asset.asset.id === destinationAssetId) ?? null)
      : selected
    : null
  const crossChainPrivateTransfer = supportedPair && destinationAssetId !== null
  const clusterPair =
    !crossChainPrivateTransfer && supportedPair && eligible && Boolean(source && privateAddress)
  const clusterSelected = method === 'cluster' && clusterPair
  const fundingRoute = Boolean(shieldPair || clusterSelected)
  const fundingReady =
    !shieldPair || (from === 'shield' ? shieldConnection === 'connected' : canLoadShield)
  const managedAsset = useMemo(() => {
    if (fixedNearZecWithdraw) return fixedNearZecAsset?.managed ?? null
    if (fixedSolanaAsset) return fixedSolanaAsset.managed
    if (!selected) return null
    return (
      resolveShieldManagedAsset(selected.asset, managedAssets, catalogTokens, currentNetwork) ??
      (nearPublicPrivate && !receiveEntry
        ? nearWrappedClusterAsset(
            {
              id: selected.asset.asset.id,
              chainId: selected.asset.asset.chainId,
              decimals: selected.asset.metadata.decimals
            },
            catalogTokens
          )
        : null)
    )
  }, [
    fixedNearZecWithdraw,
    fixedNearZecAsset,
    fixedSolanaAsset,
    selected?.asset,
    managedAssets,
    catalogTokens,
    currentNetwork,
    nearPublicPrivate,
    receiveEntry
  ])
  const { available: receiveProviders, selected: receiveProvider } = resolveShieldReceiveProvider({
    nativeZec: receiveZec,
    preferred: preferredReceiveProvider,
    canReceiveNativeZec:
      !shieldedZecReceive && Boolean(zcashReceiveAddress) && (externalReceive || canSpendPublicZec),
    nearSupportsAsset:
      receiveEntry &&
      canLoadShield &&
      (externalReceive
        ? Boolean(externalAsset)
        : receiveZec
          ? supportsConfidentialZec &&
            (shieldedZecReceive ? canSpendShieldedZec : canSpendPublicZec)
          : Boolean(managedAsset))
  })
  const nativeReceive = receiveEntry && receiveZec && !externalReceive && receiveProvider !== null
  const clusterAvailable = Boolean(clusterPair && managedAsset && effective)
  const destinationOptions = useMemo(() => {
    if (from !== 'shield' || !selected || !managedAsset) return []
    if (fixedDirection === 'unshield') return [{ ...selected, managed: managedAsset }]
    const destinations = to === 'private' ? privateNetworks : activeAccount?.networks
    const options = shieldAssets.filter(item =>
      destinations?.some(
        network =>
          network.chain.id === item.chain.chain.id &&
          network.addresses.some(address => address.preferredForReceive)
      )
    )
    return listShieldMoveDestinations(
      { ...selected, managed: managedAsset },
      options,
      currentNetwork
    )
  }, [
    from,
    to,
    activeAccount,
    selected,
    managedAsset,
    shieldAssets,
    currentNetwork,
    privateNetworks,
    fixedDirection
  ])
  const networkAssets = from === 'shield' ? destinationOptions : privateTransferOptions
  const destinationNetworkOptions: ChainSelectorOption[] = [
    ...new Map(networkAssets.map(item => [item.chain.chain.id, item])).values()
  ].map(item => ({
    id: item.chain.chain.id,
    name: item.chain.chain.displayName,
    icon: resolveChainIconAlias(
      item.chain.chain.family,
      item.chain.chain.displayName,
      item.chain.chain.id
    )
  }))
  const destination =
    from === 'shield'
      ? (destinationOptions.find(item => item.asset.asset.id === destinationAssetId) ??
        destinationOptions.find(item => item.asset.asset.id === selected?.asset.asset.id) ??
        null)
      : null
  useEffect(() => {
    if (
      !preferenceKey ||
      preferenceAppliedScope !== scopeKey ||
      !userEditedMove.current ||
      !catalogReady ||
      !portfolioSettled ||
      !selected ||
      !eligible ||
      !managedAsset ||
      !isShieldTransferRoute(from, to) ||
      (from === 'shield' && !destination) ||
      (from === 'shield'
        ? !currentShieldBalances ||
          BigInt(
            getConfidentialAvailableForAsset(currentShieldBalances, managedAsset.protocolAssetId) ??
              '0'
          ) === 0n
        : getTransferDomainBalanceRaw(selected.asset, from) === null)
    )
      return
    const preference: ShieldTransferPreference = {
      provider: 'near-confidential',
      assetId: selected.asset.asset.id,
      destinationAssetId: from === 'shield' ? (destination?.asset.asset.id ?? null) : null,
      from,
      to
    }
    void chrome.storage.local.set({ [preferenceKey]: preference }).catch(() => {})
  }, [
    preferenceKey,
    preferenceAppliedScope,
    scopeKey,
    catalogReady,
    portfolioSettled,
    selected,
    eligible,
    managedAsset,
    destination,
    from,
    to,
    currentShieldBalances
  ])
  const targetAsset =
    from === 'shield' ? destination : supportedPair ? privateTransferDestination : selected
  const canSelectTargetNetwork =
    !fixedDirection &&
    (from === 'shield' ||
      (supportedPair && (privateTransferOptions.length > 1 || crossChainPrivateTransfer)))
  const targetNetwork = (to === 'private' ? privateNetworks : activeAccount?.networks)?.find(
    item => item.chain.id === targetAsset?.chain.chain.id
  )
  const targetAddress = fixedNearZecWithdraw
    ? (zcashPublicAddress ?? '')
    : fixedSolanaWithdraw
      ? (targetNetwork?.addresses.find(address => address.privacy === 'transparent')?.value ?? '')
      : to === 'private'
        ? (targetNetwork?.privateExecutionAddress ?? '')
        : (targetNetwork?.addresses.find(address => address.preferredForReceive)?.value ?? '')
  const freshShieldBalances = from === 'shield' ? shieldSpendableBalances : shieldBalances
  const hasShieldSnapshot = freshShieldBalances !== null
  const refreshedShieldRaw =
    managedAsset && hasShieldSnapshot
      ? (getConfidentialAvailableForAsset(freshShieldBalances, managedAsset.protocolAssetId) ?? '0')
      : null
  const shieldSourceRaw =
    from === 'shield'
      ? (refreshedShieldRaw ??
        (managedAsset && currentShieldBalances
          ? (getConfidentialAvailableForAsset(
              currentShieldBalances,
              managedAsset.protocolAssetId
            ) ?? null)
          : null))
      : sourceRaw
  const routeKey = `${scopeKey}:${selected?.asset.asset.id ?? ''}:${from}:${to}:${destination?.asset.asset.id ?? destinationAssetId ?? ''}`
  const routeState =
    (selected?.chain.chain.family === 'evm' &&
      eligible &&
      supportedPair &&
      (!crossChainPrivateTransfer ||
        (privateTransferDestination &&
          privateTransferDestination.chain.chain.id !== selected.chain.chain.id &&
          mainAddress &&
          targetAddress)) &&
      toWalletEvmQuoteToken(selected.asset)) ||
    (nearPublicPrivate &&
      selected &&
      managedAsset &&
      nearDirectQuoteAsset({
        ...selected.asset.asset,
        catalogProtocolAssetId: managedAsset?.protocolAssetId
      }) &&
      (!crossChainPrivateTransfer ||
        (privateTransferDestination &&
          privateTransferDestination.chain.chain.id !== selected.chain.chain.id &&
          targetAddress)))
      ? 'supported'
      : 'unsupported'
  const methodAvailable = eligible && Boolean(source) && supportedPair && routeState === 'supported'
  const showClusterMethod = clusterPair && (!nearPublicPrivate || clusterAvailable)
  const showDirectMethod = clusterPair && (!nearPublicPrivate || methodAvailable)
  const nearDirectNative =
    nearPublicPrivate &&
    !crossChainPrivateTransfer &&
    selected?.asset.asset.kind === 'native' &&
    method === 'directly'
  const nearDirectHoldKey = `${selected?.asset.asset.id ?? ''}:${source?.sender ?? ''}:${method}`
  const [nearDirectHold, setNearDirectHold] = useState<{
    readonly key: string
    readonly raw: string
  } | null>(null)
  const nearDirectHoldRaw =
    nearDirectNative && nearDirectHold?.key === nearDirectHoldKey ? nearDirectHold.raw : null
  const maximumBalanceRaw = (fundingRoute ? shieldSourceRaw : source?.availableRaw) ?? null
  const directRecipient = crossChainPrivateTransfer ? targetAddress : source?.recipient
  const currentPriceUsd = selected
    ? findAssetPrice(assetPrices, selected.asset.asset.id)?.priceUsd
    : undefined
  const maximumScope = unshieldMigration
    ? JSON.stringify([scopeKey, 'migration', unshieldMigration])
    : `${scopeKey}:${selected?.asset.asset.id ?? selectedAssetId ?? ''}:${from}:${to}:${destinationAssetId ?? ''}`
  const gasStationSupported = useGasStationSupport({
    chainId: selected?.chain.chain.id,
    family: selected?.chain.chain.family,
    sourceDomain: from
  })
  const [stationPaysGas, setStationPaysGas] = useState(false)
  const nativeFeeFromAsset =
    from !== 'shield' && selected?.asset.asset.kind === 'native' && !stationPaysGas
  const maximum = useMaximumSelection({
    scope: maximumScope,
    priceUsd: currentPriceUsd,
    initialSelected: initialDraft.maxSelected,
    draft: { availableRaw: maximumBalanceRaw, initialAmount: initialDraft.amount },
    reserve:
      !unshieldMigration && selected && !nativeFeeFromAsset
        ? {
            family: selected.chain.chain.family,
            availableRaw: maximumBalanceRaw,
            decimals: selected.asset.metadata.decimals,
            payFeeFromAsset: false
          }
        : undefined,
    estimate: unshieldMigration
      ? {
          enabled: true,
          requestKey: maximumScope,
          decimals: ZEC_DECIMALS,
          estimate: async () => {
            const quote = await quoteMigration(unshieldMigration, { kind: 'max' })
            return {
              amountRaw: quote.amountZats,
              networkFeeRaw: quote.nu8.feeZats,
              networkFeeSymbol: 'ZEC',
              networkFeeDecimals: ZEC_DECIMALS,
              expiresAt: quote.expiresAt
            }
          }
        }
      : nativeFeeFromAsset &&
          selected &&
          maximumBalanceRaw &&
          (fundingRoute
            ? Boolean(shieldAccountAddress && managedAsset && effective)
            : Boolean(source))
        ? {
            enabled: Boolean(
              fundingRoute
                ? shieldAccountAddress && managedAsset && effective
                : source?.sender && (clusterSelected ? managedAsset : directRecipient)
            ),
            requestKey: `${maximumScope}:${clusterSelected ? 'cluster' : fundingRoute ? 'shield' : 'directly'}:${JSON.stringify(evmMoveFee)}`,
            decimals: selected.asset.metadata.decimals,
            prefetch: true,
            fallback: () =>
              fallbackTransferMaximum(
                {
                  family: selected.chain.chain.family,
                  asset: selected.asset,
                  networkFeeAsset: nativeFeeAsset ?? selected.asset
                },
                currentPriceUsd,
                maximumBalanceRaw
              ),
            estimate: async () => {
              if (clusterSelected || fundingRoute) {
                if (!managedAsset || !effective) {
                  throw new Error('Cluster maximum is unavailable')
                }
                const probeRaw = (BigInt(maximumBalanceRaw) / 2n || 1n).toString()
                const fee = clusterSelected
                  ? await confidentialFundingClient.previewClusterNetworkFee({
                      ...buildClusterPreviewRequest(probeRaw),
                      feeSelection: evmMoveFee
                    })
                  : await confidentialFundingClient.previewSourceNetworkFee({
                      ...buildDepositPreviewRequest(probeRaw),
                      ...(selected.chain.chain.family === 'evm' ? { feeSelection: evmMoveFee } : {})
                    })
                if (!fee) throw new Error('Cluster network fee is unavailable')
                if (selected.chain.chain.family === 'near') {
                  if (fee.storageReserveRaw === undefined || fee.storageFeeRaw === undefined) {
                    throw new Error('Cluster network fee is unavailable')
                  }
                  return {
                    amountRaw: nearClusterNativeMaximumRaw({
                      availableRaw: maximumBalanceRaw,
                      maximumFeeRaw: fee.raw,
                      storageReserveRaw: fee.storageReserveRaw,
                      storageDepositRaw: fee.storageFeeRaw
                    }),
                    networkFeeRaw: fee.raw,
                    networkFeeSymbol: fee.symbol,
                    networkFeeDecimals: fee.decimals
                  }
                }
                return {
                  amountRaw: spendableNativeMaximumRaw(maximumBalanceRaw, fee.raw),
                  networkFeeRaw: fee.raw,
                  networkFeeSymbol: fee.symbol,
                  networkFeeDecimals: fee.decimals
                }
              }
              if (selected.chain.chain.family === 'near') {
                if (!source || !directRecipient) {
                  throw new Error('Transfer maximum is unavailable')
                }
                return estimateNearMoveMaximum({
                  asset: selected.asset,
                  ...(privateTransferDestination
                    ? { destinationAsset: privateTransferDestination.asset }
                    : {}),
                  availableRaw: maximumBalanceRaw,
                  sender: source.sender,
                  recipient: directRecipient,
                  confidential: true,
                  purpose: crossChainPrivateTransfer
                    ? 'private-cross-chain-withdraw'
                    : 'private-transfer',
                  executionMode: source.executionMode,
                  slippageBps,
                  quoteMode
                })
              }
              const tokenIn = toWalletEvmQuoteToken(selected.asset)
              const tokenOut = privateTransferDestination
                ? toWalletEvmQuoteToken(privateTransferDestination.asset)
                : tokenIn
              if (!source || !tokenIn || !tokenOut || !directRecipient) {
                throw new Error('Transfer maximum is unavailable')
              }
              return estimateRheaRouteMaximum({
                source: createNativeTransferSource({
                  asset: selected.asset,
                  chain: selected.chain,
                  availableRaw: maximumBalanceRaw,
                  sender: source.sender
                }),
                tokenIn,
                tokenOut,
                recipient: directRecipient,
                confidential: true,
                purpose: crossChainPrivateTransfer
                  ? 'private-cross-chain-withdraw'
                  : 'private-transfer',
                executionMode: source.executionMode,
                slippageBps,
                quoteMode,
                ...(evmMoveFee.kind === 'tier' ? { feeTier: evmMoveFee.tier } : {})
              })
            }
          }
        : undefined
  })
  const {
    maxSelected,
    selectedAmount,
    selectableAmount,
    selectMaximum,
    clearMaximum,
    restoreMaximum,
    maximumPending
  } = maximum
  const maximumShield = fixedDirection === 'shield' && maxSelected
  const available =
    selected && source
      ? resolvePortfolioTransferAvailability({
          balanceRaw: source.availableRaw,
          decimals: selected.asset.metadata.decimals,
          isNative: selected.asset.asset.kind === 'native',
          maximumRaw: null
        })
      : null
  const shieldAvailable =
    selected && fundingRoute && shieldSourceRaw !== null
      ? resolvePortfolioTransferAvailability({
          balanceRaw: shieldSourceRaw,
          decimals: selected.asset.metadata.decimals,
          isNative: from !== 'shield' && selected.asset.asset.kind === 'native',
          maximumRaw: null
        })
      : null
  const buildClusterPreviewRequest = (amountRaw: string) =>
    buildShieldTransferRequest({
      network: currentNetwork,
      keyDomainId: effective!.walletId,
      accountId: effective!.accountId,
      from,
      to,
      method: 'cluster',
      amountRaw,
      asset: selected!.asset,
      chain: selected!.chain,
      managed: managedAsset!,
      slippageBps
    })
  const amountDraft = maxSelected ? (selectedAmount ?? '') : manualAmount
  const amountDecimals = selected?.asset.metadata.decimals
  const currentAmount = isAmountDraft(
    amountDraft,
    amountDecimals,
    BALANCE_TRANSFER_AMOUNT_MAX_LENGTH
  )
    ? amountDraft
    : ''
  useEffect(() => {
    if (fixedDirection || !effective || draftScope !== scopeKey) return
    const previousState =
      location.state && typeof location.state === 'object' && !Array.isArray(location.state)
        ? location.state
        : {}
    routerNavigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: {
        ...previousState,
        moveDraft: {
          scope: scopeKey,
          assetId: selectedAssetId,
          destinationAssetId,
          from,
          to,
          amount: currentAmount,
          method,
          maxSelected
        }
      }
    })
  }, [
    effective?.walletId,
    effective?.accountId,
    draftScope,
    scopeKey,
    selectedAssetId,
    destinationAssetId,
    from,
    to,
    currentAmount,
    method,
    maxSelected,
    fixedDirection,
    location.pathname,
    location.search,
    routerNavigate
  ])

  const amountState =
    selected && available && source && supportedPair
      ? resolvePrivateBalanceTransferAmount({
          amount: currentAmount,
          decimals: selected.asset.metadata.decimals,
          availableRaw: available.amountRaw,
          symbol: selected.asset.metadata.symbol
        })
      : null
  const shieldAmountState =
    selected && shieldAvailable
      ? resolvePrivateBalanceTransferAmount({
          amount: currentAmount,
          decimals: selected.asset.metadata.decimals,
          availableRaw: shieldAvailable.amountRaw,
          symbol: selected.asset.metadata.symbol
        })
      : null
  const amountError = fundingRoute ? shieldAmountState?.error : amountState?.error
  const estimateAmountRaw = selected
    ? parsePositiveDisplayUnitAmount(currentAmount, selected.asset.metadata.decimals)
    : null
  const methodEstimateKey = `${routeKey}:${estimateAmountRaw ?? ''}:${source?.sender}:${directRecipient}:${source?.executionMode}:${slippageBps}`
  const canEstimateMethods = Boolean(
    draftScope === scopeKey &&
    (clusterPair || crossChainPrivateTransfer) &&
    eligible &&
    source &&
    estimateAmountRaw &&
    !preparedShield
  )
  // Quote only the selected method so the form does not prefetch the other route.
  const quoteDirectMethod = Boolean(
    canEstimateMethods && methodAvailable && (!clusterPair || method === 'directly')
  )
  const quoteClusterMethod = Boolean(canEstimateMethods && clusterAvailable && clusterSelected)
  const directEstimate = useBalanceTransferEstimate({
    enabled: quoteDirectMethod,
    requestKey: `${methodEstimateKey}:${quoteMode}:${evmMoveFee.kind === 'tier' ? 'tier' : JSON.stringify(evmMoveFee)}:${gasStationSupported}`,
    estimate: signal =>
      estimateDirectTransfer({
        asset: selected!.asset,
        chain: selected!.chain,
        ...(crossChainPrivateTransfer
          ? { destinationAsset: privateTransferDestination!.asset }
          : {}),
        nativeFeeAsset: nativeFeeAsset ?? null,
        amountRaw: estimateAmountRaw!,
        sender: source!.sender,
        recipient: directRecipient!,
        executionMode: source!.executionMode,
        slippageBps,
        quoteMode,
        feeSelection: evmMoveFee.kind === 'tier' ? { kind: 'tier', tier: 'standard' } : evmMoveFee,
        ...(gasStationSupported ? { stationPaysGas: true } : {}),
        signal
      })
  })
  const clusterEstimateKey = `${methodEstimateKey}:${managedAsset?.protocolAssetId ?? ''}`
  const clusterEstimate = useBalanceTransferEstimate({
    enabled: quoteClusterMethod,
    requestKey: clusterEstimateKey,
    estimate: async signal => {
      const preview = await confidentialFundingClient.preview(
        buildClusterPreviewRequest(estimateAmountRaw!)
      )
      signal.throwIfAborted()
      return clusterTransferEstimate(estimateAmountRaw!, preview)
    }
  })
  const clusterQuoted = clusterEstimate.value !== null
  const depositSelected = Boolean(shieldPair && from !== 'shield' && !clusterSelected)
  const depositEstimateKey = `${routeKey}:${estimateAmountRaw ?? ''}:${shieldAccountAddress}:${managedAsset?.protocolAssetId ?? ''}:deposit`
  const buildDepositPreviewRequest = (amountRaw: string) =>
    buildFixedShieldFundsRequest({
      network: currentNetwork,
      keyDomainId: effective!.walletId,
      accountId: effective!.accountId,
      amountRaw,
      asset: selected!.asset,
      chain: selected!.chain,
      managed: managedAsset!,
      slippageBps,
      direction: 'shield',
      accountDomain: from === 'private' ? 'private' : 'public'
    })
  const depositEstimate = useBalanceTransferEstimate({
    enabled: Boolean(
      depositSelected &&
      draftScope === scopeKey &&
      eligible &&
      shieldAccountAddress &&
      estimateAmountRaw &&
      managedAsset &&
      effective &&
      !preparedShield
    ),
    requestKey: depositEstimateKey,
    estimate: async signal => {
      const preview = await confidentialFundingClient.preview(
        buildDepositPreviewRequest(estimateAmountRaw!)
      )
      signal.throwIfAborted()
      return clusterTransferEstimate(estimateAmountRaw!, preview)
    }
  })
  const depositQuoted = depositEstimate.value !== null
  const shieldReviewKeyForFee = (feeSelection: EvmFeeSelection) =>
    JSON.stringify([
      routeKey,
      method,
      fixedProvider,
      managedAsset?.protocolAssetId,
      from === 'private' ? privateAddress : mainAddress,
      targetAddress,
      shieldAmountState?.amountRaw,
      maxSelected,
      slippageBps,
      feeSelection
    ])
  const submittedShieldReview =
    preparedShield && confirmAttemptedPlanId.current === preparedShield.review.planId
  const shieldReviewKey = submittedShieldReview
    ? preparedShield.key
    : shieldReviewKeyForFee(evmMoveFee)
  const latestShieldReviewKey = useRef(shieldReviewKey)
  latestShieldReviewKey.current = shieldReviewKey
  const activeShieldReview = preparedShield?.key === shieldReviewKey ? preparedShield.review : null
  const gas = useGasStationPayment({
    active: Boolean(activeShieldReview || stationShieldDraft),
    intentKey: shieldReviewKey,
    chainId: selected?.chain.chain.id ?? ''
  })
  const stationCoversGas = swapFormStationPaysGas({
    supported: gasStationSupported,
    payer: gas.payer
  })
  const stationCoversTokenFee = gasStationSupported && gas.payer === 'station'
  useEffect(() => {
    setStationPaysGas(stationCoversGas)
  }, [stationCoversGas])
  const clusterNetworkFee = useBalanceTransferEstimate({
    enabled:
      quoteClusterMethod &&
      Boolean(estimateAmountRaw) &&
      !preparingShield &&
      (selected?.chain.chain.family === 'evm' || selected?.chain.chain.family === 'near'),
    requestKey: `${clusterEstimateKey}:${evmMoveFee.kind === 'tier' ? 'tier' : JSON.stringify(evmMoveFee)}:${gasStationSupported}`,
    estimate: () =>
      confidentialFundingClient.previewClusterNetworkFee({
        ...buildClusterPreviewRequest(estimateAmountRaw!),
        ...(selected?.chain.chain.family === 'evm'
          ? {
              feeSelection:
                evmMoveFee.kind === 'tier' ? { kind: 'tier', tier: 'standard' } : evmMoveFee
            }
          : {}),
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      })
  }).value
  const depositNetworkFeeEstimate = useBalanceTransferEstimate({
    enabled: depositQuoted && Boolean(estimateAmountRaw),
    requestKey: `${depositEstimateKey}:${evmMoveFee.kind === 'tier' ? 'tier' : JSON.stringify(evmMoveFee)}:${gasStationSupported}`,
    estimate: () =>
      confidentialFundingClient.previewSourceNetworkFee({
        ...buildDepositPreviewRequest(estimateAmountRaw!),
        ...(selected?.chain.chain.family === 'evm'
          ? {
              feeSelection:
                evmMoveFee.kind === 'tier' ? { kind: 'tier', tier: 'standard' } : evmMoveFee
            }
          : {}),
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      })
  })
  const depositNetworkFee = depositNetworkFeeEstimate.value
  const heldDepositNetworkFee = useRef(depositNetworkFee)
  if (!estimateAmountRaw) heldDepositNetworkFee.current = null
  else if (depositNetworkFee) heldDepositNetworkFee.current = depositNetworkFee
  const displayedDepositNetworkFee = depositNetworkFee ?? heldDepositNetworkFee.current
  const tierSnapshot = clusterSelected
    ? clusterNetworkFee
    : depositSelected
      ? displayedDepositNetworkFee
      : directEstimate.value?.sourceEvmFee
  const tierCacheKey = `${clusterSelected ? clusterEstimateKey : depositSelected ? depositEstimateKey : methodEstimateKey}:${gasStationSupported}:${evmMoveFee.kind === 'tier' ? 'tier' : JSON.stringify(evmMoveFee)}`
  const tierAmounts = tierSnapshot?.tierMaximumFeeWei
  const tierSymbol = nativeFeeAsset?.metadata.symbol
  const tierDecimals = nativeFeeAsset?.metadata.decimals
  const loadMoveTierPreviews = useCallback(async (): Promise<NetworkFeePreviews> => {
    if (!tierAmounts || tierSymbol === undefined || tierDecimals === undefined) return {}
    const fees: NetworkFeePreviews = {}
    for (const tier of ['low', 'standard', 'fast'] as const) {
      const raw = tierAmounts[tier]
      if (raw)
        fees[tier] = {
          amount: formatBaseUnitAmount(raw, tierDecimals),
          symbol: formatSymbol(tierSymbol),
          approximate: true
        }
    }
    return fees
  }, [tierAmounts, tierSymbol, tierDecimals])
  const clusterFormFee = previewClusterFeeTier(clusterNetworkFee, evmMoveFee)
  const depositFormFee = previewClusterFeeTier(displayedDepositNetworkFee, evmMoveFee)
  const directTierRaw = evmMoveFee.kind === 'tier' ? tierAmounts?.[evmMoveFee.tier] : undefined
  const directFormFee = directEstimate.value?.sourceNetworkFee
    ? evmMoveFee.kind === 'tier' && evmMoveFee.tier !== 'standard'
      ? directTierRaw
        ? { ...directEstimate.value.sourceNetworkFee, raw: directTierRaw }
        : null
      : directEstimate.value.sourceNetworkFee
    : null
  const formNetworkFee = clusterSelected
    ? clusterFormFee
    : depositSelected
      ? depositFormFee
      : directFormFee
  const formNetworkFeeDetails = clusterSelected
    ? clusterNetworkFeeDetails(clusterNetworkFee)
    : depositSelected
      ? clusterNetworkFeeDetails(displayedDepositNetworkFee)
      : (directEstimate.value?.sourceEvmFee ?? null)
  const formNetworkFeePending = clusterSelected
    ? !clusterNetworkFee
    : depositSelected
      ? !formNetworkFee && (depositEstimate.loading || depositNetworkFeeEstimate.loading)
      : directEstimate.loading
  const depositStationFee = useGasStationFormFeeBalance({
    enabled: gasStationSupported && from !== 'shield' && Boolean(formNetworkFee),
    walletId: effective?.walletId ?? null,
    networkMode: currentNetwork,
    chainId: selected?.chain.chain.id ?? '',
    feeAmountRaw:
      selected?.chain.chain.family === 'near' && formNetworkFee && nativeFeeRaw !== null
        ? nearGasStationPreviewFundingAmount({
            nativeBalance: nativeFeeRaw,
            nativePrincipal:
              selected.asset.asset.kind === 'native' ? (estimateAmountRaw ?? '0') : '0',
            maximumNetworkFee: formNetworkFee.raw,
            storageReserve:
              'storageReserveRaw' in formNetworkFee ? formNetworkFee.storageReserveRaw : undefined,
            attachedDeposits:
              'attachedDepositsRaw' in formNetworkFee
                ? formNetworkFee.attachedDepositsRaw
                : undefined
          })
        : (formNetworkFee?.raw ?? null),
    standardFeeAmountRaw:
      selected?.chain.chain.family === 'near'
        ? selected.chain.chain.family === 'near' && formNetworkFee && nativeFeeRaw !== null
          ? nearGasStationPreviewFundingAmount({
              nativeBalance: nativeFeeRaw,
              nativePrincipal:
                selected.asset.asset.kind === 'native' ? (estimateAmountRaw ?? '0') : '0',
              maximumNetworkFee: formNetworkFee.raw,
              storageReserve:
                'storageReserveRaw' in formNetworkFee
                  ? formNetworkFee.storageReserveRaw
                  : undefined,
              attachedDeposits:
                'attachedDepositsRaw' in formNetworkFee
                  ? formNetworkFee.attachedDepositsRaw
                  : undefined
            })
          : null
        : (formNetworkFeeDetails?.tierMaximumFeeWei?.standard ?? null),
    nativeDecimals: nativeFeeAsset?.metadata.decimals,
    feeLoading: clusterSelected
      ? clusterEstimate.loading
      : depositSelected
        ? !displayedDepositNetworkFee &&
          (depositEstimate.loading || depositNetworkFeeEstimate.loading)
        : directEstimate.loading,
    l1FeeWei: formNetworkFeeDetails?.l1FeeWei,
    payer: gas.payer
  })
  const depositGasBalanceNotice =
    from !== 'shield' &&
    selected?.asset.asset.kind === 'token' &&
    nativeFeeRaw !== null &&
    !(clusterSelected
      ? clusterEstimate.loading
      : depositSelected
        ? depositEstimate.loading
        : directEstimate.loading)
      ? resolveGasPayerBalanceNotice(
          {
            payer: gasStationSupported ? gas.payer : 'token',
            nativeSymbol: formatSymbol(nativeFeeAsset?.metadata.symbol ?? ''),
            nativeAvailableRaw: nativeFeeRaw,
            feeRaw:
              selected?.chain.chain.family === 'near' && formNetworkFee && nativeFeeRaw !== null
                ? (nearGasStationPreviewFundingAmount({
                    nativeBalance: nativeFeeRaw,
                    nativePrincipal: '0',
                    maximumNetworkFee: formNetworkFee.raw,
                    storageReserve:
                      'storageReserveRaw' in formNetworkFee
                        ? formNetworkFee.storageReserveRaw
                        : undefined,
                    attachedDeposits:
                      'attachedDepositsRaw' in formNetworkFee
                        ? formNetworkFee.attachedDepositsRaw
                        : undefined
                  }) ?? formNetworkFee.raw)
                : (formNetworkFee?.raw ?? null),
            l1FeeWei: formNetworkFeeDetails?.l1FeeWei,
            stationAvailable: depositStationFee.available,
            stationFreezeUsd: depositStationFee.freezeUsd
          },
          t
        )
      : null
  const clusterEstimateWithFee =
    clusterEstimate.value && clusterFormFee
      ? { ...clusterEstimate.value, sourceNetworkFee: clusterFormFee }
      : clusterEstimate.value
  const directQuoted = Boolean(canEstimateMethods && methodAvailable && directEstimate.value)
  useEffect(() => {
    const raw = directEstimate.value?.nativeHoldRaw
    if (!nearDirectNative || !raw || !/^(?:0|[1-9][0-9]*)$/.test(raw)) return
    setNearDirectHold(current =>
      current?.key === nearDirectHoldKey && current.raw === raw
        ? current
        : { key: nearDirectHoldKey, raw }
    )
  }, [directEstimate.value, nearDirectHoldKey, nearDirectNative])
  const selectedEstimate = clusterSelected ? clusterEstimate : directEstimate
  const maxLoading = maxSelected && (maximumPending || selectedEstimate.loading)
  const clusterUnavailable =
    !clusterAvailable || Boolean(clusterEstimate.error) || blockIntentWithdraw
  const directUnavailable = isSwapRouteUnavailable(directEstimate.errorMessage)
  const quoteMinimumError = useMemo(() => {
    if (!selected) return null
    const message = selectedEstimate.errorMessage
    return message
      ? formatTransferQuoteMinimumError(
          message,
          selected.asset.metadata.decimals,
          formatSymbol(selected.asset.metadata.symbol)
        )
      : null
  }, [selected, selectedEstimate.errorMessage])
  const clusterMinimumError =
    selected && clusterEstimate.errorMessage
      ? formatTransferQuoteMinimumError(
          clusterEstimate.errorMessage,
          selected.asset.metadata.decimals,
          formatSymbol(selected.asset.metadata.symbol)
        )
      : null
  const viewerQuoteError =
    selectedEstimate.errorMessage === INCOGNITO_VIEWER_UNAUTHORIZED ||
    selectedEstimate.errorMessage === NEAR_ML_DSA_VIEWER_UNAVAILABLE
      ? selectedEstimate.errorMessage
      : null
  const transferUnavailable =
    supportedPair &&
    estimateAmountRaw !== null &&
    ((!methodAvailable && !clusterAvailable) ||
      (selectedEstimate.error && !clusterEstimate.loading && !directEstimate.loading))
  const transferError =
    (nearMove && !nearMove.ok && !source ? nearMove.error : null) ??
    amountError ??
    quoteMinimumError ??
    viewerQuoteError ??
    depositGasBalanceNotice ??
    ((fundingRoute ? shieldAmountState?.amountRaw : amountState?.amountRaw)
      ? stationCoversTokenFee
        ? null
        : tokenFeeBalanceError
      : null) ??
    (depositSelected && depositEstimate.error
      ? getSwapQuoteFailureMessage(depositEstimate.errorMessage)
      : null) ??
    (transferUnavailable ? getSwapQuoteFailureMessage(selectedEstimate.errorMessage) : null)
  const shieldDepositQuoteLoading =
    depositSelected && !transferError && (maximumPending || depositEstimate.loading)
  useEffect(() => {
    if (clusterUnavailable || userPickedMethod.current || method === 'cluster') return
    setMethod('cluster')
  }, [clusterUnavailable, method])
  useEffect(() => {
    if (blockIntentWithdraw && method === 'cluster') setMethod('directly')
  }, [blockIntentWithdraw, method])
  useEffect(() => {
    if (selected?.chain.chain.family === 'near') return
    if (method === 'cluster' && clusterUnavailable && methodAvailable) {
      userPickedMethod.current = clusterEstimate.error
      setMethod('directly')
    } else if (method === 'directly' && directUnavailable && clusterAvailable) {
      userPickedMethod.current = false
      setMethod('cluster')
    }
  }, [
    selected?.chain.chain.family,
    method,
    clusterUnavailable,
    directUnavailable,
    clusterAvailable,
    methodAvailable,
    clusterEstimate.error
  ])
  const activeStationShieldDraft =
    stationShieldDraft && (gas.frozen || stationShieldDraft.key === shieldReviewKey)
      ? stationShieldDraft
      : null
  const discardPreparedOnExit = useRef<string | null>(null)
  discardPreparedOnExit.current = preparedShield?.review.planId ?? null
  useEffect(() => {
    if (!fixedDirection) return
    return () => {
      const id = discardPreparedOnExit.current
      if (id && id !== confirmAttemptedPlanId.current)
        void confidentialFundingClient.cancel(id).catch(() => {})
    }
  }, [fixedDirection, scopeKey])
  const stateChange = useRef(fixedShield?.onStateChange)
  stateChange.current = fixedShield?.onStateChange
  const reviewing = Boolean(
    activeShieldReview || activeStationShieldDraft || shieldActivity || nativeReceiveState.reviewing
  )
  const busy = preparingShield || confirmingShield || cancellingShield || nativeReceiveState.busy
  const submittingShield =
    confirmingShield && confirmAttemptedPlanId.current === activeShieldReview?.planId
  const fullHeight = Boolean(shieldActivity || submittingShield)
  useLayoutEffect(() => {
    stateChange.current?.({ reviewing, busy, fullHeight })
  }, [reviewing, busy, fullHeight])
  useLayoutEffect(
    () => () => stateChange.current?.({ reviewing: false, busy: false, fullHeight: false }),
    []
  )
  useEffect(() => {
    if (!preparedShield || preparedShield.key === shieldReviewKey) return
    if (confirmAttemptedPlanId.current !== preparedShield.review.planId)
      void confidentialFundingClient.cancel(preparedShield.review.planId).catch(() => {})
    setPreparedShield(null)
    reviewAttempt.current = null
  }, [shieldReviewKey, preparedShield])
  const canReview = Boolean(
    draftScope === scopeKey &&
    methodAvailable &&
    (!clusterPair || method === 'directly') &&
    (!(clusterPair || crossChainPrivateTransfer) || directQuoted) &&
    (!tokenFeeBalanceError || stationCoversTokenFee) &&
    !depositGasBalanceNotice &&
    (direction === 'main-to-private' ? publicRaw !== null : privateRaw !== null) &&
    !(nearDirectNative && maxSelected && nearDirectHoldRaw === null) &&
    amountState?.amountRaw
  )
  const canReviewShield = Boolean(
    draftScope === scopeKey &&
    fundingRoute &&
    (!clusterSelected || clusterQuoted) &&
    (!depositSelected || depositQuoted) &&
    selected &&
    eligible &&
    managedAsset &&
    (from !== 'shield' || (destination && targetAddress)) &&
    effective &&
    fundingReady &&
    shieldSourceRaw !== null &&
    (!tokenFeeBalanceError || stationCoversTokenFee) &&
    !depositGasBalanceNotice &&
    shieldAmountState?.amountRaw
  )
  const canPickAccountSide = (side: 'from' | 'to') =>
    side !== fixedSide &&
    (!fixedDirection ||
      (side === (fixedDirection === 'shield' ? 'from' : 'to') && Boolean(privateAddress)))
  const selectDomain = (domain: TransferDomain, side: 'from' | 'to') => {
    if (!canPickAccountSide(side) || pickerAccountId !== effective?.accountId) return
    if (fixedDirection && (domain === 'shield' || (domain === 'private' && !privateAddress))) return
    if (domain === (side === 'from' ? to : from)) return
    userEditedMove.current = true
    if (receiveEntry) {
      if (receiveAssetId) setSelectedAssetId(receiveAssetId)
      setReceiveExternal(false)
      setReceiveFundingSource('transparent')
    } else if (selected) setSelectedAssetId(selected.asset.asset.id)
    if (side === 'from') {
      setFrom(domain)
    } else {
      setTo(domain)
    }
    setAmount('')
    setShieldError(null)
    setDestinationAssetId(null)
    if (domain === 'shield' || from === 'shield' || to === 'shield') setMethod('directly')
    clearMaximum()
    setDomainPicker(null)
  }
  const openDomainPicker = (side: 'from' | 'to') => {
    if (!canPickAccountSide(side)) return
    setPickerAccountId(effective?.accountId ?? null)
    setDomainPicker(side)
  }
  const nearDepositDestination =
    nearPublicPrivate &&
    direction === 'main-to-private' &&
    privateTransferDestination?.chain.chain.family === 'near'
      ? privateTransferDestination
      : null
  const review = () => {
    if (!canReview || !selected || !effective || !scopeStillCurrent()) return
    const activityDomain = fixedSide === 'to' ? to : fixedSide === 'from' ? from : walletMode
    if (nearPublicPrivate && !crossChainPrivateTransfer && !nearDepositDestination) {
      if (direction === 'private-to-main' && method === 'directly' && nearMove?.ok) {
        navigate(
          buildNearPrivateWithdrawReviewPath({
            sourceAssetId: selected.asset.asset.id,
            destinationAssetId: selected.asset.asset.id,
            recipient: nearMove.recipient,
            peaAccountId: nearMove.peaAccountId,
            amount: currentAmount,
            maximum: maxSelected,
            catalogProtocolAssetId: managedAsset?.protocolAssetId
          }),
          { state: { activityDomain } }
        )
      }
      return
    }
    if (!mainAddress) return
    navigate(
      direction === 'main-to-private'
        ? nearDepositDestination
          ? buildNearPrivateDepositReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: nearDepositDestination.asset.asset.id,
              amount: currentAmount,
              maximum: maxSelected,
              catalogProtocolAssetId: managedAsset?.protocolAssetId
            })
          : buildPrivateDepositReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: privateTransferDestination!.asset.asset.id,
              amount: currentAmount,
              maximum: maxSelected,
              catalogProtocolAssetId: managedAsset?.protocolAssetId
            })
        : crossChainPrivateTransfer
          ? buildCrossChainPrivateWithdrawReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: privateTransferDestination!.asset.asset.id,
              walletId: effective.walletId,
              accountId: effective.accountId,
              amount: currentAmount,
              maximum: maxSelected
            })
          : buildMoveToMainEvmPath({
              assetId: selected.asset.asset.id,
              mainAddress,
              amount: currentAmount,
              maximum: maxSelected
            }),
      {
        state:
          direction === 'private-to-main' || direction === 'main-to-private'
            ? {
                activityDomain,
                feeSelection: evmMoveFee,
                gasPayer: gas.payer
              }
            : { activityDomain }
      }
    )
  }
  const symbol = formatSymbol(selected?.asset.metadata.symbol)
  const sourceBalance =
    selected && (shieldPair ? shieldSourceRaw : sourceRaw) !== null
      ? formatBaseUnitAmount(
          (shieldPair ? shieldSourceRaw : sourceRaw)!,
          selected.asset.metadata.decimals
        )
      : '—'
  const accountName = activeAccount
    ? getAccountDisplayName(
        activeAccount.walletId,
        activeAccount.accountId,
        activeAccount.accountDisplayName,
        accountDisplayNames
      )
    : t('portfolio.account')
  const networkIcon = selected
    ? resolveChainIconAlias(
        selected.chain.chain.family,
        selected.chain.chain.displayName,
        selected.chain.chain.id
      )
    : 'evm'
  const pickerAccount = activeAccount
  const walletIndexInStore = wallets.findIndex(wallet => wallet.id === effective?.walletId)
  const walletIndex =
    walletIndexInStore >= 0
      ? walletIndexInStore
      : Math.max(
          0,
          [...new Set(catalog?.accounts.map(account => String(account.walletId)) ?? [])].indexOf(
            effective?.walletId ?? ''
          )
        )
  const walletDisplayName = formatWalletNameAtIndex(
    pickerAccount?.walletDisplayName ?? activeAccount?.walletDisplayName ?? t('onboarding.wallet'),
    walletIndex
  )
  const pickerAccountName = pickerAccount
    ? getAccountDisplayName(
        pickerAccount.walletId,
        pickerAccount.accountId,
        pickerAccount.accountDisplayName,
        accountDisplayNames
      )
    : t('portfolio.account')
  const pickerIsActive = Boolean(
    pickerAccount &&
    effective &&
    pickerAccount.walletId === effective.walletId &&
    pickerAccount.accountId === effective.accountId &&
    pickerAccountId === effective.accountId
  )
  const pickerAsset = domainPicker === 'to' ? (targetAsset ?? selected) : selected
  const pickerNetwork = pickerAccount?.networks.find(
    item =>
      item.chain.id === (receiveZec ? getZcashChainId(currentNetwork) : pickerAsset?.chain.chain.id)
  )
  const pickerValue = receiveEntry ? receiveSource : domainPicker === 'from' ? from : to
  const fromAddressFamily =
    domainPicker === 'from'
      ? receiveZec || pickerNetwork?.chain.family === 'zcash'
        ? 'zcash'
        : incognitoAddressFamilyLabel(pickerNetwork?.chain.family)
      : undefined
  const oppositeDomain = domainPicker === 'from' ? to : from
  const pickerPrivateNetwork = privateNetworks.find(
    item =>
      item.chain.id === pickerNetwork?.chain.id &&
      (domainPicker !== 'from' || incognito.transactionNetworks.includes(item)) &&
      (oppositeDomain !== 'shield' ||
        (canLoadShield &&
          (shieldChainIds.includes(item.chain.id) || nearMoveChainIds.includes(item.chain.id))))
  )
  const pickerBalance = (raw: string | null) =>
    pickerAsset && pickerIsActive && raw !== null
      ? balancesHidden
        ? '••••'
        : `${formatTokenQuantity(formatBaseUnitAmount(raw, pickerAsset.asset.metadata.decimals))} ${formatSymbol(pickerAsset.asset.metadata.symbol)}`
      : null
  const pickerManagedAsset =
    pickerAsset === selected
      ? managedAsset
      : pickerAsset &&
        resolveShieldManagedAsset(pickerAsset.asset, managedAssets, catalogTokens, currentNetwork)
  const nearPickerAvailable =
    pickerIsActive && canLoadShield && Boolean(pickerManagedAsset) && oppositeDomain !== 'shield'
  const pickerHolding = portfolio?.confidential?.assets.find(
    holding =>
      holding.assetId === pickerAsset?.asset.asset.id &&
      holding.chainId === pickerAsset?.chain.chain.id &&
      holding.decimals === pickerAsset?.asset.metadata.decimals
  )
  const shieldPickerRaw =
    currentShieldBalances && pickerManagedAsset
      ? (getConfidentialAvailableForAsset(
          currentShieldBalances,
          pickerManagedAsset.protocolAssetId
        ) ?? '0')
      : (pickerHolding?.availableRaw ?? null)
  const addressFor = (domain: TransferDomain) => {
    if (domain === 'shield') return ''
    return domain === 'private' ? privateAddress : mainAddress
  }
  const maxDisabled = fundingRoute
    ? !eligible ||
      !managedAsset ||
      !fundingReady ||
      !shieldAvailable ||
      BigInt(shieldAvailable.amountRaw) === 0n
    : !methodAvailable ||
      (direction === 'main-to-private' ? publicRaw === null : privateRaw === null) ||
      !available ||
      BigInt(available.amountRaw) === 0n
  const handleMax = () => {
    if (!selected || maxDisabled || maxLoading || (!nativeFeeFromAsset && !selectableAmount)) return
    selectMaximum()
    setSelectedAssetId(selected.asset.asset.id)
    setAmount('')
    setShieldError(null)
  }

  const scopeStillCurrent = () => {
    const wallet = useWalletStore.getState()
    return Boolean(
      mounted.current &&
      latestScopeKey.current === scopeKey &&
      effective &&
      wallet.currentWalletId === currentWalletId &&
      wallet.currentAccountId === currentAccountId &&
      wallet.currentNetwork === currentNetwork
    )
  }
  const connectShieldRequired = from === 'shield' && shieldNeedsAuthorization
  useEffect(() => {
    if (!maximumShield || !activeShieldReview || confirmingShield || confirmUncertain) return
    const timer = window.setTimeout(
      () => {
        if (
          confirmingShieldRef.current ||
          confirmAttemptedPlanId.current === activeShieldReview.planId
        )
          return
        void confidentialFundingClient.cancel(activeShieldReview.planId).catch(() => {})
        setPreparedShield(null)
        setShieldError(t('swap.shieldReviewExpired'))
      },
      Math.max(0, activeShieldReview.expiresAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [maximumShield, activeShieldReview, confirmingShield, confirmUncertain])
  useEffect(() => {
    if (maximumShield || !activeShieldReview || confirmingShield || confirmUncertain) return
    const showExpired = () => {
      if (confirmingShieldRef.current) return
      setShieldError(current => current ?? t('swap.shieldReviewExpired'))
    }
    const remaining = activeShieldReview.expiresAt - Date.now()
    if (remaining <= 0) {
      showExpired()
      return
    }
    const timer = window.setTimeout(showExpired, remaining)
    return () => window.clearTimeout(timer)
  }, [maximumShield, activeShieldReview, confirmingShield, confirmUncertain, t])
  const connectShield = async () => {
    if (!scopeStillCurrent()) return
    setHardwareReviewNeedsAuthorization(true)
    if ((await loadShieldBalances(true)) && scopeStillCurrent()) {
      setHardwareReviewNeedsAuthorization(false)
    }
  }
  const prepareShield = async (
    feeSelection: EvmFeeSelection = evmMoveFee,
    replacingReview = false
  ): Promise<ConfidentialFundingReview | false> => {
    if (
      preparingShieldRef.current ||
      (!replacingReview && !canReviewShield) ||
      !selected ||
      !managedAsset ||
      !effective ||
      !shieldAmountState?.amountRaw ||
      !scopeStillCurrent()
    )
      return false
    const key = shieldReviewKeyForFee(feeSelection)
    const expectedKey = shieldReviewKey
    if (reviewAttempt.current?.key !== key)
      reviewAttempt.current = { key, dedupKey: `move:${crypto.randomUUID()}` }
    const dedupKey = reviewAttempt.current.dedupKey
    preparingShieldRef.current = true
    setPreparingShield(true)
    setShieldError(null)
    try {
      const commonRequest = {
        network: currentNetwork,
        keyDomainId: effective.walletId,
        accountId: effective.accountId,
        amountRaw: shieldAmountState.amountRaw,
        asset: selected.asset,
        chain: selected.chain,
        managed: managedAsset,
        slippageBps,
        ...(from === 'shield' ? {} : { feeSelection }),
        dedupKey
      }
      const request = fixedDirection
        ? buildFixedShieldFundsRequest({
            ...commonRequest,
            direction: fixedDirection,
            accountDomain:
              (fixedDirection === 'shield' ? from : to) === 'private' ? 'private' : 'public',
            ownTransparentAddress: fixedNearZecWithdraw ? zcashPublicAddress : undefined,
            ownSolanaAddress: fixedSolanaWithdraw ? targetAddress : undefined
          })
        : buildShieldTransferRequest({
            ...commonRequest,
            from,
            to,
            method: clusterSelected ? 'cluster' : 'directly',
            ...(from === 'shield' && destination ? { destination } : {})
          })
      const result = await confidentialFundingClient.prepare(request)
      if (!scopeStillCurrent() || latestShieldReviewKey.current !== expectedKey) {
        if (result.phase === 'prepared')
          void confidentialFundingClient.cancel(result.planId).catch(() => {})
        return false
      }
      if (result.phase !== 'prepared') {
        const status = await checkShieldPlan(result.planId, expectedKey)
        if (
          replacingReview &&
          scopeStillCurrent() &&
          latestShieldReviewKey.current === expectedKey
        ) {
          if (status !== 'started')
            throw new Error('Transfer review could not be prepared. Try again.')
        }
        if (status === 'started') reviewAttempt.current = null
        return false
      }
      if (result.expiresAt <= Date.now()) {
        void confidentialFundingClient.cancel(result.planId).catch(() => {})
        reviewAttempt.current = null
        throw new Error('Shield review expired. Try again.')
      }
      if (
        !matchesShieldReview(result, request) ||
        (fixedDirection &&
          !matchesFixedShieldFundsRecipient(
            result,
            request,
            fixedDirection === 'unshield' ? targetAddress : addressFor(from)
          ))
      ) {
        void confidentialFundingClient.cancel(result.planId).catch(() => {})
        throw new Error('Shield review changed. Try again.')
      }
      confirmAttemptedPlanId.current = null
      setConfirmUncertain(false)
      reviewAttempt.current = null
      if (replacingReview) setEvmMoveFee(feeSelection)
      setPreparedShield({
        key,
        review: result,
        sourcePriceUsd: findAssetPrice(assetPrices, selected.asset.asset.id)?.priceUsd ?? null
      })
      setStationShieldDraft(null)
      return result
    } catch (error) {
      if (scopeStillCurrent() && latestShieldReviewKey.current === expectedKey) {
        const message = error instanceof Error ? error.message : ''
        if (hardwareShield && message === CONFIDENTIAL_SESSION_REQUIRED_ERROR) {
          setHardwareReviewNeedsAuthorization(true)
          return false
        }
        const userMessage = getSwapQuoteFailureMessage(error, {
          source: selected.asset.metadata.symbol,
          fee: nativeFeeAsset?.metadata.symbol
        })
        setShieldError(userMessage)
        if (replacingReview) throw new Error(userMessage)
      }
      return false
    } finally {
      preparingShieldRef.current = false
      if (scopeStillCurrent()) setPreparingShield(false)
    }
  }
  const openShieldActivity = (plan: ConfidentialFundingPlan) => {
    if (
      scopeStillCurrent() &&
      plan.network === currentNetwork &&
      plan.keyDomainId === effective?.walletId &&
      plan.accountId === effective.accountId
    ) {
      setPreparedShield(null)
      setAmount('')
      clearMaximum()
      setShieldError(null)
      setConfirmUncertain(false)
      reviewAttempt.current = null
      const domain = fixedDirection ? 'shield' : (plan.sourceDomain ?? from)
      const display: ConfidentialActivityDisplay | undefined = selected
        ? {
            operation: 'move',
            perspective: { viewedDomain: domain },
            amount: formatBaseUnitDecimalAmount(
              plan.source.amountRaw,
              selected.asset.metadata.decimals
            ),
            symbol: formatSymbol(selected.asset.metadata.symbol),
            from: `${accountName} · ${domainLabel(from)}`,
            recipient: `${accountName} · ${domainLabel(to)}`,
            network: selected.chain.chain.displayName
          }
        : undefined
      setShieldActivity({ plan, display })
    }
  }
  const checkShieldPlan = async (
    planId: string,
    expectedReviewKey?: string
  ): Promise<'prepared' | 'started' | 'pending' | 'failed' | null> => {
    const stillCurrent = () =>
      scopeStillCurrent() &&
      (expectedReviewKey === undefined || latestShieldReviewKey.current === expectedReviewKey)
    try {
      const plan = await confidentialFundingClient.get(planId)
      if (!stillCurrent()) return null
      if (canOpenShieldActivity(plan)) {
        openShieldActivity(plan)
        return 'started'
      }
      if (isUnsignedShieldTerminal(plan)) {
        if (maximumShield) confirmAttemptedPlanId.current = null
        setPreparedShield(null)
        setConfirmUncertain(false)
        setShieldError(t('swap.transferNotStarted'))
        return 'failed'
      }
      if (plan.phase !== 'prepared') {
        setConfirmUncertain(true)
        setShieldError(t('swap.approvalIncomplete'))
        return 'pending'
      }
      if (maximumShield && plan.phase === 'prepared') confirmAttemptedPlanId.current = null
      setConfirmUncertain(false)
      return 'prepared'
    } catch {
      if (!scopeStillCurrent()) return null
      setConfirmUncertain(true)
      setShieldError(t('swap.unknownTransfer'))
      return null
    }
  }
  const openStationShieldReview = async (feeSelection: EvmFeeSelection = evmMoveFee) => {
    if (
      !gasStationSupported ||
      !canReviewShield ||
      !selected ||
      !managedAsset ||
      !effective ||
      !shieldAmountState?.amountRaw ||
      !shieldAccountAddress ||
      !nativeFeeAsset ||
      nativeFeeRaw === null
    )
      return
    const key = shieldReviewKeyForFee(feeSelection)
    setPreparingShield(true)
    setShieldError(null)
    try {
      const commonRequest = {
        network: currentNetwork,
        keyDomainId: effective.walletId,
        accountId: effective.accountId,
        amountRaw: shieldAmountState.amountRaw,
        asset: selected.asset,
        chain: selected.chain,
        managed: managedAsset,
        slippageBps,
        feeSelection
      }
      const request = fixedDirection
        ? buildFixedShieldFundsRequest({
            ...commonRequest,
            direction: fixedDirection,
            accountDomain:
              (fixedDirection === 'shield' ? from : to) === 'private' ? 'private' : 'public',
            ownTransparentAddress: fixedNearZecWithdraw ? zcashPublicAddress : undefined,
            ownSolanaAddress: fixedSolanaWithdraw ? targetAddress : undefined
          })
        : buildShieldTransferRequest({
            ...commonRequest,
            from,
            to,
            method: clusterSelected ? 'cluster' : 'directly'
          })
      const fee = await confidentialFundingClient.previewSourceNetworkFee({
        ...request,
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      })
      if (!scopeStillCurrent() || latestShieldReviewKey.current !== key) return
      const estimate = clusterSelected
        ? clusterEstimate.value
        : depositSelected
          ? depositEstimate.value
          : directEstimate.value
      if (!fee || !estimate) {
        setShieldError('Network fee unavailable.')
        return
      }
      let expectedOutputRaw = shieldAmountState.amountRaw
      let minimumOutputRaw = shieldAmountState.amountRaw
      let expiresAt = estimate.expiresAt
      let quoteTimeEstimateSeconds: number | undefined
      let quoteAppFeeBps: number | undefined
      if (request.operation !== 'deposit') {
        const preview = await confidentialFundingClient.preview(request)
        if (!scopeStillCurrent() || latestShieldReviewKey.current !== key) return
        expectedOutputRaw = preview.amountOutRaw
        minimumOutputRaw = preview.minimumOutputRaw
        expiresAt = preview.expiresAt
        quoteTimeEstimateSeconds = preview.timeEstimateSeconds
        quoteAppFeeBps = preview.appFeeBps
      } else if (depositEstimate.value) {
        expectedOutputRaw = shieldAmountState.amountRaw
        minimumOutputRaw = shieldAmountState.amountRaw
        expiresAt = depositEstimate.value.expiresAt
      }
      if (!scopeStillCurrent() || latestShieldReviewKey.current !== key) return
      const opened = gas.openReview(
        selected.chain.chain.id.startsWith('near:')
          ? nearGasStationReviewDraft({
              intentKey: key,
              sourceAddress: gasStationFundingAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal:
                selected.asset.asset.kind === 'native' ? shieldAmountState.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              storageReserve: fee.storageReserveRaw,
              attachedDeposits: fee.attachedDepositsRaw,
              scope: JSON.stringify([
                currentNetwork,
                effective.walletId,
                effective.accountId,
                selected.chain.chain.id,
                gasStationFundingAddress
              ]),
              chainId: selected.chain.chain.id,
              feeKey: `${key}:${fee.raw}`
            })
          : {
              intentKey: key,
              sourceAddress: gasStationFundingAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal:
                selected.asset.asset.kind === 'native' ? shieldAmountState.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              l1FeeWei: fee.l1FeeWei,
              scope: JSON.stringify([
                currentNetwork,
                effective.walletId,
                effective.accountId,
                selected.chain.chain.id,
                gasStationFundingAddress
              ]),
              chainId: selected.chain.chain.id,
              feeKey: `${key}:${fee.raw}`
            }
      )
      if (!opened.ok) {
        setShieldError(opened.error)
        return
      }
      if (!areEvmFeeSelectionsEqual(feeSelection, evmMoveFee)) setEvmMoveFee(feeSelection)
      setStationShieldDraft({
        key,
        sourceAmountRaw: shieldAmountState.amountRaw,
        expectedOutputRaw,
        minimumOutputRaw,
        sourceNetworkFee: fee,
        expiresAt,
        request,
        ...(quoteTimeEstimateSeconds === undefined ? {} : { quoteTimeEstimateSeconds }),
        ...(quoteAppFeeBps === undefined ? {} : { quoteAppFeeBps })
      })
    } catch (error) {
      if (scopeStillCurrent() && latestShieldReviewKey.current === key)
        setShieldError(getSwapQuoteFailureMessage(error))
    } finally {
      if (scopeStillCurrent()) setPreparingShield(false)
    }
  }
  const cancelShieldReview = async () => {
    if (activeStationShieldDraft && !activeShieldReview) {
      gas.dismiss()
      setStationShieldDraft(null)
      return
    }
    const pending = activeShieldReview
    if (!pending || cancellingShield) return
    setCancellingShield(true)
    try {
      if (confirmAttemptedPlanId.current === pending.planId) {
        const status = await checkShieldPlan(pending.planId)
        if (status !== 'prepared') return
      }
      if (feeRefreshRef.current?.planId !== pending.planId || !feeRefreshRef.current.cancelled)
        await confidentialFundingClient.cancel(pending.planId)
      if (!scopeStillCurrent()) return
      setPreparedShield(null)
    } catch {
      if (scopeStillCurrent()) setPreparedShield(null)
    } finally {
      reviewAttempt.current = null
      updateFeeRefresh(null)
      if (scopeStillCurrent()) setCancellingShield(false)
    }
  }
  const retryExpiredShieldReview = async () => {
    const pending = activeShieldReview
    if (
      !pending ||
      preparingShieldRef.current ||
      cancellingShield ||
      confirmingShieldRef.current ||
      !scopeStillCurrent()
    )
      return
    setCancellingShield(true)
    try {
      await confidentialFundingClient.cancel(pending.planId)
      if (!scopeStillCurrent()) return
      confirmAttemptedPlanId.current = null
      setPreparedShield(null)
      setShieldError(null)
    } catch (error) {
      if (scopeStillCurrent())
        setShieldError(
          getSwapQuoteFailureMessage(error, {
            source: selected?.asset.metadata.symbol,
            fee: nativeFeeAsset?.metadata.symbol
          })
        )
      return
    } finally {
      reviewAttempt.current = null
      updateFeeRefresh(null)
      if (scopeStillCurrent()) setCancellingShield(false)
    }
    if (scopeStillCurrent()) await prepareShield()
  }
  const confirmShield = async () => {
    if (activeStationShieldDraft && !activeShieldReview) {
      if (
        confirmingShieldRef.current ||
        !nativeFeeAsset ||
        nativeFeeRaw === null ||
        !gasStationFundingAddress
      )
        return
      confirmingShieldRef.current = true
      setConfirmingShield(true)
      setShieldError(null)
      const feeKey = `${activeStationShieldDraft.key}:${activeStationShieldDraft.sourceNetworkFee.raw}`
      try {
        const funded = await gas.confirm({
          feeKey,
          draft: (selected?.chain.chain.id ?? '').startsWith('near:')
            ? nearGasStationReviewDraft({
                intentKey: activeStationShieldDraft.key,
                sourceAddress: gasStationFundingAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  selected?.asset.asset.kind === 'native'
                    ? activeStationShieldDraft.sourceAmountRaw
                    : '0',
                maximumNetworkFee: activeStationShieldDraft.sourceNetworkFee.raw,
                storageReserve: activeStationShieldDraft.sourceNetworkFee.storageReserveRaw ?? '0',
                attachedDeposits:
                  activeStationShieldDraft.sourceNetworkFee.attachedDepositsRaw ?? '0',
                scope: JSON.stringify([
                  currentNetwork,
                  effective?.walletId,
                  effective?.accountId,
                  selected?.chain.chain.id,
                  gasStationFundingAddress
                ]),
                chainId: selected?.chain.chain.id ?? '',
                feeKey
              })
            : {
                intentKey: activeStationShieldDraft.key,
                sourceAddress: gasStationFundingAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  selected?.asset.asset.kind === 'native'
                    ? activeStationShieldDraft.sourceAmountRaw
                    : '0',
                maximumNetworkFee: activeStationShieldDraft.sourceNetworkFee.raw,
                l1FeeWei: activeStationShieldDraft.sourceNetworkFee.l1FeeWei,
                scope: JSON.stringify([
                  currentNetwork,
                  effective?.walletId,
                  effective?.accountId,
                  selected?.chain.chain.id,
                  gasStationFundingAddress
                ]),
                chainId: selected?.chain.chain.id ?? '',
                feeKey
              },
          describeError: cause => getSwapQuoteFailureMessage(cause),
          expiresAt: activeStationShieldDraft.expiresAt,
          continuation: {
            kind: 'confidential',
            request: activeStationShieldDraft.request,
            planId: crypto.randomUUID()
          },
          activity: {
            kind:
              activeStationShieldDraft.request.operation === 'deposit'
                ? 'shield'
                : activeStationShieldDraft.request.operation === 'swap'
                  ? 'swap'
                  : 'withdraw',
            senderAddress: gasStationFundingAddress,
            recipientAddress: targetAddress || gasStationFundingAddress,
            recipientChainId: destination?.chain.chain.id ?? selected?.chain.chain.id ?? '',
            assetId: selected?.asset.asset.id ?? '',
            amountRaw: activeStationShieldDraft.sourceAmountRaw,
            feeAssetId: nativeFeeAsset.asset.id,
            feeLimitRaw: activeStationShieldDraft.sourceNetworkFee.raw
          },
          continue: async task => {
            setStationShieldDraft(null)
            if (task?.result?.kind === 'confidential') {
              const plan = await confidentialFundingClient.get(task.result.planId)
              if (canOpenShieldActivity(plan)) openShieldActivity(plan)
              else await checkShieldPlan(plan.planId)
            }
          }
        })
        if (funded.error) setShieldError(funded.error)
      } finally {
        confirmingShieldRef.current = false
        if (scopeStillCurrent()) setConfirmingShield(false)
      }
      return
    }
    const pending = activeShieldReview
    if (
      !pending ||
      confirmingShieldRef.current ||
      cancellingShield ||
      feeRefreshRef.current ||
      preparingShieldRef.current ||
      !scopeStillCurrent()
    )
      return
    if (!confirmUncertain && pending.expiresAt <= Date.now()) {
      setShieldError(t('swap.shieldReviewExpired'))
      return
    }
    confirmingShieldRef.current = true
    setConfirmingShield(true)
    setShieldError(null)
    try {
      if (confirmUncertain) {
        const status = await checkShieldPlan(pending.planId)
        if (status === 'prepared' && scopeStillCurrent()) setShieldError(t('swap.reviewAgain'))
        return
      }
      confirmAttemptedPlanId.current = pending.planId
      const plan = await runWalletConfirm(
        hardwareShield && usesWalletSigning(activeAccount?.walletSource),
        () => confidentialFundingClient.confirm(pending.planId, pending.payloadFingerprint)
      )
      if (hasShieldTransferStarted(plan)) openShieldActivity(plan)
      else await checkShieldPlan(plan.planId)
    } catch (error) {
      const status = await checkShieldPlan(pending.planId)
      if (status === 'prepared' && scopeStillCurrent())
        setShieldError(
          pending.expiresAt <= Date.now()
            ? t('swap.shieldReviewExpired')
            : (signingFailureMessage(error) ?? getSwapQuoteFailureMessage(error))
        )
    } finally {
      confirmingShieldRef.current = false
      if (scopeStillCurrent()) setConfirmingShield(false)
    }
  }

  const moveReviewFiatValue = useMemo(() => {
    if (!selected || !activeShieldReview) return null
    const priceUsd = preparedShield?.sourcePriceUsd
    if (typeof priceUsd !== 'string' || !priceUsd) return null
    const usd = Number(priceUsd)
    if (!Number.isFinite(usd) || usd <= 0) return null
    try {
      const quantity = Number(
        formatBaseUnitAmount(activeShieldReview.sourceAmountRaw, selected.asset.metadata.decimals)
      )
      if (!Number.isFinite(quantity) || quantity <= 0) return null
      return formatFiatAmount(quantity * usd, { showSign: true })
    } catch {
      return null
    }
  }, [selected, preparedShield?.sourcePriceUsd, activeShieldReview])

  const changeShieldFee = async (next: EvmFeeSelection) => {
    const review = activeShieldReview
    if (
      !review?.sourceEvmFee ||
      (areEvmFeeSelectionsEqual(next, evmMoveFee) && !feeRefreshRef.current)
    )
      return
    if (cancellingShield || confirmingShield || preparingShield || !scopeStillCurrent()) return
    if (confirmAttemptedPlanId.current === review.planId)
      throw new Error('Check transfer status before changing network fee.')
    const previous = feeRefreshRef.current
    const refresh = {
      planId: review.planId,
      selection: next,
      cancelled: previous?.planId === review.planId && previous.cancelled
    }
    updateFeeRefresh(refresh)
    setCancellingShield(true)
    try {
      if (!refresh.cancelled) {
        await confidentialFundingClient.cancel(review.planId)
        if (!scopeStillCurrent() || latestShieldReviewKey.current !== shieldReviewKey) return
        updateFeeRefresh({ ...refresh, cancelled: true })
      }
    } catch (error) {
      const message = getSwapQuoteFailureMessage(error)
      if (scopeStillCurrent()) setShieldError(message)
      throw new Error(message)
    } finally {
      if (scopeStillCurrent()) setCancellingShield(false)
    }
    if (!scopeStillCurrent() || latestShieldReviewKey.current !== shieldReviewKey) return
    if (await prepareShield(next, true)) updateFeeRefresh(null)
  }

  const exitForm = () => {
    if (fixedShield?.onBack) {
      fixedShield.onBack()
      return
    }
    // Done replaces the review with a fresh form and leaves the submitted form
    // underneath. Stepping back once restores that draft, which only changes
    // Cluster/Directly. Skip it so back leaves the transfer flow.
    const previousPathname = getPreviousPath()?.split(/[?#]/)[0]
    if (previousPathname === location.pathname) goBackSteps(2)
    else goBack()
  }
  const openShieldReview = () => {
    if (gasStationSupported && gas.payer === 'station') {
      void openStationShieldReview()
      return
    }
    void prepareShield()
  }
  if (shieldActivity && draftScope === scopeKey) {
    const { plan, display } = shieldActivity
    return (
      <div className="page-container" data-wallet-mode={fixedDirection ? 'shield' : walletMode}>
        <ConfidentialActivityView
          plan={plan}
          display={display}
          onDone={() => {
            if (fixedDirection) {
              fixedShield?.onBack?.()
              navigate(homeAssetDomainPath('', 'shield'), { replace: true })
              return
            }
            setShieldActivity(null)
          }}
          onViewActivity={() =>
            navigate(
              homeActivityPath(
                fixedDirection ? 'shield' : (plan.sourceDomain ?? from),
                plan.transactionId
              )
            )
          }
        />
      </div>
    )
  }

  const shieldNotice = getSwapQuoteNotice(shieldError, t)
  const transferNotice = getSwapQuoteNotice(transferError, t)
  if ((activeShieldReview || activeStationShieldDraft) && selected && draftScope === scopeKey) {
    const shieldReviewView: ConfidentialFundingReview = activeShieldReview ?? {
      planId: 'station-preview',
      transactionId: 'station-preview',
      phase: 'prepared',
      payloadFingerprint: 'station-preview',
      expiresAt: activeStationShieldDraft!.expiresAt,
      requiresDeposit: true,
      sourceAmountRaw: activeStationShieldDraft!.sourceAmountRaw,
      expectedOutputRaw: activeStationShieldDraft!.expectedOutputRaw,
      minimumOutputRaw: activeStationShieldDraft!.minimumOutputRaw,
      sourceAddress: gasStationFundingAddress,
      destinationAddress: to === 'shield' ? '' : (targetAddress ?? ''),
      withdrawCount: clusterSelected ? 2 : 1,
      ...(clusterSelected ? { operation: 'cluster' as const } : {}),
      sourceNetworkFee: activeStationShieldDraft!.sourceNetworkFee,
      ...(clusterNetworkFeeDetails(activeStationShieldDraft!.sourceNetworkFee)
        ? {
            sourceEvmFee: {
              transactionType:
                activeStationShieldDraft!.sourceNetworkFee.transactionType ?? 'eip1559',
              gasLimit: activeStationShieldDraft!.sourceNetworkFee.gasLimit!,
              ...(activeStationShieldDraft!.sourceNetworkFee.maxFeePerGasWei
                ? { maxFeePerGasWei: activeStationShieldDraft!.sourceNetworkFee.maxFeePerGasWei }
                : {}),
              ...(activeStationShieldDraft!.sourceNetworkFee.maxPriorityFeePerGasWei
                ? {
                    maxPriorityFeePerGasWei:
                      activeStationShieldDraft!.sourceNetworkFee.maxPriorityFeePerGasWei
                  }
                : {}),
              ...(activeStationShieldDraft!.sourceNetworkFee.gasPriceWei
                ? { gasPriceWei: activeStationShieldDraft!.sourceNetworkFee.gasPriceWei }
                : {})
            }
          }
        : {})
    }
    const creditSymbol =
      to === 'shield' && managedAsset
        ? shieldCreditDisplaySymbol({
            to,
            assetId: selected.asset.asset.id,
            protocolAssetId: managedAsset.protocolAssetId,
            sourceSymbol: selected.asset.metadata.symbol
          })
        : targetAsset
          ? formatSymbol(targetAsset.asset.metadata.symbol)
          : symbol
    const output = formatBaseUnitAmount(
      shieldReviewView.expectedOutputRaw,
      targetAsset?.asset.metadata.decimals ?? selected.asset.metadata.decimals
    )
    const minimum = formatBaseUnitAmount(
      shieldReviewView.minimumOutputRaw,
      targetAsset?.asset.metadata.decimals ?? selected.asset.metadata.decimals
    )
    const quoteFeeRaw =
      targetAsset && targetAsset.asset.metadata.decimals !== selected.asset.metadata.decimals
        ? null
        : shieldQuoteFeeRaw(shieldReviewView)
    const routeFee =
      quoteFeeRaw !== null && BigInt(quoteFeeRaw) > 0n
        ? formatBaseUnitDecimalAmount(quoteFeeRaw, selected.asset.metadata.decimals)
        : null
    const appFeeBps = shieldReviewView.quoteAppFeeBps ?? 0
    const quoteFee =
      routeFee !== null || appFeeBps > 0 ? (
        <QuoteFeeAmount
          sourceAmountRaw={shieldReviewView.sourceAmountRaw}
          decimals={selected.asset.metadata.decimals}
          symbol={to === 'shield' ? creditSymbol : symbol}
          bps={appFeeBps}
          fallbackAmount={routeFee}
        />
      ) : null
    const networkFee = shieldReviewView.sourceNetworkFee
    const stationSubmission = gasStationSubmissionCopy(gas.fundingPhase, gas.fundingStatus, t)
    return (
      <div className="page-container">
        <TransactionReviewView
          variant="figma"
          title={t('swap.confirmAction', { action: actionLabel })}
          asset={{
            assetId: selected.asset.asset.id,
            symbol,
            icon: selected.asset.metadata.iconUrl,
            blockchain: resolveChainIconAlias(
              selected.chain.chain.family,
              selected.chain.chain.displayName,
              selected.chain.chain.id
            )
          }}
          amount={formatBaseUnitDecimalAmount(
            shieldReviewView.sourceAmountRaw,
            selected.asset.metadata.decimals
          )}
          fiatValue={moveReviewFiatValue}
          network={selected.chain.chain.displayName}
          rows={[
            ...(fixedDirection === 'shield'
              ? [
                  {
                    label: t('send.provider'),
                    content: (
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldProviderLogo provider="near-confidential" size={16} /> Confidential
                      </span>
                    )
                  }
                ]
              : []),
            {
              label: t('swap.from'),
              showDuringSubmission: true,
              content: (
                <TransactionReviewParty
                  accountName={accountName}
                  domain={from}
                  confidential={from === 'shield'}
                  address={from === 'shield' ? undefined : shieldReviewView.sourceAddress}
                  chain={selected.chain.chain}
                />
              )
            },
            {
              label: t('swap.to'),
              showDuringSubmission: true,
              content: (
                <TransactionReviewParty
                  accountName={accountName}
                  domain={to}
                  confidential={to === 'shield'}
                  address={to === 'shield' ? undefined : shieldReviewView.destinationAddress}
                  chain={targetAsset?.chain.chain ?? selected.chain.chain}
                />
              )
            },
            {
              label: t('swap.estimatedReceive'),
              showDuringSubmission: true,
              content: <AmountDisplay value={output} symbol={creditSymbol} />
            },
            {
              label: t('swap.minimumTransfer'),
              content: <AmountDisplay value={minimum} symbol={creditSymbol} />
            },
            ...(Number.isSafeInteger(shieldReviewView.quoteTimeEstimateSeconds) &&
            (shieldReviewView.quoteTimeEstimateSeconds ?? 0) > 0
              ? [
                  {
                    label: t('swap.estimatedTime'),
                    content: formatShieldQuoteTime(shieldReviewView.quoteTimeEstimateSeconds!, t)
                  }
                ]
              : []),
            ...(shieldReviewView.operation === 'cluster'
              ? [
                  {
                    label: t('swap.splitTransfers'),
                    content: `${shieldReviewView.withdrawCount}`
                  }
                ]
              : []),
            ...(quoteFee ? [{ label: t('send.fee'), content: quoteFee }] : []),
            ...(networkFee
              ? [
                  {
                    label: t('send.networkFee'),
                    content:
                      gasStationSupported && nativeFeeAsset ? (
                        <GasStationNetworkFee
                          preview={createGasStationPreview({
                            walletId: effective?.walletId ?? null,
                            accountId: effective?.accountId ?? null,
                            networkMode: currentNetwork,
                            chainId: selected.chain.chain.id,
                            feeSelection: evmMoveFee,
                            feePreview: {
                              amountRaw: networkFee.raw,
                              fundingAmountRaw:
                                selected.chain.chain.family === 'near' && nativeFeeRaw !== null
                                  ? nearGasStationPreviewFundingAmount({
                                      nativeBalance: nativeFeeRaw,
                                      nativePrincipal:
                                        selected.asset.asset.kind === 'native'
                                          ? (estimateAmountRaw ?? '0')
                                          : '0',
                                      maximumNetworkFee: networkFee.raw,
                                      storageReserve:
                                        'storageReserveRaw' in networkFee
                                          ? networkFee.storageReserveRaw
                                          : undefined,
                                      attachedDeposits:
                                        'attachedDepositsRaw' in networkFee
                                          ? networkFee.attachedDepositsRaw
                                          : undefined
                                    })
                                  : undefined,
                              loading: false,
                              details: formNetworkFeeDetails
                            },
                            nativeDecimals: nativeFeeAsset.metadata.decimals,
                            nativeSymbol: formatSymbol(nativeFeeAsset.metadata.symbol),
                            payer: gas.payer,
                            onPayerChange: gas.setPayer,
                            onSelectSpeed: tier => setEvmMoveFee({ kind: 'tier', tier }),
                            onFeeSelectionChange: setEvmMoveFee
                          })}
                          amount={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                          symbol={formatSymbol(nativeFeeAsset.metadata.symbol)}
                          usd={depositStationFee.displayUsd}
                          feeSelection={evmMoveFee}
                          details={formNetworkFeeDetails}
                          loading={false}
                          onTierChange={tier => setEvmMoveFee({ kind: 'tier', tier })}
                          onSelectionChange={setEvmMoveFee}
                          loadTierPreviews={loadMoveTierPreviews}
                        />
                      ) : gasStationSupported ? (
                        <GasStationFeeUsd usd={depositStationFee.displayUsd} />
                      ) : (from === 'private' && to === 'public') ||
                        (from === 'public' && to === 'private') ? (
                        <AmountDisplay
                          value={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                          symbol={formatSymbol(networkFee.symbol)}
                          profile="fee"
                        />
                      ) : activeShieldReview?.sourceEvmFee ? (
                        <NetworkFeeTierPicker
                          chainFamily="evm"
                          tier={evmMoveFee.kind === 'tier' ? evmMoveFee.tier : 'standard'}
                          selection={evmMoveFee}
                          feeModel={
                            activeShieldReview.sourceEvmFee.transactionType === 'legacy'
                              ? 'legacy'
                              : 'eip1559'
                          }
                          customDefaults={{
                            gasLimit: activeShieldReview.sourceEvmFee.gasLimit,
                            maxFeePerGasWei: activeShieldReview.sourceEvmFee.maxFeePerGasWei ?? '0',
                            maxPriorityFeePerGasWei:
                              activeShieldReview.sourceEvmFee.maxPriorityFeePerGasWei ?? '0',
                            gasPriceWei: activeShieldReview.sourceEvmFee.gasPriceWei
                          }}
                          amount={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                          symbol={formatSymbol(networkFee.symbol)}
                          loadTierPreviews={() =>
                            scopeStillCurrent()
                              ? previewReviewedConfidentialDepositFeeTiers(
                                  activeShieldReview,
                                  selected.asset.asset.id,
                                  evmMoveFee.kind === 'tier' ? evmMoveFee.tier : undefined,
                                  gasStationSupported
                                )
                              : Promise.resolve({})
                          }
                          onTierChange={tier => changeShieldFee({ kind: 'tier', tier })}
                          onSelectionChange={changeShieldFee}
                          disabled={
                            cancellingShield ||
                            confirmingShield ||
                            confirmUncertain ||
                            preparingShield
                          }
                        />
                      ) : (
                        <AmountDisplay
                          value={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                          symbol={formatSymbol(networkFee.symbol)}
                          profile="fee"
                        />
                      )
                  }
                ]
              : [])
          ]}
          error={
            isNearAccessKeyUnavailableMessage(shieldError) ? (
              <NearAccessKeyUnavailableNotice message={shieldError} className="mt-3" />
            ) : shieldError ? (
              <TransactionNotice
                className="mt-3"
                message={presentNearBalanceShortage(shieldNotice ?? shieldError, t)}
                tone={
                  readNearBalanceShortage(shieldNotice ?? shieldError)
                    ? 'warning'
                    : shieldNotice
                      ? 'muted'
                      : feeRefresh
                        ? 'warning'
                        : 'error'
                }
                retrying={cancellingShield || preparingShield || confirmingShield}
                onRetry={
                  feeRefresh
                    ? () => void changeShieldFee(feeRefresh.selection).catch(() => {})
                    : shieldError === t('swap.shieldReviewExpired') ||
                        (!confirmUncertain && shieldReviewView.expiresAt <= Date.now())
                      ? () => void retryExpiredShieldReview()
                      : shieldError === NO_SWAP_ROUTE_NOTICE
                        ? undefined
                        : () => void confirmShield()
                }
              />
            ) : undefined
          }
          confirmLabel={confirmUncertain ? t('activity.check') : actionLabel}
          confirming={confirmingShield}
          submitting={submittingShield || gas.fundingPhase === 'funding'}
          submissionTitle={stationSubmission?.submissionTitle}
          submissionDescription={stationSubmission?.submissionDescription}
          cancelDisabled={cancellingShield}
          confirmDisabled={
            !scopeStillCurrent() ||
            cancellingShield ||
            preparingShield ||
            feeRefresh !== null ||
            (!confirmUncertain && shieldReviewView.expiresAt <= Date.now())
          }
          onCancel={() => void cancelShieldReview()}
          onConfirm={() => void confirmShield()}
        />
      </div>
    )
  }

  const assetSymbol =
    receiveZec || fixedZec
      ? 'ZEC'
      : symbol || formatSymbol(externalAsset?.token.symbol ?? pendingAssetHint?.symbol)
  const assetIcon = (
    <TokenIcon
      assetId={
        selected?.asset.asset.id ?? receiveAssetId ?? fixedAssetId ?? selectedAssetId ?? undefined
      }
      symbol={assetSymbol}
      icon={selected?.asset.metadata.iconUrl ?? pendingAssetHint?.iconUrl}
      isNative={selected?.asset.asset.kind === 'native'}
      contractAddress={
        selected?.asset.asset.kind === 'token' ? selected.asset.asset.reference : null
      }
      nativeChain={receiveZec || fixedZec ? 'zcash' : undefined}
      blockchain={
        receiveZec || fixedZec
          ? 'zec'
          : externalAsset
            ? resolveChainIconAlias(
                externalAsset.chain.family,
                externalAsset.chain.displayName,
                externalAsset.chain.id
              )
            : networkIcon
      }
      size={26}
    />
  )
  const assetControl = (
    <button
      type="button"
      onClick={() => setAssetPickerOpen(true)}
      disabled={!receiveEntry && !selected && !fixedZec && loadState === 'loading'}
      className="wallet-interactive flex h-9 max-w-full items-center gap-2 rounded-full bg-card px-2 text-base font-medium leading-[21px] hover:bg-wallet-selected active:brightness-95 focus-visible:outline-2 focus-visible:outline-primary"
      aria-label={t('swap.transferAsset')}
    >
      {assetSymbol ? assetIcon : <Icon icon="lucide:coins" width={20} height={20} />}
      <span className="max-w-32 truncate">
        {assetSymbol || (loadState === 'loading' ? '…' : t('swap.selectAsset'))}
      </span>
      <Icon icon="lucide:chevron-down" width={14} height={14} />
    </button>
  )
  const receiveAccounts = receiveEntry && (
    <div className="mt-3 space-y-2.5">
      <BalanceTransferAccountCard
        label="From"
        accountName={accountName}
        domain={shieldedZecReceive ? 'shield' : receiveSource === 'private' ? 'private' : 'public'}
        address={
          receiveZec
            ? ((shieldedZecReceive ? zcashReceiveAddress : zcashPublicAddress) ?? '')
            : addressFor(from)
        }
        networkName=""
        network={receiveZec ? 'zec' : networkIcon}
        onNetworkClick={() => setAssetPickerOpen(true)}
        onAccountClick={() => openDomainPicker('from')}
        external={externalReceive}
        provider={shieldedZecReceive ? 'zcash-shield' : null}
      />
      <BalanceTransferAccountCard
        label="To"
        accountName={accountName}
        domain="shield"
        address=""
        networkName=""
        network="near"
        onNetworkClick={() => setAssetPickerOpen(true)}
        onAccountClick={() => setProviderPickerOpen(true)}
        provider={receiveProvider}
      />
    </div>
  )
  const nativeRetryPath =
    nativeReceive &&
    receiveProvider &&
    `/receive?${new URLSearchParams({
      mode: 'shield',
      provider: receiveProvider,
      from: shieldedZecReceive ? 'zcash-shield' : 'public',
      assetId: zcashAssetId,
      walletId: currentWalletId ?? '',
      accountId: currentAccountId ?? ''
    })}`
  const fixedNativeRetryPath =
    fixedDirection && fixedZecForm && fixedProvider && fixedAvailableProviders[fixedProvider]
      ? shieldFundsPath(fixedDirection, zcashAssetId, fixedProvider)
      : null
  const showNativeMove = Boolean(nativeRetryPath || fixedNativeRetryPath)
  const canChooseFixedProvider =
    fixedAvailableProviders['zcash-shield'] && fixedAvailableProviders['near-confidential']
  const openFixedProvider = canChooseFixedProvider ? () => setProviderPickerOpen(true) : undefined
  const publicPicker = publicAddresses.length > 1 && (
    <ZcashPublicAddressPicker
      label={fixedDirection === 'shield' ? 'From' : 'To'}
      accountName={accountName}
      addresses={publicAddresses}
      value={selectedPublicAddress}
      onChange={setPublicAddress}
      disabled={nativeReceiveState.reviewing || nativeReceiveState.busy}
    />
  )
  const fixedZecAccounts = fixedZecForm && (
    <div className="mt-3 space-y-2.5">
      {fixedDirection === 'shield' && publicPicker ? (
        publicPicker
      ) : (
        <BalanceTransferAccountCard
          label="From"
          accountName={accountName}
          domain={from}
          address={
            fixedZcashSelfTransfer?.fromAddress ??
            (from === 'public' ? (zcashPublicAddress ?? '') : '')
          }
          network="zec"
          provider={from === 'shield' ? 'zcash-shield' : null}
          onAccountClick={from === 'shield' ? openFixedProvider : undefined}
        />
      )}
      {fixedDirection === 'unshield' && publicPicker ? (
        publicPicker
      ) : (
        <BalanceTransferAccountCard
          label="To"
          accountName={accountName}
          domain={to}
          address={
            fixedProvider === 'near-confidential' ? '' : (fixedZcashSelfTransfer?.toAddress ?? '')
          }
          network={fixedProvider === 'near-confidential' ? 'near' : 'zec'}
          provider={to === 'shield' ? fixedProvider : null}
          onAccountClick={to === 'shield' ? openFixedProvider : undefined}
          disabled={nativeReceiveState.reviewing || nativeReceiveState.busy}
        />
      )}
    </div>
  )
  const shieldHasQuote = fixedDirection === 'shield' && fixedProvider === 'near-confidential'

  if (showNativeMove && needsHardwareWalletTab(usesWalletSigning(activeAccount?.walletSource))) {
    const query = params.toString()
    return (
      <div className="page-container" data-wallet-mode="public">
        <PageHeader title={actionLabel} showBack onBack={exitForm} />
        <ShieldHardwareTabNotice
          path={`${location.pathname}${query ? `?${query}` : ''}`}
          surface="hardware-wallet"
        />
      </div>
    )
  }

  if (shieldPair && eligible && !showNativeMove && needsShieldHardwareTab(hardwareShield)) {
    const nextParams = new URLSearchParams(params)
    nextParams.set('from', from)
    nextParams.set('to', to)
    if (selected) nextParams.set('assetId', selected.asset.asset.id)
    nextParams.set('provider', 'near-confidential')
    const pathname = fixedDirection ? `/${fixedDirection}` : location.pathname
    return (
      <div className="page-container" data-wallet-mode="shield">
        <PageHeader title={actionLabel} showBack onBack={exitForm} />
        <ShieldHardwareTabNotice path={`${pathname}?${nextParams}`} />
      </div>
    )
  }

  return (
    <div className="page-container" data-wallet-mode={receiveEntry ? 'public' : walletMode}>
      {(!showNativeMove || !nativeReceiveState.reviewing) && (
        <PageHeader
          title={
            receiveEntry ? (
              t('portfolio.receive')
            ) : !fixedDirection && (to === 'private' || from === 'private') ? (
              <span className="block text-center text-balance">
                {to === 'private' ? t('swap.depositIncognito') : t('swap.withdrawIncognito')}
              </span>
            ) : (
              actionLabel
            )
          }
          showBack
          onBack={exitForm}
          backDisabled={
            Boolean(fixedDirection && busy && gas.fundingPhase !== 'funding') ||
            (showNativeMove && nativeReceiveState.busy)
          }
          rightContent={
            (
              fixedDirection
                ? shieldHasQuote
                : !receiveEntry || (!externalReceive && receiveProvider === 'near-confidential')
            ) ? (
              <SwapSettingsButton
                disabled={preparingShield || confirmingShield || nativeReceiveState.busy}
                shieldDraft={
                  shieldHasQuote
                    ? {
                        slippageBps: shieldSlippageBps,
                        onChange: next => {
                          if (!scopeStillCurrent()) return
                          setShieldError(null)
                          setShieldSlippageBps(next)
                        }
                      }
                    : undefined
                }
              />
            ) : undefined
          }
        />
      )}
      {fixedNativeRetryPath ? (
        <NativeZcashMoveForm
          key={`${scopeKey}:${fixedDirection}:${fixedProvider}:${shieldSource?.address}`}
          destination={
            fixedProvider === 'near-confidential'
              ? 'confidential'
              : fixedDirection === 'unshield'
                ? 'transparent'
                : 'shielded'
          }
          fundingSource={fixedZcashSource}
          sourceAddress={shieldSource?.address}
          retryPath={fixedNativeRetryPath}
          asset={assetControl}
          accounts={fixedZecAccounts}
          onStateChange={setNativeReceiveState}
          actionLabel={fixedActionLabel}
          migration={
            unshieldMigration
              ? {
                  maximum,
                  open: draft => {
                    if (scopeStillCurrent()) {
                      navigate(migrationPath('shielded'), {
                        state: migrationEntryState(location, { draft, context: unshieldMigration })
                      })
                    }
                  }
                }
              : undefined
          }
          slippageBps={shieldHasQuote ? shieldSlippageBps : undefined}
          resultReturnPath={
            fixedShield?.onBack ? location.pathname + location.search : '/?domain=shield'
          }
        />
      ) : nativeRetryPath ? (
        <NativeZcashMoveForm
          key={`${receiveProvider}:${receiveFundingSource}`}
          destination={receiveProvider === 'zcash-shield' ? 'shielded' : 'confidential'}
          fundingSource={receiveFundingSource}
          retryPath={nativeRetryPath}
          asset={assetControl}
          accounts={receiveAccounts}
          onStateChange={setNativeReceiveState}
        />
      ) : externalReceive ? (
        <>
          <div className="page-content flex min-h-0 flex-col !px-4 !pb-2 !pt-3">
            <BalanceTransferAmount asset={assetControl} />
            {receiveAccounts}
          </div>
          <div className="page-footer">
            <ShieldReceiveAddress
              key={`${scopeKey}:${receiveProvider}:${receiveAssetId}`}
              provider={receiveProvider ?? 'near-confidential'}
              network={currentNetwork}
              account={activeAccount}
              accountCatalog={catalog}
              asset={externalAsset}
              zcashAddress={zcashReceiveAddress}
              enabled={Boolean(effective && receiveProvider)}
            />
          </div>
        </>
      ) : (
        <>
          <div className="page-content flex min-h-0 flex-col !px-4 !pb-2 !pt-3">
            <BalanceTransferAmount
              asset={assetControl}
              balance={sourceBalance}
              balanceLoading={from === 'shield' && !currentShieldBalances && loadingShieldBalances}
              amount={{
                id: 'transfer-amount',
                maxLength: BALANCE_TRANSFER_AMOUNT_MAX_LENGTH,
                decimals: amountDecimals,
                label: t('swap.transferAmount'),
                value: amountDraft,
                disabled: !selected,
                onChange: value => {
                  userEditedMove.current = true
                  if (selected) setSelectedAssetId(selected.asset.asset.id)
                  setAmount(value)
                  setShieldError(null)
                  clearMaximum()
                }
              }}
              max={{
                onClick: handleMax,
                selected: maxSelected,
                loading: maxLoading,
                disabled:
                  !selected ||
                  maxDisabled ||
                  maxLoading ||
                  (!nativeFeeFromAsset && !selectableAmount)
              }}
            />
            {receiveEntry ? (
              receiveAccounts
            ) : (
              <BalanceTransferAccounts
                className="mt-3 shrink-0"
                privateMode={walletMode === 'private'}
                disabled={!selected}
                onReverse={
                  fixedDirection || fixedSide
                    ? undefined
                    : () => {
                        userEditedMove.current = true
                        if (from === 'shield' && destination)
                          setSelectedAssetId(destination.asset.asset.id)
                        else if (crossChainPrivateTransfer && privateTransferDestination)
                          setSelectedAssetId(privateTransferDestination.asset.asset.id)
                        else if (selected) setSelectedAssetId(selected.asset.asset.id)
                        setDestinationAssetId(null)
                        setFrom(to)
                        setTo(from)
                        setAmount('')
                        clearMaximum()
                      }
                }
                source={
                  <BalanceTransferAccountCard
                    label="From"
                    accountName={accountName}
                    domain={from}
                    address={addressFor(from)}
                    networkName={selected?.chain.chain.displayName ?? ''}
                    network={from === 'shield' ? 'near' : networkIcon}
                    onNetworkClick={fixedDirection ? undefined : () => setAssetPickerOpen(true)}
                    onAccountClick={
                      fixedDirection
                        ? from === 'shield'
                          ? openFixedProvider
                          : canPickAccountSide('from')
                            ? () => openDomainPicker('from')
                            : undefined
                        : fixedSide === 'from'
                          ? undefined
                          : () => openDomainPicker('from')
                    }
                    provider={from === 'shield' ? 'near-confidential' : null}
                    disabled={!selected}
                  />
                }
                destination={
                  <BalanceTransferAccountCard
                    label="To"
                    accountName={accountName}
                    domain={to}
                    address={to === 'shield' ? '' : targetAddress}
                    networkName={
                      targetAsset?.chain.chain.displayName ??
                      (crossChainPrivateTransfer ? t('common.selectNetwork') : undefined)
                    }
                    network={
                      targetAsset
                        ? resolveChainIconAlias(
                            targetAsset.chain.chain.family,
                            targetAsset.chain.chain.displayName,
                            targetAsset.chain.chain.id
                          )
                        : networkIcon
                    }
                    onNetworkClick={
                      canSelectTargetNetwork ? () => setNetworkPickerOpen(true) : undefined
                    }
                    showNetwork={to !== 'shield'}
                    onAccountClick={
                      to === 'shield' && fixedDirection
                        ? openFixedProvider
                        : canPickAccountSide('to')
                          ? () => openDomainPicker('to')
                          : undefined
                    }
                    provider={to === 'shield' ? 'near-confidential' : null}
                    disabled={!selected}
                  />
                }
              />
            )}
            {!selected && !pendingAssetHint && loadState !== 'loading' && loadState !== 'error' && (
              <p role="status" className="mt-3 text-center text-sm text-muted">
                {t('swap.noTransferableAssets')}
              </p>
            )}
            {(showClusterMethod || showDirectMethod) && (
              <div
                role="radiogroup"
                aria-label={t('swap.transferMethod')}
                className={cn(
                  'mt-auto grid shrink-0 gap-2.5 pt-4',
                  showClusterMethod && showDirectMethod ? 'grid-cols-2' : 'grid-cols-1'
                )}
              >
                {showClusterMethod && (
                  <MethodCard
                    title="Cluster"
                    detail={t('swap.multipleTransactions')}
                    recommended
                    selected={clusterSelected}
                    disabled={clusterUnavailable}
                    unavailableReason={clusterMinimumError}
                    estimate={clusterEstimate.value}
                    loading={quoteClusterMethod && clusterEstimate.loading}
                    fee={formatBalanceTransferFee(clusterEstimateWithFee, selected?.asset ?? null)}
                    networkFeeUsd={
                      gasStationSupported
                        ? clusterSelected
                          ? formatGasStationFeeUsd(depositStationFee.displayUsd)
                          : '—'
                        : undefined
                    }
                    onClick={() => {
                      userPickedMethod.current = true
                      setMethod('cluster')
                    }}
                  />
                )}
                {showDirectMethod && (
                  <MethodCard
                    title="Directly"
                    detail={t('swap.singleTransaction')}
                    recommended={false}
                    selected={!clusterSelected}
                    disabled={!methodAvailable || directUnavailable}
                    estimate={directEstimate.value}
                    loading={quoteDirectMethod && directEstimate.loading}
                    fee={formatBalanceTransferFee(directEstimate.value, selected?.asset ?? null)}
                    networkFeeUsd={
                      gasStationSupported
                        ? !clusterSelected
                          ? formatGasStationFeeUsd(depositStationFee.displayUsd)
                          : '—'
                        : undefined
                    }
                    onClick={() => {
                      userPickedMethod.current = true
                      setMethod('directly')
                    }}
                  />
                )}
              </div>
            )}
            {blockIntentWithdraw ? (
              <NearKeyUnsupportedHint
                className="pt-3"
                walletId={effective?.walletId}
                accountId={effective?.accountId}
                hasEd25519Key={nearMessageKey?.ed25519KeyOnDevice === true}
              />
            ) : null}
            {gasStationSupported && selected && nativeFeeAsset && (
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs">
                <span className="text-muted">Network fee</span>
                <GasStationNetworkFee
                  preview={createGasStationPreview({
                    walletId: effective?.walletId ?? null,
                    accountId: effective?.accountId ?? null,
                    networkMode: currentNetwork,
                    chainId: selected.chain.chain.id,
                    feeSelection: evmMoveFee,
                    feePreview: {
                      amountRaw: formNetworkFee?.raw ?? null,
                      fundingAmountRaw:
                        selected.chain.chain.family === 'near' &&
                        formNetworkFee &&
                        nativeFeeRaw !== null
                          ? nearGasStationPreviewFundingAmount({
                              nativeBalance: nativeFeeRaw,
                              nativePrincipal:
                                selected.asset.asset.kind === 'native'
                                  ? (estimateAmountRaw ?? '0')
                                  : '0',
                              maximumNetworkFee: formNetworkFee.raw,
                              storageReserve:
                                'storageReserveRaw' in formNetworkFee
                                  ? formNetworkFee.storageReserveRaw
                                  : undefined,
                              attachedDeposits:
                                'attachedDepositsRaw' in formNetworkFee
                                  ? formNetworkFee.attachedDepositsRaw
                                  : undefined
                            })
                          : undefined,
                      loading: formNetworkFeePending,
                      details: formNetworkFeeDetails
                    },
                    nativeDecimals: nativeFeeAsset.metadata.decimals,
                    nativeSymbol: formatSymbol(nativeFeeAsset.metadata.symbol),
                    payer: gas.payer,
                    onPayerChange: gas.setPayer,
                    onSelectSpeed: tier => setEvmMoveFee({ kind: 'tier', tier }),
                    onFeeSelectionChange: setEvmMoveFee
                  })}
                  amount={
                    formNetworkFee && nativeFeeAsset
                      ? formatBaseUnitAmount(formNetworkFee.raw, formNetworkFee.decimals)
                      : '—'
                  }
                  symbol={formatSymbol(nativeFeeAsset.metadata.symbol)}
                  usd={depositStationFee.displayUsd}
                  feeSelection={evmMoveFee}
                  details={formNetworkFeeDetails}
                  loading={formNetworkFeePending}
                  onTierChange={tier => setEvmMoveFee({ kind: 'tier', tier })}
                  onSelectionChange={setEvmMoveFee}
                  loadTierPreviews={loadMoveTierPreviews}
                />
              </div>
            )}
            {!gasStationSupported &&
              selected?.chain.chain.family === 'near' &&
              nativeFeeAsset &&
              from !== 'shield' &&
              formNetworkFee && (
                <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs">
                  <span className="text-muted">{t('send.networkFee')}</span>
                  <span>
                    {formatBaseUnitAmount(formNetworkFee.raw, formNetworkFee.decimals)}{' '}
                    {formatSymbol(formNetworkFee.symbol)}
                  </span>
                </div>
              )}
            {!gasStationSupported &&
              selected?.chain.chain.family === 'evm' &&
              nativeFeeAsset &&
              from !== 'shield' &&
              formNetworkFee && (
                <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs">
                  <span className="text-muted">{t('send.networkFee')}</span>
                  <NetworkFeeTierPicker
                    chainFamily="evm"
                    tier={evmMoveFee.kind === 'tier' ? evmMoveFee.tier : 'standard'}
                    selection={evmMoveFee}
                    feeModel={
                      formNetworkFeeDetails?.transactionType === 'legacy' ? 'legacy' : 'eip1559'
                    }
                    customDefaults={formNetworkFeeDetails}
                    key={tierCacheKey}
                    amount={formatBaseUnitAmount(formNetworkFee.raw, formNetworkFee.decimals)}
                    symbol={formatSymbol(formNetworkFee.symbol)}
                    loadTierPreviews={loadMoveTierPreviews}
                    onTierChange={tier => {
                      setEvmMoveFee({ kind: 'tier', tier })
                      setShieldError(null)
                    }}
                    onSelectionChange={next => {
                      setEvmMoveFee(next)
                      setShieldError(null)
                    }}
                  />
                </div>
              )}
          </div>
          <div className="page-footer space-y-2">
            {loadState === 'error' && !portfolio ? (
              <TransactionNotice
                message={t('swap.assetsFailed')}
                onRetry={() => void refreshPortfolio(true, { forceDiscovery: true })}
              />
            ) : shieldBalanceErrorCode === 'access_key_unavailable' ? (
              <NearAccessKeyUnavailableNotice message={shieldBalanceError} />
            ) : (shieldPair || (hardwareShield && canLoadShield && shieldNeedsAuthorization)) &&
              from === 'shield' &&
              shieldConnection === 'required' &&
              !shieldConnecting ? (
              <TransactionNotice
                message={
                  shieldNotice ??
                  shieldError ??
                  shieldBalanceError ??
                  t('swap.shieldBalanceUnavailable')
                }
                onRetry={() =>
                  void (shieldNeedsAuthorization ? connectShield() : loadShieldBalances())
                }
                retryLabel={
                  shieldNeedsAuthorization ? t('dapp.connect') : t('swap.refreshBalances')
                }
              />
            ) : isNearAccessKeyUnavailableMessage(transferError) ? (
              <NearAccessKeyUnavailableNotice message={transferError} />
            ) : transferError ? (
              <TransactionNotice
                message={transferNotice ?? transferError}
                tone={transferNotice ? 'muted' : 'warning'}
              />
            ) : isNearAccessKeyUnavailableMessage(shieldError) && !activeShieldReview ? (
              <NearAccessKeyUnavailableNotice message={shieldError} />
            ) : shieldError && !activeShieldReview ? (
              <TransactionNotice
                message={presentNearBalanceShortage(shieldNotice ?? shieldError, t)}
                tone={
                  readNearBalanceShortage(shieldNotice ?? shieldError)
                    ? 'warning'
                    : shieldNotice
                      ? 'muted'
                      : 'error'
                }
              />
            ) : null}
            <Button
              size="wallet"
              className="w-full"
              disabled={
                connectShieldRequired
                  ? shieldConnecting
                  : fundingRoute
                    ? !canReviewShield || preparingShield
                    : !canReview
              }
              isLoading={
                preparingShield ||
                (!transferError &&
                  depositSelected &&
                  from === 'public' &&
                  selected?.chain.chain.family === 'evm' &&
                  (depositEstimate.loading || depositNetworkFeeEstimate.loading)) ||
                ((shieldPair || connectShieldRequired) &&
                  from === 'shield' &&
                  (shieldConnecting || shieldConnection === 'checking')) ||
                (!transferError &&
                  clusterPair &&
                  (clusterSelected || method === 'directly') &&
                  selectedEstimate.loading) ||
                (crossChainPrivateTransfer && directEstimate.loading) ||
                shieldDepositQuoteLoading
              }
              onClick={
                connectShieldRequired ? connectShield : fundingRoute ? openShieldReview : review
              }
            >
              {connectShieldRequired
                ? t('dapp.connect')
                : clusterSelected
                  ? t('swap.reviewAction', { action: actionLabel })
                  : actionLabel}
            </Button>
          </div>
        </>
      )}

      <TokenSelectorDialog
        open={assetPickerOpen}
        onOpenChange={open => {
          if (!open && startsWithPicker && !explicitAssetSelection.current) exitForm()
          else setAssetPickerOpen(open)
        }}
        title={t('swap.selectAsset')}
      >
        {connectShieldRequired && (
          <TransactionNotice
            className="mx-4 mb-2"
            message={shieldBalanceError}
            retryLabel={t('dapp.connect')}
            retrying={shieldConnecting}
            onRetry={() => void connectShield()}
          />
        )}
        <TokenPicker<TransferPickerRow>
          networks={
            shieldAssetPicker
              ? listShieldTokenPickerNetworks(providerAssetRows)
              : Array.from(
                  new Map(pickerRows.map(item => [item.chain.chain.id, item.chain])).values()
                ).map(chain => ({
                  id: chain.chain.id,
                  label: chain.chain.displayName,
                  iconChain: resolveChainIconAlias(
                    chain.chain.family,
                    chain.chain.displayName,
                    chain.chain.id
                  )
                }))
          }
          selectedKey={
            fixedDirection
              ? fixedNearZecWithdraw
                ? `near-confidential:${zcashAssetId}`
                : (fixedAssetId ?? undefined)
              : receiveEntry
                ? (receiveAssetId ?? undefined)
                : selected?.asset.asset.id
          }
          rows={selectionRows}
          adapter={transferAssetSearch}
          loading={
            loadState === 'loading' || (from === 'shield' && shieldConnection === 'checking')
          }
          visibility={{
            policy:
              receiveEntry || !groupedAssetPicker
                ? 'all'
                : withdrawalPicker
                  ? 'withdrawal'
                  : 'grouped',
            balance: getTokenPickerBalance
          }}
          isDisabled={item =>
            'key' in item
              ? Boolean(item.disabledReason)
              : withdrawalPicker && BigInt(item.sourceRaw) === 0n
          }
          emptyAction={
            withdrawalReady
              ? {
                  label: fixedDirection ? t('swap.shieldFirst') : t('swap.depositFirst'),
                  onClick: () =>
                    routerNavigate(
                      fixedDirection
                        ? '/shield'
                        : '/transfer?intent=deposit&mode=private&from=public&to=private',
                      { replace: true }
                    )
                }
              : undefined
          }
          toItem={item => {
            if ('key' in item) {
              return shieldTokenSelectionItem(item, balancesHidden)
            }
            return {
              key: item.asset.asset.id,
              symbol: formatSymbol(item.asset.metadata.symbol),
              icon: (
                <TokenIcon
                  assetId={item.asset.asset.id}
                  symbol={formatSymbol(item.asset.metadata.symbol)}
                  icon={item.asset.metadata.iconUrl}
                  isNative={item.asset.asset.kind === 'native'}
                  contractAddress={
                    item.asset.asset.kind === 'token' ? item.asset.asset.reference : null
                  }
                  blockchain={resolveChainIconAlias(
                    item.chain.chain.family,
                    item.chain.chain.displayName,
                    item.chain.chain.id
                  )}
                  size={32}
                />
              ),
              subtitle: item.chain.chain.displayName,
              disabledReason:
                withdrawalPicker && BigInt(item.sourceRaw) === 0n ? t('swap.noBalance') : undefined,
              balance: (
                <span className="block truncate text-base tabular-nums">
                  {balancesHidden
                    ? '••••'
                    : `${formatTokenQuantity(
                        formatBaseUnitAmount(item.sourceRaw, item.asset.metadata.decimals)
                      )} ${formatSymbol(item.asset.metadata.symbol)}`}
                  <span className="block truncate text-xs text-muted">
                    {balancesHidden
                      ? '••••'
                      : item.valueUsd !== null
                        ? formatFiatAmount(item.valueUsd)
                        : '—'}
                  </span>
                </span>
              )
            }
          }}
          onSelect={item => {
            const key = 'key' in item ? item.key : item.asset.asset.id
            if (fixedDirection) {
              const row = providerAssetRows.find(candidate => candidate.key === key)
              if (!row) return
              userEditedMove.current = true
              explicitAssetSelection.current = true
              setSelectedAssetId(row.assetId)
              if (row.assetId === zcashAssetId) {
                if (fixedDirection === 'shield') setFrom('public')
                else setTo('public')
              }
              setPreferredReceiveProvider(
                key === zcashAssetId && fixedZcashNativeAvailable
                  ? 'zcash-shield'
                  : 'near-confidential'
              )
              setDestinationAssetId(null)
              setAmount('')
              clearMaximum()
              setShieldError(null)
              setAssetPickerOpen(false)
              return
            }
            if (
              receiveEntry
                ? !receivePickerRows.some(item => item.key === key)
                : !pickerRows.some(row => row.asset.asset.id === key)
            )
              return
            userEditedMove.current = true
            explicitAssetSelection.current = true
            setSelectedAssetId(key)
            if (receiveEntry && key !== zcashAssetId) setReceiveFundingSource('transparent')
            setDestinationAssetId(null)
            setAmount('')
            setShieldError(null)
            clearMaximum()
            setAssetPickerOpen(false)
          }}
          emptyMessage={
            (shieldAssetPicker ? providerAssetRows.length : pickerRows.length) === 0
              ? t('swap.noAssets')
              : t('send.noAssets')
          }
        />
      </TokenSelectorDialog>
      <ChainSelector
        open={canSelectTargetNetwork && networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        options={destinationNetworkOptions}
        selectedId={targetAsset?.chain.chain.id ?? null}
        label={t('send.networksFor', { symbol })}
        onSelect={id => {
          const item = networkAssets.find(option => option.chain.chain.id === id)
          if (!item) return
          userEditedMove.current = true
          if (from === 'shield') {
            setDestinationAssetId(item.asset.asset.id)
          } else if (supportedPair) {
            const differentChain = item.chain.chain.id !== selected?.chain.chain.id
            setDestinationAssetId(differentChain ? item.asset.asset.id : null)
          }
          setShieldError(null)
        }}
      />
      <Dialog
        open={domainPicker !== null}
        onOpenChange={open => {
          if (!open) setDomainPicker(null)
        }}
      >
        <DialogContent
          position="bottom"
          data-wallet-mode={walletMode}
          className="bg-wallet-surface p-4"
        >
          <DialogHeader className="text-left">
            <DialogTitle className="text-sm font-medium leading-[18px]">
              {domainPicker === 'from' ? t('swap.from') : t('swap.to')} · {walletDisplayName} ·{' '}
              {pickerAccountName}
            </DialogTitle>
            <DialogDescription className="sr-only">{t('swap.selectBalance')}</DialogDescription>
          </DialogHeader>
          <div
            aria-label={t('swap.balances', { name: pickerAccountName })}
            className="space-y-2 pb-2"
          >
            {(['public', 'private'] as const)
              .filter(
                domain =>
                  domain !== oppositeDomain && (domain !== 'private' || pickerPrivateNetwork)
              )
              .map(domain => {
                const address =
                  domain === 'private'
                    ? pickerPrivateNetwork?.privateExecutionAddress
                    : receiveZec
                      ? zcashPublicAddress
                      : pickerNetwork?.addresses.find(item => item.preferredForReceive)?.value
                const nativeRaw =
                  receiveZec && domain === 'public'
                    ? getFundingBalance(zcashBalance, 'transparent').available
                    : null
                return (
                  <TransferBalanceOption
                    key={domain}
                    label={t('swap.domainAccount', {
                      domain: domain === 'public' ? t('portfolio.public') : domainLabel(domain)
                    })}
                    ariaLabel={t('swap.selectDomainAccount', {
                      domain: domain === 'public' ? t('portfolio.public') : domainLabel(domain)
                    })}
                    icon={<ExecutionAccountIcon mode={domain === 'private' ? 'private' : 'main'} />}
                    address={address ?? ''}
                    addressFamily={address ? fromAddressFamily : undefined}
                    balance={
                      nativeRaw !== null
                        ? `${formatTokenQuantity(nativeRaw)} ZEC`
                        : pickerBalance(
                            pickerAsset
                              ? getTransferDomainBalanceRaw(pickerAsset.asset, domain)
                              : null
                          )
                    }
                    disabled={
                      !pickerIsActive ||
                      !address ||
                      (receiveZec && (domain === 'private' || !canSpendPublicZec))
                    }
                    selected={pickerIsActive && pickerValue === domain}
                    onSelect={() => domainPicker && selectDomain(domain, domainPicker)}
                  />
                )
              })}
            {receiveEntry && domainPicker === 'from' && receiveZec && canSpendShieldedZec && (
              <TransferBalanceOption
                label={SHIELD_PROVIDERS['zcash-shield'].detailName}
                icon={<ShieldProviderLogo provider="zcash-shield" size={18} />}
                address={zcashReceiveAddress ?? ''}
                addressFamily={zcashReceiveAddress ? fromAddressFamily : undefined}
                balance={`${formatTokenQuantity(getFundingBalance(zcashBalance, 'shielded').available)} ZEC`}
                selected={pickerIsActive && shieldedZecReceive}
                disabled={!pickerIsActive}
                onSelect={() => {
                  if (!pickerIsActive) return
                  setSelectedAssetId(zcashAssetId)
                  setReceiveExternal(false)
                  setReceiveFundingSource('shielded')
                  setPreferredReceiveProvider('near-confidential')
                  setDomainPicker(null)
                }}
              />
            )}
            {receiveEntry && domainPicker === 'from' && (
              <TransferBalanceOption
                label={t('swap.externalTransfer')}
                icon={<Icon icon="lucide:qr-code" width={20} height={20} />}
                selected={externalReceive}
                disabled={!pickerIsActive || (!canLoadShield && !zcashReceiveAddress)}
                onSelect={() => {
                  if (receiveAssetId) setSelectedAssetId(receiveAssetId)
                  setReceiveExternal(true)
                  setReceiveFundingSource('transparent')
                  setDomainPicker(null)
                }}
              />
            )}
            {!receiveEntry && !fixedDirection && (
              <div
                role="group"
                aria-labelledby="transfer-shield-providers"
                className="space-y-2 pt-2"
              >
                <p id="transfer-shield-providers" className="px-1 text-xs font-medium text-muted">
                  {t('swap.shieldProviders')}
                </p>
                <TransferBalanceOption
                  label={SHIELD_PROVIDERS['near-confidential'].name}
                  icon={<ShieldProviderLogo provider="near-confidential" size={18} />}
                  selected={pickerIsActive && pickerValue === 'shield'}
                  disabled={!nearPickerAvailable}
                  balance={
                    pickerBalance(shieldPickerRaw) ??
                    (loadingShieldBalances ? t('swap.updating') : null)
                  }
                  onSelect={() => {
                    if (nearPickerAvailable && domainPicker) selectDomain('shield', domainPicker)
                  }}
                />
                <TransferBalanceOption
                  label={SHIELD_PROVIDERS['zcash-shield'].detailName}
                  icon={<ShieldProviderLogo provider="zcash-shield" size={18} />}
                  disabled
                />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {(receiveEntry || canChooseFixedProvider) && (
        <ShieldProviderDialog
          open={providerPickerOpen}
          onClose={() => setProviderPickerOpen(false)}
          selected={fixedDirection ? fixedProvider : receiveProvider}
          available={fixedDirection ? fixedAvailableProviders : receiveProviders}
          onSelect={provider => {
            if (fixedDirection) {
              if (!fixedAvailableProviders[provider]) return
              setSelectedAssetId(zcashAssetId)
              setPreferredReceiveProvider(provider)
              setAmount('')
              clearMaximum()
              setShieldError(null)
              setProviderPickerOpen(false)
              return
            }
            if (!receiveProviders[provider]) return
            if (receiveAssetId) setSelectedAssetId(receiveAssetId)
            setPreferredReceiveProvider(provider)
            setProviderPickerOpen(false)
          }}
          networks={portfolio?.chains.map(item => item.chain) ?? []}
          tokens={catalogTokens}
        />
      )}
    </div>
  )
}
