import type { SwapSessionBindings } from '../types'
import {
  publishSwapPageFields,
  readSwapPageState,
  setSwapPageState,
  useSwapPageStore
} from '../swap-page-store'
import { useState, useRef, useMemo, useEffect } from 'react'
import {
  getCrossChainSendWalletAssetId,
  getCrossChainSendDestinationCandidates
} from '@/popup/services/cross-chain-send-assets'
import { rheaSwapClient } from '@/popup/pages/swap/client/rhea-swap-client'
import { getRheaSwapErrorMessage } from '@/popup/pages/swap/client/rhea/errors'
import { readEvmSendDestinationSupport } from '@/popup/services/evm-send-catalog'
import { swapTokenCatalogClient } from '@/popup/pages/swap/client/token-catalog-client'
import { logger } from '@/lib/logger'
import { resolveManagedNearIntentsCatalog } from '@/services/clients/near-intents/asset-manager-client'
import {
  listShieldFundingAssets,
  shieldPortfolioBalances
} from '@/popup/pages/shield/model/transfer'
import { confidentialDestinationFormToken } from '@/popup/pages/swap/model/page-model'
import { mergeTokenCatalogs } from '@/popup/pages/swap/model/catalog-loading'
import { isZecToken } from '../utils/helper'
import {
  buildShieldSwapFundingCatalog,
  EMPTY_SHIELD_SWAP_FUNDING_CATALOG
} from '@/popup/pages/shield/model/swap-zec-sources'
import { resolveRheaSwapCanonicalAssetId } from '@/services/swap/providers/rhea/asset-identity'
import { findAssetPrice } from '@/core/prices'
import type { AdditionalReceiveTargetsView } from '@/popup/services/receive-targets-client'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'

