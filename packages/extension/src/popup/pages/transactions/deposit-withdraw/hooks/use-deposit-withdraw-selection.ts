import type { DepositWithdrawCatalog } from './use-deposit-withdraw-catalog'
import type { DepositWithdrawSession } from './use-deposit-withdraw-session'
import type { ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { NEAR_NATIVE_WALLET_ASSET_ID } from '@/services/clients/near-intents/assets'
import type {
  PrivateBalanceTransferDirection,
  TransferDomain
} from '@/popup/services/private-balance-transfer'
import type { ShieldTransferPreference } from '@/popup/pages/shield/model/transfer-preference'
import type { TransferAsset, TransferPickerRow } from '../types'
import {
  buildShieldTransferRequest,
  isClusterTransferRoute,
  isShieldTransferRoute,
  listNearShieldPickerAssets,
  listShieldFundingAssets,
  listShieldMoveDestinations,
  resolveShieldManagedAsset,
  shieldFundingSources,
  shieldPortfolioBalances
} from '@/popup/pages/shield/model/transfer'
import { canFundNativeZecConfidential } from '@/popup/pages/shield/model/swap-zec-sources'
import { findAssetPrice } from '@/core/prices'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSymbol, formatWalletNameAtIndex, getAccountDisplayName } from '@/lib/format'
import { formatTransferPickerBalance } from '../utils/deposit-withdraw-view-model'
import { getNearConfidentialAvailableForAsset } from '@/services/shield/providers/near-confidential/balances'
import {
  getConfidentialZcashTransferRecipients,
  resolveZcashSelfTransfer
} from '@/popup/services/zcash-self-transfer'
import { getEvmTokenFeeBalanceError } from '@/popup/services/evm-send-validation'
import type { FundingSource } from '@/types'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import {
  getNearMoveChainIds,
  getTransferDomainBalanceRaw,
  incognitoAddressFamilyLabel,
  resolvePrivateBalanceTransferAmount,
  resolvePrivateBalanceTransferSource,
  selectDefaultTransferAssetId
} from '@/popup/services/private-balance-transfer'
import { getShieldableTransparentBalance } from '@/core/zcash/shielding'
import { getZcashChainId } from '@/core/chains/registry'
import {
  listBalanceTransferAssetPickerRows,
  listPrivateTransferDestinationAssets
} from '@/popup/services/balance-transfer-asset-picker'
import {
  listExternalShieldReceiveAssets,
  resolveShieldReceiveProvider
} from '@/popup/pages/shield/model/deposit-route'
import {
  nearDirectQuoteAsset,
  nearIncognitoWalletSource,
  nearWrappedClusterAsset,
  resolveNearIncognitoMove
} from '@/core/chains/near/near-incognito-move'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { resolvePortfolioTransferAvailability } from '@/popup/services/transfer-availability'
import { resolveTransferMaximum } from '@/popup/services/transfer-maximum'
import { selectShieldFundsAsset } from '@/popup/pages/shield/model/funds-route'
import { selectShieldTransferAssetId } from '@/popup/pages/shield/model/transfer-preference'
import { toWalletEvmQuoteToken } from '@/popup/services/token-address-discovery'
import { useEffect, useMemo, useState } from 'react'

