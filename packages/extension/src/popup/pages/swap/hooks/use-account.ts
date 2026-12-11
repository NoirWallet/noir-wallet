import { useMemo, useState } from 'react'
import { useWalletStore } from '@/store/wallet-store'
import { useZcashSyncReadStatus, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useAccountDataStore } from '@/store/account-data-store'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { getAccountDisplayName } from '@/lib/format'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { nearPrivateSwapExecutionAvailable } from '@/popup/pages/swap/model/near-quote-asset-execution'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import {
  canAuthorizeNearConfidentialShield,
  nearShieldKeyUnsupported
} from '@/popup/pages/shield/model/login'
import {
  hasNativeZecConfidentialSwapRoute,
  resolveShieldNativeZecSwapAvailable
} from '@/popup/pages/shield/model/swap-zec-sources'
import { publishSwapPageFields, readSwapPageState } from '../swap-page-store'
import { useWalletActionExecutionMode } from '../../../hooks/useWalletActionExecutionMode'
import type { BalanceDomain } from '../../../components/account/BalanceDomainTabs'
import type { QuoteDepositExecutionMode } from '@/popup/pages/swap/model/quote-deposit-transfer-client'

type SwapAccountInput = {
  readonly searchParams: URLSearchParams
  readonly locationState: unknown
  readonly shieldSwapSelected: boolean
  readonly requestedSourceAssetId: string | null
  readonly requestedCrossChainSourceMode: string | null
}

