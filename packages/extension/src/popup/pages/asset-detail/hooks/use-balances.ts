import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { findAssetPrice } from '@/core/prices'
import { formatExplorerUrl } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import {
  getAssetDetailBalanceFiat,
  getAssetDetailCategories,
  getPublicZcashDetailBalances,
  getZcashPrivacyBalanceDisplay
} from '@/services/portfolio/asset-detail-balance'
import { useAssetMarketHistory } from '@/popup/hooks/useAssetPrices'
import { useBitcoinBalanceCatalog } from '@/popup/hooks/usePortfolioSnapshot'
import { useLendingMarketRate } from '@/popup/hooks/useLendingMarketRate'
import { useZcashFundingLabels } from '@/popup/components/zcash/ZcashFundingBadge'
import { getNetworkExecutionCapabilities } from '@/services/account/account-networks-client'
import {
  canSignChainAction,
  selectNativeZcashActions
} from '@/services/confidential/shield-action-selection'
import { canSwapNativeShieldZec } from '@/services/confidential/shield-swap-zec-sources'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import type { AssetDetailScope } from './use-scope'
import { resolveDetailMode, visibleDetailModes } from '../utils/domain'
import {
  formatAssetDisplay,
  formatDetailAmount,
  isPublicZcashSourceUnavailable,
  marketChangeView,
  resolveDetailDisplayRaw,
  resolvePublicAddress,
  resolvePublicZcashSource,
  resolveZcashFundingSource
} from '../utils/display'