export function useDepositWithdrawSelection(
  session: DepositWithdrawSession,
  catalogState: DepositWithdrawCatalog
) {
  const {
    from,
    to,
    shieldChainIds,
    privateChainIds,
    activeAccount,
    currentNetwork,
    shieldBalances,
    portfolio,
    managedAssets,
    catalogTokens,
    shieldEntry,
    intent,
    fixedDirection,
    preferenceKey,
    effective,
    preferenceReady,
    catalogReady,
    portfolioSettled,
    usesConfidentialBalances,
    rememberedMove,
    shieldConnection,
    preferenceAppliedScope,
    scopeKey,
    draftScope,
    userEditedMove,
    launchHasDraft,
    fixedSide,
    routeFrom,
    routeTo,
    launchDraft,
    routeAssetId,
    setFrom,
    setTo,
    setSelectedAssetId,
    setDestinationAssetId,
    setPreferenceAppliedScope,
    currentWallet,
    currentAccountId,
    zcashBalance,
    receiveEntry,
    canLoadShield,
    receiveFundingSource,
    preferredReceiveProvider,
    selectedAssetId,
    receiveExternal,
    endpointRuntimeKey,
    setEvmMoveFee,
    initialDraft,
    moveAssetHint,
    assetPrices,
    loadState,
    method,
    destinationAssetId,
    slippageBps,
    maxSelected,
    amount,
    setAmount,
    pickerAccountId,
    setReceiveExternal,
    setReceiveFundingSource,
    setMethod,
    setMaxSelected,
    setDomainPicker,
    setPickerAccountId,
    accountDisplayNames,
    wallets,
    catalog,
    domainPicker,
    balancesHidden
  } = { ...session, ...catalogState }
  const eligibleChainIds =
    isShieldTransferRoute(from, to) && from !== 'private' && to !== 'private'
      ? shieldChainIds
      : privateChainIds
  const nearMoveChainIds = useMemo(
    () =>
      getNearMoveChainIds({
        account: activeAccount,
        mainnet: currentNetwork === 'mainnet',
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      }),
    [activeAccount, currentNetwork]
  )
  const moveChainIds = useMemo(
    () => [...new Set([...eligibleChainIds, ...privateChainIds, ...nearMoveChainIds])],
    [eligibleChainIds, privateChainIds, nearMoveChainIds]
  )
  const currentShieldBalances = useMemo(
    () => shieldBalances ?? shieldPortfolioBalances(portfolio),
    [shieldBalances, portfolio]
  )
  const shieldAssets = useMemo(
    () => listShieldFundingAssets(portfolio, managedAssets, catalogTokens, currentNetwork),
    [portfolio, managedAssets, catalogTokens, currentNetwork]
  )
  const assets = useMemo<TransferAsset[]>(() => {
    if (!portfolio) return []
    const chains = new Map(portfolio.chains.map(chain => [chain.chain.id, chain]))
    const publicAssets = portfolio.assets.flatMap(asset => {
      const chain = chains.get(asset.asset.chainId)
      const evm =
        chain?.chain.family === 'evm' &&
        eligibleChainIds.includes(chain.chain.id) &&
        chain.chain.capabilities.transaction.status === 'available'
      const near =
        chain?.chain.family === 'near' &&
        nearMoveChainIds.includes(chain.chain.id) &&
        chain.chain.capabilities.transaction.status === 'available'
      return evm || near ? [{ asset, chain }] : []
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
        .map(({ asset, chain }) => ({ asset, chain }))
    ]
  }, [
    portfolio,
    currentShieldBalances,
    shieldAssets,
    eligibleChainIds,
    nearMoveChainIds,
    moveChainIds,
    shieldEntry,
    intent,
    fixedDirection,
    currentNetwork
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
  const fixedZcashSource: FundingSource = fixedDirection === 'unshield' ? 'shielded' : 'transparent'
  const fixedZcashSelfTransfer = fixedDirection
    ? resolveZcashSelfTransfer(currentZcashAccount?.addresses, fixedZcashSource, currentNetwork)
    : null
  const fixedZcashNativeAvailable = Boolean(
    fixedZcashSelfTransfer &&
    !getFundingSourceUnavailableReason(currentWallet?.keySource, fixedZcashSource)
  )
  const fixedZcashAvailable =
    fixedDirection === 'unshield'
      ? getFundingBalance(zcashBalance, 'shielded').available
      : getShieldableTransparentBalance(zcashBalance)
  const fixedNearZecAsset =
    fixedDirection === 'unshield' && zcashPublicAddress
      ? shieldAssets.find(item => item.asset.asset.id === zcashAssetId)
      : undefined
  const fixedNearZecRaw =
    fixedNearZecAsset && currentShieldBalances
      ? getNearConfidentialAvailableForAsset(
          currentShieldBalances,
          fixedNearZecAsset.managed.protocolAssetId
        )
      : null
  const canSpendPublicZec = Boolean(
    zcashPublicAddress &&
    !getFundingSourceUnavailableReason(currentWallet?.keySource, 'transparent')
  )
  const supportsConfidentialZec =
    (receiveEntry || fixedDirection === 'shield') &&
    canLoadShield &&
    Boolean(zcashPublicAddress) &&
    canFundNativeZecConfidential({
      account: activeAccount,
      network: currentNetwork,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      keySource: currentWallet?.keySource,
      fundingSource: fixedDirection === 'shield' ? fixedZcashSource : receiveFundingSource
    })
  const canSpendShieldedZec = Boolean(
    zcashReceiveAddress &&
    supportsConfidentialZec &&
    !getFundingSourceUnavailableReason(currentWallet?.keySource, 'shielded')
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
  const { assetId: fixedAssetId, provider: fixedProvider } = selectShieldFundsAsset({
    direction: fixedDirection,
    selectedAssetId,
    defaultAssetId,
    zcashAssetId,
    preferredProvider: preferredReceiveProvider,
    nativeAvailable: fixedZcashNativeAvailable,
    nativeFunded: Number(fixedZcashAvailable) > 0,
    confidentialZecFunded: BigInt(fixedNearZecRaw ?? '0') > 0n
  })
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
        ? listExternalShieldReceiveAssets(currentNetwork, catalogTokens, activeAccount.networks)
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
  const requestedAssetUnavailable = Boolean(
    portfolioSettled &&
    portfolio &&
    activeAccount &&
    selectedAssetId &&
    (!requestedChain ||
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
  const groupedAssetPicker = !receiveEntry && Boolean(fixedDirection || intent)
  const getTokenPickerBalance = (item: TransferPickerRow) => ({
    availableRaw: item.sourceRaw,
    symbol: item.asset.metadata.symbol,
    decimals: item.asset.metadata.decimals,
    isNative: item.asset.asset.kind === 'native',
    priceUsd: findAssetPrice(assetPrices, item.asset.asset.id)?.priceUsd
  })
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
  const privateAddress = accountNetwork?.privateExecutionAddress ?? ''
  const fixedNearZecWithdraw = Boolean(
    fixedNearZecAsset && fixedZec && fixedProvider === 'near-confidential'
  )
  const eligible = Boolean(
    selected &&
    (moveChainIds.includes(selected.chain.chain.id) || (fixedNearZecWithdraw && canLoadShield))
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
  const supportedPair =
    (from === 'public' && to === 'private') || (from === 'private' && to === 'public')
  const nearPublicPrivate = Boolean(
    selected?.chain.chain.family === 'near' &&
    nearMoveChainIds.includes(selected.chain.chain.id) &&
    supportedPair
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
        walletSource: activeAccount
          ? nearIncognitoWalletSource({
              kind: activeAccount.walletSource.kind,
              chainFamily:
                activeAccount.walletSource.kind === 'private-key'
                  ? activeAccount.walletSource.chainFamily
                  : undefined,
              accountIndex: activeAccount.accountIndex
            })
          : null
      })
    : null
  const source =
    selected?.chain.chain.family === 'evm'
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
        : null
  const shieldPair =
    !externalReceive &&
    isShieldTransferRoute(from, to) &&
    (selected?.chain.chain.family === 'evm' ||
      fixedNearZecWithdraw ||
      (selected?.chain.chain.family === 'near' &&
        nearMoveChainIds.includes(selected.chain.chain.id) &&
        (selected.asset.asset.id === NEAR_NATIVE_WALLET_ASSET_ID ||
          resolveShieldManagedAsset(
            selected.asset,
            managedAssets,
            catalogTokens,
            currentNetwork
          ) !== null)))
  const privateTransferOptions = useMemo(
    () =>
      supportedPair && selected
        ? listPrivateTransferDestinationAssets({
            source: selected,
            assets,
            catalogAssets: shieldAssets,
            eligibleChainIds
          })
        : [],
    [supportedPair, selected, assets, shieldAssets, eligibleChainIds]
  )
  const privateTransferDestination = supportedPair
    ? destinationAssetId
      ? (privateTransferOptions.find(item => item.asset.asset.id === destinationAssetId) ?? null)
      : selected
    : null
  const crossChainPrivateTransfer = supportedPair && destinationAssetId !== null
  const clusterPair =
    !crossChainPrivateTransfer &&
    isClusterTransferRoute(from, to) &&
    (selected?.chain.chain.family === 'evm' || nearPublicPrivate)
  const clusterSelected = method === 'cluster' && clusterPair
  const fundingRoute = Boolean(shieldPair || clusterSelected)
  const fundingReady =
    !shieldPair || (from === 'shield' ? shieldConnection === 'connected' : canLoadShield)
  const managedAsset = useMemo(
    () =>
      fixedNearZecWithdraw
        ? (fixedNearZecAsset?.managed ?? null)
        : selected
          ? (resolveShieldManagedAsset(
              selected.asset,
              managedAssets,
              catalogTokens,
              currentNetwork
            ) ??
            (nearPublicPrivate && !receiveEntry
              ? nearWrappedClusterAsset(
                  {
                    id: selected.asset.asset.id,
                    chainId: selected.asset.asset.chainId,
                    decimals: selected.asset.metadata.decimals
                  },
                  catalogTokens
                )
              : null))
          : null,
    [
      fixedNearZecWithdraw,
      fixedNearZecAsset,
      selected?.asset,
      managedAssets,
      catalogTokens,
      currentNetwork,
      nearPublicPrivate,
      receiveEntry
    ]
  )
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
    const options = shieldAssets.filter(item =>
      activeAccount?.networks.some(
        network =>
          network.chain.id === item.chain.chain.id &&
          network.addresses.some(address => address.preferredForReceive) &&
          (to === 'public' || Boolean(network.privateExecutionAddress))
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
    eligibleChainIds,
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
            getNearConfidentialAvailableForAsset(
              currentShieldBalances,
              managedAsset.protocolAssetId
            ) ?? '0'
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
  const targetNetwork = activeAccount?.networks.find(
    item => item.chain.id === targetAsset?.chain.chain.id
  )
  const targetAddress = fixedNearZecWithdraw
    ? (zcashPublicAddress ?? '')
    : to === 'private'
      ? (targetNetwork?.privateExecutionAddress ?? '')
      : (targetNetwork?.addresses.find(address => address.preferredForReceive)?.value ?? '')
  const hasShieldSnapshot = shieldBalances !== null
  const refreshedShieldRaw =
    managedAsset && hasShieldSnapshot
      ? (getNearConfidentialAvailableForAsset(shieldBalances, managedAsset.protocolAssetId) ?? '0')
      : null
  const shieldSourceRaw =
    from === 'shield'
      ? (refreshedShieldRaw ??
        (managedAsset && currentShieldBalances
          ? (getNearConfidentialAvailableForAsset(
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
    (nearPublicPrivate && selected && nearDirectQuoteAsset(selected.asset.asset))
      ? 'supported'
      : 'unsupported'
  const methodAvailable = supportedPair && routeState === 'supported'
  const showClusterMethod = clusterPair && (!nearPublicPrivate || clusterAvailable)
  const showDirectMethod = clusterPair && (!nearPublicPrivate || methodAvailable)
  const nearDirectNative =
    nearPublicPrivate && selected?.asset.asset.kind === 'native' && method === 'directly'
  const nearDirectHoldKey = `${selected?.asset.asset.id ?? ''}:${source?.sender ?? ''}:${method}`
  const [nearDirectHold, setNearDirectHold] = useState<{
    readonly key: string
    readonly raw: string
  } | null>(null)
  const nearDirectHoldRaw =
    nearDirectNative && nearDirectHold?.key === nearDirectHoldKey ? nearDirectHold.raw : null
  const maximumBalanceRaw = fundingRoute ? shieldSourceRaw : source?.availableRaw
  const maximumRaw =
    selected && maximumBalanceRaw != null
      ? resolveTransferMaximum({
          mode: 'reserve',
          family: selected.chain.chain.family,
          chainId: selected.chain.chain.id,
          availableRaw: maximumBalanceRaw,
          decimals: selected.asset.metadata.decimals,
          priceUsd: findAssetPrice(assetPrices, selected.asset.asset.id)?.priceUsd,
          payFeeFromAsset: from !== 'shield' && selected.asset.asset.kind === 'native'
        })
      : null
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
  const maxAmount =
    selected && maximumRaw !== null
      ? formatBaseUnitDecimalAmount(maximumRaw, selected.asset.metadata.decimals)
      : ''
  const currentAmount = maxSelected ? maxAmount : amount
  useEffect(() => {
    if (maxSelected) setAmount(maxAmount)
  }, [maxSelected, maxAmount])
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
  const confidentialRouteError =
    supportedPair && selected && amount.trim() && routeState === 'unsupported' && !clusterAvailable
      ? 'Confidential transfers are unavailable for this asset.'
      : null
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
    setDestinationAssetId(null)
    if (domain === 'shield' || from === 'shield' || to === 'shield') setMethod('directly')
    setMaxSelected(false)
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
    : 'Account'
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
    pickerAccount?.walletDisplayName ?? activeAccount?.walletDisplayName ?? 'Wallet',
    walletIndex
  )
  const pickerAccountName = pickerAccount
    ? getAccountDisplayName(
        pickerAccount.walletId,
        pickerAccount.accountId,
        pickerAccount.accountDisplayName,
        accountDisplayNames
      )
    : 'Account'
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
  const pickerBalance = (raw: string | null) =>
    formatTransferPickerBalance(pickerAsset?.asset, pickerIsActive, raw, balancesHidden)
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
      ? (getNearConfidentialAvailableForAsset(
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
    : !eligible ||
      !supportedPair ||
      (direction === 'main-to-private' ? publicRaw === null : privateRaw === null) ||
      routeState !== 'supported' ||
      !available ||
      BigInt(available.amountRaw) === 0n
  return {
    eligibleChainIds,
    nearMoveChainIds,
    moveChainIds,
    currentShieldBalances,
    shieldAssets,
    assets,
    defaultAssetId,
    zcashAssetId,
    zcashMoveRecipients,
    zcashPublicAddress,
    zcashReceiveAddress,
    currentZcashAccount,
    fixedZcashSource,
    fixedZcashSelfTransfer,
    fixedZcashNativeAvailable,
    fixedZcashAvailable,
    fixedNearZecAsset,
    fixedNearZecRaw,
    canSpendPublicZec,
    supportsConfidentialZec,
    canSpendShieldedZec,
    defaultReceiveZec,
    receiveAssetId,
    receiveZec,
    shieldedZecReceive,
    externalReceive,
    receiveSource,
    fixedAssetId,
    fixedProvider,
    fixedZec,
    fixedAvailableProviders,
    fixedZecForm,
    selected,
    externalAssets,
    externalAsset,
    requestedChainId,
    requestedChain,
    requestedAssetKnown,
    requestedAssetUnavailable,
    pendingAssetHint,
    pickerRows,
    shieldAssetPicker,
    withdrawalPicker,
    groupedAssetPicker,
    getTokenPickerBalance,
    withdrawalReady,
    accountNetwork,
    mainAddress,
    privateAddress,
    fixedNearZecWithdraw,
    eligible,
    direction,
    publicRaw,
    privateRaw,
    sourceRaw,
    nativeFeeAsset,
    nativeFeeRaw,
    tokenFeeBalanceError,
    supportedPair,
    nearPublicPrivate,
    nearMove,
    source,
    shieldPair,
    privateTransferOptions,
    privateTransferDestination,
    crossChainPrivateTransfer,
    clusterPair,
    clusterSelected,
    fundingRoute,
    fundingReady,
    managedAsset,
    receiveProviders,
    receiveProvider,
    nativeReceive,
    clusterAvailable,
    destinationOptions,
    networkAssets,
    destinationNetworkOptions,
    destination,
    targetAsset,
    canSelectTargetNetwork,
    targetNetwork,
    targetAddress,
    hasShieldSnapshot,
    refreshedShieldRaw,
    shieldSourceRaw,
    routeKey,
    routeState,
    methodAvailable,
    showClusterMethod,
    showDirectMethod,
    nearDirectNative,
    nearDirectHoldKey,
    nearDirectHold,
    setNearDirectHold,
    nearDirectHoldRaw,
    maximumBalanceRaw,
    maximumRaw,
    available,
    shieldAvailable,
    buildClusterPreviewRequest,
    maxAmount,
    currentAmount,
    amountState,
    shieldAmountState,
    amountError,
    confidentialRouteError,
    canPickAccountSide,
    selectDomain,
    openDomainPicker,
    nearDepositDestination,
    symbol,
    sourceBalance,
    accountName,
    networkIcon,
    pickerAccount,
    walletIndexInStore,
    walletIndex,
    walletDisplayName,
    pickerAccountName,
    pickerIsActive,
    pickerAsset,
    pickerNetwork,
    pickerValue,
    fromAddressFamily,
    oppositeDomain,
    pickerBalance,
    pickerManagedAsset,
    nearPickerAvailable,
    pickerHolding,
    shieldPickerRaw,
    addressFor,
    maxDisabled
  }
}

export type DepositWithdrawSelection = ReturnType<typeof useDepositWithdrawSelection>