export function useSwapAccount(__input: SwapAccountInput) {
  const {
    searchParams,
    locationState,
    shieldSwapSelected,
    requestedSourceAssetId,
    requestedCrossChainSourceMode
  } = __input
  const {
    crossChainSendRequested,
    isPrivateFunding,
    ordinarySwapRequested,
    privateBalanceTransferRequested,
    privateTransferRequested,
    publicPrivacySendRequested
  } = readSwapPageState()
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const syncState = useAccountDataStore(state =>
    currentWalletId ? state.getWalletSyncState(currentNetwork, currentWalletId) : null
  )
  const legacyHardwareWallet = useWalletStore(state =>
    isZcashHardwareKeySource(state.getCurrentWallet()?.keySource)
  )
  const {
    activeAccount: storageV2Account,
    loading: accountNetworksLoading,
    error: accountNetworksError,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()
  const enabledSwapChains = useMemo(
    () => storageV2Account?.networks.map(network => network.chain),
    [storageV2Account]
  )
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const accountDisplayName =
    storageV2Account?.accountDisplayName ??
    (currentWalletId && currentAccount
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : undefined)
  const accountNetworksReady =
    !accountNetworksLoading &&
    !accountNetworksError &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account?.accountId === effectiveAccountId
  const hasManagedZcashDestination = Boolean(
    currentAccount?.addresses.shielded &&
    currentAccount.addresses.transparent &&
    currentWalletId === storageV2Account?.walletId &&
    currentAccountId === storageV2Account.accountId &&
    storageV2Account.networks.some(network => network.chain.family === 'zcash')
  )
  const isHardwareWallet =
    storageV2Account?.walletSource.kind === 'hardware' || legacyHardwareWallet
  const isLedgerWallet =
    storageV2Account?.walletSource.kind === 'hardware' &&
    storageV2Account.walletSource.hardware.vendor === 'ledger'
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const walletSourcesScope =
    effectiveWalletId && effectiveAccountId
      ? `${currentNetwork}:${effectiveWalletId}:${effectiveAccountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolioSnapshot = useWalletAssets(effectiveWalletId, effectiveAccountId)
  const { prices: cachedAssetPrices } = portfolioSnapshot
  const storeBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const nearAccountNetwork = storageV2Account?.networks.find(
    network => network.chain.family === 'near'
  )
  const nearPrivateExecutionSupported = nearPrivateSwapExecutionAvailable({
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    walletSource:
      storageV2Account?.walletSource.kind === 'hardware'
        ? { kind: 'hardware' }
        : storageV2Account?.walletSource.kind === 'private-key'
          ? {
              kind: 'private-key',
              chainFamily: storageV2Account.walletSource.chainFamily,
              accountIndex: storageV2Account.accountIndex
            }
          : storageV2Account?.walletSource,
    privateExecutionAddress: nearAccountNetwork?.privateExecutionAddress,
    mainAddresses: nearAccountNetwork?.addresses.map(address => address.value)
  })
  const privateExecutionSupported =
    nearPrivateExecutionSupported ||
    Boolean(
      supportsEvmPrivateExecution(storageV2Account?.walletSource) &&
      storageV2Account?.networks.some(
        network => network.chain.family === 'evm' && network.privateExecutionAddress
      )
    )
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const nearKeyUnsupported = nearShieldKeyUnsupported(storageV2Account, nearMessageKey)
  const confidentialShieldAvailable = canAuthorizeNearConfidentialShield(
    storageV2Account,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const nativeZecConfidentialAvailable = hasNativeZecConfidentialSwapRoute(
    storageV2Account,
    currentNetwork,
    __ENABLED_CHAIN_FEATURE_FLAGS__
  )
  const nativeZecShieldAvailable = resolveShieldNativeZecSwapAvailable({
    network: currentNetwork,
    portfolio: null,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    zcashAccountEnabled: Boolean(
      storageV2Account?.networks.some(network => network.chain.family === 'zcash')
    )
  })
  const hardwareVendor =
    storageV2Account?.walletSource.kind === 'hardware'
      ? storageV2Account.walletSource.hardware.vendor
      : undefined
  const zcashKeySource =
    hardwareVendor && isZcashHardwareKeySource(hardwareVendor)
      ? hardwareVendor
      : currentWallet?.keySource
  const availableBalanceDomains: BalanceDomain[] = [
    'public',
    ...(privateExecutionSupported ? (['private'] as const) : []),
    ...(confidentialShieldAvailable ||
    nearKeyUnsupported ||
    (nativeZecShieldAvailable && nativeZecConfidentialAvailable)
      ? (['shield'] as const)
      : [])
  ]
  const walletActionMode = useWalletActionExecutionMode(
    privateExecutionSupported,
    effectiveWalletId,
    effectiveAccountId
  )
  const [sourceModeSelection, setSourceModeSelection] = useState<{
    readonly scope: string
    readonly mode: QuoteDepositExecutionMode
  } | null>(null)
  const requestedBalanceDomain = searchParams.get('balanceDomain')
  const requestedSwapMode: QuoteDepositExecutionMode | null =
    requestedBalanceDomain === 'private'
      ? 'private'
      : requestedBalanceDomain === 'public'
        ? 'main'
        : requestedCrossChainSourceMode === 'main' || requestedCrossChainSourceMode === 'private'
          ? requestedCrossChainSourceMode
          : null
  const routeSourceMode =
    !privateTransferRequested &&
    !isPrivateFunding &&
    (requestedSourceAssetId || searchParams.has('balanceDomain')) &&
    requestedSwapMode &&
    searchParams.get('sourceWalletId') === effectiveWalletId &&
    searchParams.get('sourceAccountId') === effectiveAccountId
      ? requestedSwapMode
      : null
  const requestedSourceMode =
    publicPrivacySendRequested || crossChainSendRequested
      ? 'main'
      : sourceModeSelection?.scope === walletSourcesScope
        ? sourceModeSelection.mode
        : (routeSourceMode ?? walletActionMode.mode)
  const sourceMode: QuoteDepositExecutionMode =
    requestedSourceMode === 'private' && !privateExecutionSupported ? 'main' : requestedSourceMode
  const committedBalanceDomain: BalanceDomain = shieldSwapSelected
    ? 'shield'
    : sourceMode === 'private'
      ? 'private'
      : 'public'
  const requestedActivityDomain = (locationState as { activityDomain?: unknown } | null)
    ?.activityDomain
  const transferActivityDomain =
    privateBalanceTransferRequested &&
    (requestedActivityDomain === 'public' || requestedActivityDomain === 'private')
      ? requestedActivityDomain
      : privateTransferRequested && !publicPrivacySendRequested
        ? 'private'
        : 'public'
  const activityDomain = ordinarySwapRequested ? committedBalanceDomain : transferActivityDomain
  const sourceModeReady =
    !walletActionMode.loading ||
    publicPrivacySendRequested ||
    crossChainSendRequested ||
    sourceModeSelection?.scope === walletSourcesScope ||
    routeSourceMode !== null

  publishSwapPageFields(
    {
      currentNetwork,
      effectiveAccountId,
      effectiveWalletId,
      isHardwareWallet,
      isLedgerWallet,
      walletSourcesScope
    },
    [
      'currentNetwork',
      'effectiveAccountId',
      'effectiveWalletId',
      'isHardwareWallet',
      'isLedgerWallet',
      'walletSourcesScope'
    ]
  )

  return {
    currentAccount,
    currentWallet,
    currentWalletId,
    currentAccountId,
    syncReadStatus,
    syncState,
    storageV2Account,
    accountNetworksLoading,
    accountNetworksError,
    refreshAccountNetworks,
    enabledSwapChains,
    effectiveAccount,
    accountDisplayName,
    accountNetworksReady,
    hasManagedZcashDestination,
    chainEndpointRuntimeKey,
    portfolioSnapshot,
    cachedAssetPrices,
    storeBalance,
    privateExecutionSupported,
    confidentialShieldAvailable,
    nearKeyUnsupported,
    nativeZecConfidentialAvailable,
    nativeZecShieldAvailable,
    zcashKeySource,
    availableBalanceDomains,
    walletActionMode,
    setSourceModeSelection,
    sourceMode,
    committedBalanceDomain,
    activityDomain,
    sourceModeReady
  }
}