export function useBalances(scope: AssetDetailScope) {
  const [searchParams] = useSearchParams()
  const {
    asset,
    chain,
    visibleModel,
    waitingForNativeZcash,
    confidentialOnlyDetail,
    prices,
    currentNetwork,
    requestedChainEnabled,
    storageV2Account,
    zcash,
    effectiveWalletId,
    effectiveAccountId,
    requestedAccountNetwork,
    bonsaiAddress,
    showIncognito,
    initialDomain,
    evmShieldEligible,
    privateNetwork,
    canUseNearConfidential,
    nearConfidentialZec,
    loadingConfidentialBalance,
    shieldLogin,
    route
  } = scope

  const {
    history: visibleHistory,
    range: historyRange,
    availableRanges: historyRanges,
    status: historyStatus,
    setRange: setHistoryRange,
    retry: retryHistory
  } = useAssetMarketHistory(asset?.asset.id)
  const bitcoinDetail = chain?.chain.family === 'bitcoin'
  const { catalog: bitcoinCatalog, setActiveAddressType } = useBitcoinBalanceCatalog(
    bitcoinDetail ? effectiveWalletId : null,
    bitcoinDetail ? effectiveAccountId : null
  )
  const zcashFundingLabels = useZcashFundingLabels()
  const lendingRate = useLendingMarketRate(
    currentNetwork === 'mainnet' &&
      requestedChainEnabled &&
      storageV2Account &&
      zcash.messageSigning &&
      route.view !== 'info'
      ? asset?.asset.id
      : undefined
  )

  const categories =
    asset && !waitingForNativeZcash
      ? getAssetDetailCategories(
          asset,
          visibleModel,
          Boolean(privateNetwork),
          findAssetPrice(prices, asset.asset.id)?.priceUsd,
          evmShieldEligible
        )
      : null
  const detailModes = visibleDetailModes(showIncognito)
  const detailMode: AssetDomain = resolveDetailMode({
    initialDomain,
    showIncognito,
    confidentialOnly: Boolean(confidentialOnlyDetail),
    availableDomains: categories?.domains ?? null
  })
  const actionDomain: 'public' | 'private' = detailMode === 'private' ? 'private' : 'public'
  const activityFilterDomain: Exclude<AssetDomain, 'all'> | undefined =
    detailMode === 'all' ? undefined : detailMode
  const quote = asset ? findAssetPrice(prices, asset.asset.id) : undefined
  const explorerUrl =
    asset && chain ? formatExplorerUrl(chain.chain.id, asset.asset, 'asset', currentNetwork) : ''
  const zcashKeySource = zcash.keySource
  const zcashFundingSource = resolveZcashFundingSource(zcashKeySource)
  const nativeZcash = selectNativeZcashActions(
    chain?.chain.family === 'zcash' ? chain.chain : undefined,
    zcashKeySource
  )
  const canSend = Boolean(
    chain?.chain.family === 'zcash'
      ? nativeZcash.canSendPublic
      : chain &&
          ['evm', 'bitcoin', 'near'].includes(chain.chain.family) &&
          getNetworkExecutionCapabilities(storageV2Account, chain.chain.id, 'main', currentNetwork)
            .transaction &&
          canSignChainAction(
            chain.chain,
            asset?.asset.kind === 'token' ? 'token-transfer' : 'native-transfer'
          )
  )
  const canReceive = Boolean(
    chain &&
    chain.chain.capabilities.address.status === 'available' &&
    ['zcash', 'evm', 'bitcoin', 'near'].includes(chain.chain.family)
  )
  const canSwap = Boolean(asset && canSend)
  const canSwapPrivate =
    canSwap &&
    scope.moveAndSwapActions.canSwapPrivate &&
    scope.incognito.transactionNetworks.some(entry => entry.chain.id === chain?.chain.id)
  const canSwapNativeZec =
    !confidentialOnlyDetail &&
    chain?.chain.family === 'zcash' &&
    canSwapNativeShieldZec({
      account: storageV2Account,
      network: currentNetwork,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      keySource: zcashKeySource
    })
  const display = useMemo(() => {
    if (!asset) return null
    return formatAssetDisplay(asset.balance, asset.metadata.decimals)
  }, [asset])
  const zcashDisplay = useMemo(() => {
    if (chain?.chain.family !== 'zcash' || !asset) return null
    return getZcashPrivacyBalanceDisplay(asset.balance, asset.metadata.decimals)
  }, [asset, chain?.chain.family])

  const chainAlias = chain
    ? resolveChainIconAlias(chain.chain.family, chain.chain.displayName, chain.chain.id)
    : null
  const isZcashAsset = chain?.chain.family === 'zcash'
  const isTotalDetail = detailMode === 'all'
  const nativeRaw = categories?.raw[detailMode] ?? null
  const displayRaw = resolveDetailDisplayRaw({
    confidentialOnly: Boolean(confidentialOnlyDetail),
    confidentialAvailableRaw: nearConfidentialZec?.availableRaw ?? null,
    isZcashAsset: Boolean(isZcashAsset),
    canUseNearConfidential,
    detailMode,
    nativeRaw
  })
  const detailAmount = asset ? formatDetailAmount(displayRaw, asset.metadata.decimals) : '—'
  const detailBalanceLoading =
    detailMode === 'shield' && displayRaw === null && loadingConfidentialBalance
  const detailFiat = asset
    ? getAssetDetailBalanceFiat(displayRaw, asset.metadata.decimals, quote?.priceUsd)
    : null
  const contractAddress = asset?.asset.kind === 'token' ? asset.asset.reference : null
  const hasPendingBalance = asset ? asset.balance.pendingRaw !== '0' : false
  const {
    change,
    formattedChange,
    direction: changeDirection
  } = marketChangeView(quote?.marketChange?.percent24h)
  const preferredBitcoinAddress =
    bitcoinCatalog?.walletId === effectiveWalletId &&
    bitcoinCatalog.accountId === effectiveAccountId &&
    chain &&
    bitcoinCatalog.chainId === chain.chain.id
      ? bitcoinCatalog.addresses.find(address => !address.change && address.addressIndex === 0)
      : undefined
  const accountNetwork = chain
    ? storageV2Account?.networks.find(network => network.chain.id === chain.chain.id)
    : undefined
  const publicAddress = resolvePublicAddress({
    isZcashAsset: Boolean(isZcashAsset),
    zcashTransparentAddress: (requestedAccountNetwork || undefined)?.addresses.find(
      address => address.scheme === 'zcash-transparent-p2pkh'
    )?.value,
    preferredBitcoinAddress: preferredBitcoinAddress?.value,
    preferredReceiveAddress: accountNetwork?.addresses.find(address => address.preferredForReceive)
      ?.value
  })
  const evmIntentsAddress =
    shieldLogin === 'evm'
      ? storageV2Account?.networks
          .find(network => network.chain.family === 'evm')
          ?.addresses.find(address => address.preferredForReceive)?.value
      : undefined
  const publicZcashBalances = getPublicZcashDetailBalances(
    isZcashAsset && !waitingForNativeZcash ? asset?.balance : undefined,
    asset?.metadata.decimals ?? 0,
    quote?.priceUsd,
    publicAddress,
    requestedAccountNetwork ? bonsaiAddress : undefined
  )
  const showSplitPublicZcashBalances =
    Boolean(isZcashAsset) && requestedChainEnabled && publicZcashBalances.length > 1
  const splitPublicZcashDetail = detailMode === 'public' && showSplitPublicZcashBalances
  const publicSource = resolvePublicZcashSource(searchParams.get('fundingSource'))
  const publicSourceUnavailable = isPublicZcashSourceUnavailable({
    isZcashAsset: Boolean(isZcashAsset),
    balances: publicZcashBalances,
    publicSource,
    keySource: zcashKeySource
  })
  const historyAddress =
    detailMode === 'public'
      ? publicAddress
      : detailMode === 'private'
        ? privateNetwork?.privateExecutionAddress
        : undefined
  const historyUrl =
    historyAddress && chain
      ? formatExplorerUrl(chain.chain.id, historyAddress, 'account', currentNetwork)
      : null

  return {
    visibleHistory,
    historyRange,
    historyRanges,
    historyStatus,
    setHistoryRange,
    retryHistory,
    bitcoinCatalog,
    setActiveAddressType,
    zcashFundingLabels,
    lendingRate,
    categories,
    detailModes,
    detailMode,
    actionDomain,
    activityFilterDomain,
    quote,
    explorerUrl,
    zcashKeySource,
    zcashFundingSource,
    nativeZcash,
    canSend,
    canReceive,
    canSwap,
    canSwapPrivate,
    canSwapNativeZec,
    display,
    zcashDisplay,
    chainAlias,
    isZcashAsset: Boolean(isZcashAsset),
    isTotalDetail,
    displayRaw,
    detailAmount,
    detailBalanceLoading,
    detailFiat,
    contractAddress,
    hasPendingBalance,
    change,
    formattedChange,
    changeDirection,
    preferredBitcoinAddress,
    accountNetwork,
    publicAddress,
    evmIntentsAddress,
    publicZcashBalances,
    showSplitPublicZcashBalances,
    splitPublicZcashDetail,
    publicSource,
    publicSourceUnavailable,
    historyUrl
  }
}

export type AssetDetailBalances = ReturnType<typeof useBalances>