export function useSwapCatalogs(__input: SwapSessionBindings) {
  const {
    storageV2Account,
    portfolioSnapshot,
    requestedSourceAssetId,
    CROSS_CHAIN_SEND_CAPABILITIES,
    requestedDestinationAssetId,
    requestedSendDestinationChainId,
    privateExecutionSupported,
    walletActionMode,
    searchParams,
    requestedCrossChainSourceMode,
    shieldSwapSelected,
    confidentialShieldSwapActive,
    shieldPickerReady,
    cachedAssetPrices,
    currentWallet
  } = __input
  const {
    crossChainSendRequested,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    shieldNativeZecSwap,
    swap,
    walletSourcesScope
  } = readSwapPageState()
  const [useCustomRecipient, setUseCustomRecipient] = useState(crossChainSendRequested)
  const restoredRecipientAssetId = useRef<string | null>(null)
  const [zecRecipientSelection, setZecRecipientSelection] = useState<{
    scope: string | null
    address: string
  }>({ scope: walletSourcesScope, address: '' })
  const [receiveTargetsSnapshot, setReceiveTargetsSnapshot] = useState<{
    scope: string | null
    value: AdditionalReceiveTargetsView | null
  }>(() => ({
    scope: walletSourcesScope,
    value: null
  }))
  const portfolio = portfolioSnapshot.model
  const receiveTargets =
    receiveTargetsSnapshot.scope === walletSourcesScope ? receiveTargetsSnapshot.value : null
  const sendSourceAssetId =
    crossChainSendRequested && requestedSourceAssetId
      ? requestedSourceAssetId
      : swap.tokenIn
        ? getCrossChainSendWalletAssetId(swap.tokenIn)
        : null
  const sendDestinationCandidates = useMemo(
    () =>
      crossChainSendRequested && sendSourceAssetId && storageV2Account
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: sendSourceAssetId.split('/')[0],
            chains: storageV2Account.networks,
            enabledChainIds: storageV2Account?.networks.map(network => network.chain.id) ?? [],
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : [],
    [crossChainSendRequested, sendSourceAssetId, storageV2Account]
  )
  const sendDestinationSelectionScope = JSON.stringify([
    walletSourcesScope,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedSendDestinationChainId
  ])
  const [sendSupportRevision, refreshSendSupport] = useState(0)
  const sendSupportCacheKey = JSON.stringify([
    crossChainSendRequested,
    walletSourcesScope,
    swap.tokenIn?.tokenListChainId,
    sendDestinationCandidates.map(item => item.descriptor.tokenListChainId)
  ])
  useEffect(() => {
    const [enabled, , sourceChainId, destinationChainIds] = JSON.parse(sendSupportCacheKey) as [
      boolean,
      string | null,
      number | null,
      number[]
    ]
    if (!enabled || sourceChainId === null) return
    let cancelled = false
    void Promise.allSettled([
      rheaSwapClient.listTokens({ direction: 'from', tokenListChainIds: [sourceChainId] }),
      ...(destinationChainIds.length > 0
        ? [
            rheaSwapClient.listTokens({
              direction: 'cross-chain-to',
              tokenListChainIds: destinationChainIds
            })
          ]
        : [])
    ]).then(() => {
      if (!cancelled) refreshSendSupport(revision => revision + 1)
    })
    return () => {
      cancelled = true
    }
  }, [sendSupportCacheKey])
  const sendDestinationSupport = useMemo(
    () =>
      new Map(
        sendDestinationCandidates.map(item => [
          item.chain.chain.id,
          readEvmSendDestinationSupport({
            sourceAssetId: sendSourceAssetId,
            sourceToken: swap.tokenIn,
            destinationChainId: item.chain.chain.id,
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES
          })
        ])
      ),
    [sendDestinationCandidates, sendSourceAssetId, swap.tokenIn, sendSupportRevision]
  )
  const [sendDestinationSelection, setSendDestinationSelection] = useState<{
    scope: string
    chainId: string
  } | null>(null)
  const selectedSendDestinationChainId =
    sendDestinationSelection?.scope === sendDestinationSelectionScope
      ? sendDestinationSelection.chainId
      : (requestedSendDestinationChainId ?? requestedDestinationAssetId?.split('/')[0] ?? null)
  const selectedSendDestination = sendDestinationCandidates.find(
    item => item.chain.chain.id === selectedSendDestinationChainId
  )
  const sendDestinationCatalogKey = JSON.stringify([
    walletSourcesScope,
    swap.tokenIn?.assetId,
    selectedSendDestinationChainId
  ])
  const [sendDestinationCatalogRevision, setSendDestinationCatalogRevision] = useState(0)
  const [sendDestinationCatalog, setSendDestinationCatalog] = useState<{
    key: string
    revision: number
    tokens: readonly RheaSwapToken[]
    failedChainIds: readonly number[]
    error: string | null
  } | null>(null)
  useEffect(() => {
    if (!crossChainSendRequested || !selectedSendDestination) return
    let cancelled = false
    void rheaSwapClient
      .listTokens(
        {
          direction: 'cross-chain-to',
          tokenListChainIds: [selectedSendDestination.descriptor.tokenListChainId]
        },
        { refresh: sendDestinationCatalogRevision > 0 }
      )
      .then(catalog => {
        if (!cancelled)
          setSendDestinationCatalog({
            key: sendDestinationCatalogKey,
            revision: sendDestinationCatalogRevision,
            tokens: catalog.tokens,
            failedChainIds: catalog.failedChainIds,
            error: null
          })
      })
      .catch(error => {
        if (!cancelled)
          setSendDestinationCatalog({
            key: sendDestinationCatalogKey,
            revision: sendDestinationCatalogRevision,
            tokens: [],
            failedChainIds: [selectedSendDestination.descriptor.tokenListChainId],
            error: getRheaSwapErrorMessage(error)
          })
      })
    return () => {
      cancelled = true
    }
  }, [crossChainSendRequested, sendDestinationCatalogKey, sendDestinationCatalogRevision])
  const privateCatalogRequested =
    privateExecutionSupported &&
    (walletActionMode.mode === 'private' ||
      searchParams.get('balanceDomain') === 'private' ||
      requestedCrossChainSourceMode === 'private')
  const nativeNearIntentsCatalog = useSwapPageStore(state => state.nativeNearIntentsCatalog) ?? []
  const setNativeNearIntentsCatalog = (tokens: readonly NearIntentsToken[]) =>
    setSwapPageState({ nativeNearIntentsCatalog: tokens })
  // Public native ZEC swaps also compare a direct Near Intents quote.
  const nativeNearIntentsCatalogScope =
    shieldSwapSelected ||
    (swap?.isZecSource && currentNetwork === 'mainnet' && !crossChainSendRequested)
      ? `${effectiveWalletId}:${effectiveAccountId}`
      : null
  const [settledNativeNearIntentsCatalogScope, setSettledNativeNearIntentsCatalogScope] = useState<
    string | null
  >(null)
  const nativeNearIntentsCatalogSettled =
    nativeNearIntentsCatalogScope !== null &&
    nativeNearIntentsCatalogScope === settledNativeNearIntentsCatalogScope
  useEffect(() => {
    if (nativeNearIntentsCatalogScope === null) {
      setSettledNativeNearIntentsCatalogScope(null)
      setNativeNearIntentsCatalog([])
      return
    }
    let active = true
    let refreshed = false
    void swapTokenCatalogClient
      .readCached()
      .then(tokens => {
        if (active && !refreshed && tokens.length > 0) setNativeNearIntentsCatalog(tokens)
      })
      .catch(() => {})
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        refreshed = true
        if (active) setNativeNearIntentsCatalog(tokens)
      })
      .catch(error => {
        if (active) {
          logger.warn(
            '[Swap] Intents token catalog failed',
            effectiveWalletId ?? undefined,
            effectiveAccountId ?? undefined,
            error
          )
        }
      })
      .finally(() => {
        if (active) setSettledNativeNearIntentsCatalogScope(nativeNearIntentsCatalogScope)
      })
    return () => {
      active = false
    }
  }, [nativeNearIntentsCatalogScope, effectiveWalletId, effectiveAccountId])
  const nativeNearIntentsManagedAssets = useMemo(
    () => resolveManagedNearIntentsCatalog(nativeNearIntentsCatalog),
    [nativeNearIntentsCatalog]
  )
  const nativeConfidentialDestinations = useMemo(
    () =>
      shieldNativeZecSwap
        ? listShieldFundingAssets(
            portfolio,
            nativeNearIntentsManagedAssets,
            nativeNearIntentsCatalog,
            currentNetwork,
            { confidentialDestination: true }
          )
        : [],
    [
      shieldNativeZecSwap,
      portfolio,
      nativeNearIntentsManagedAssets,
      nativeNearIntentsCatalog,
      currentNetwork
    ]
  )
  const nativeConfidentialDestinationTokens = useMemo(() => {
    const catalog = new Map(nativeNearIntentsCatalog.map(token => [token.assetId, token]))
    return nativeConfidentialDestinations.flatMap(asset => {
      const token = catalog.get(asset.managed.protocolAssetId)
      const formToken = token ? confidentialDestinationFormToken(asset, token) : null
      return formToken ? [formToken] : []
    })
  }, [nativeConfidentialDestinations, nativeNearIntentsCatalog])
  const shieldCatalogTokens = useMemo(
    () =>
      shieldSwapSelected
        ? nativeNearIntentsCatalog
        : mergeTokenCatalogs(
            privateCatalogRequested ? swap.sourceTokens : swap.sourceTokens.filter(isZecToken),
            privateCatalogRequested
              ? swap.crossChainDestinationTokens
              : swap.crossChainDestinationTokens.filter(isZecToken)
          ),
    [
      shieldSwapSelected,
      nativeNearIntentsCatalog,
      privateCatalogRequested,
      swap.sourceTokens,
      swap.crossChainDestinationTokens
    ]
  )
  const shieldManagedAssets = useMemo(
    () =>
      privateCatalogRequested || shieldPickerReady
        ? resolveManagedNearIntentsCatalog(shieldCatalogTokens)
        : [],
    [privateCatalogRequested, shieldPickerReady, shieldCatalogTokens]
  )
  const managedAssetsByChainAndProtocolId = useMemo(
    () =>
      new Map(
        shieldManagedAssets.map(asset => [`${asset.chainId}:${asset.protocolAssetId}`, asset])
      ),
    [shieldManagedAssets]
  )
  const shieldZecSourceOptions = useMemo(
    () =>
      confidentialShieldSwapActive
        ? EMPTY_SHIELD_SWAP_FUNDING_CATALOG.zecSourceOptions
        : buildShieldSwapFundingCatalog({
            portfolio,
            managedAssets: shieldPickerReady ? shieldManagedAssets : [],
            tokens: shieldPickerReady
              ? shieldCatalogTokens
              : shieldCatalogTokens.filter(isZecToken),
            network: currentNetwork,
            balances: shieldPortfolioBalances(portfolio),
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
            zcashAccountEnabled: Boolean(
              storageV2Account?.networks.some(network => network.chain.family === 'zcash')
            ),
            keySource: currentWallet?.keySource
          }).zecSourceOptions,
    [
      confidentialShieldSwapActive,
      shieldPickerReady,
      shieldManagedAssets,
      shieldCatalogTokens,
      currentNetwork,
      portfolio,
      storageV2Account?.networks,
      currentWallet?.keySource
    ]
  )
  const nativeZecAssetId = resolveRheaSwapCanonicalAssetId(ZEC_ZCASH_ASSET, currentNetwork)
  const walletZecPrice = nativeZecAssetId
    ? findAssetPrice(cachedAssetPrices, nativeZecAssetId)?.priceUsd
    : undefined

  publishSwapPageFields(
    {
      nativeConfidentialDestinations,
      nativeNearIntentsManagedAssets,
      portfolio
    },
    ['nativeConfidentialDestinations', 'nativeNearIntentsManagedAssets', 'portfolio']
  )

  return {
    useCustomRecipient,
    setUseCustomRecipient,
    restoredRecipientAssetId,
    zecRecipientSelection,
    setZecRecipientSelection,
    receiveTargetsSnapshot,
    setReceiveTargetsSnapshot,
    receiveTargets,
    sendSourceAssetId,
    sendDestinationCandidates,
    sendDestinationSelectionScope,
    sendDestinationSupport,
    sendDestinationSelection,
    setSendDestinationSelection,
    selectedSendDestinationChainId,
    selectedSendDestination,
    sendDestinationCatalogKey,
    sendDestinationCatalogRevision,
    setSendDestinationCatalogRevision,
    sendDestinationCatalog,
    nativeNearIntentsCatalogSettled,
    nativeConfidentialDestinationTokens,
    shieldCatalogTokens,
    managedAssetsByChainAndProtocolId,
    shieldZecSourceOptions,
    walletZecPrice
  }
}
