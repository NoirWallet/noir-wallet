import { useCallback, useEffect, useMemo, useState } from 'react'
import { MARKET_ASSETS } from '@/config/asset-market-assets'
import { getZcashChainId } from '@/core/chains/registry'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import {
  getCrossChainSendAssetGroup,
  getCrossChainSendDestinationAssetId,
  getCrossChainSendDestinationCandidates,
  type CrossChainSendDraft
} from '@/popup/services/cross-chain-send-assets'
import {
  loadEvmSendDestinationCatalogs,
  readEvmSendDestinationSupport
} from '@/popup/services/evm-send-catalog'
import { isSelectableChainFamily } from '@/popup/services/chain-selection-availability'
import {
  buildPublicSendDestinationNetworks,
  resolvePublicSendNetworkAction,
  type PublicSendNetworkChain
} from '@/popup/services/public-send-networks'
import { offerSaveRecipient } from '@/popup/services/save-recipient-prompt'
import type { SendAsset } from '@/popup/services/send-asset-order'
import { getEnabledSwapChains } from '@/popup/pages/swap/model/catalog-loading'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { FundingSource } from '@/types'
import type { SendSubmission } from '../types'
import { crossChainCapabilities } from '../utils/send-capabilities'
import type { SendAssetSelectionState } from './use-send-asset-selection'
import type { SendDomainSessionState } from './use-send-domain-session'
import type { SendEntry } from './use-send-entry'

export function useSendDestinations(
  entry: SendEntry,
  domain: SendDomainSessionState,
  selectionState: SendAssetSelectionState
) {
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
  const { selection } = selectionState
  const { sendEntryKey, currentNetwork, activeAccount } = entry
  const activeCrossChainSend = crossChainSession?.key === sendEntryKey ? crossChainSession : null

  useEffect(() => {
    setSubmission(null)
  }, [entry.effectiveWalletId, entry.effectiveAccountId, entry.chainEndpointRuntimeKey])

  const zcashNetworkOption =
    entry.zcashEnabled &&
    isSelectableChainFamily('zcash', __ENABLED_CHAIN_FEATURE_FLAGS__) &&
    entry.zcashSources.some(source => source.type === 'transparent' && !source.disabledReason)
      ? {
          chainId: getZcashChainId(currentNetwork),
          name: currentNetwork === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
          icon: 'zcash',
          switchesAsset: true
        }
      : null
  const accountSendChains: readonly PublicSendNetworkChain[] = (activeAccount?.networks ?? []).map(
    ({ chain }) => ({
      id: chain.id,
      family: chain.family,
      displayName: chain.displayName,
      transactionAvailable: chain.capabilities.transaction.status === 'available'
    })
  )
  const currentReturnedDraft =
    returnedDraft?.key === sendEntryKey &&
    returnedDraft.draft.sourceAssetId === selection?.asset.asset.id
      ? returnedDraft
      : null
  const returnDraft = currentReturnedDraft?.draft
  const onchainFormKey = `${sendEntryKey}:${selection?.asset.asset.id}:${currentReturnedDraft?.revision ?? 0}`
  const supportsCrossChainDestination = Boolean(
    selection &&
    (selection.chain.chain.family === 'evm' ||
      (selection.chain.chain.family === 'near' && crossChainCapabilities.near) ||
      (selection.chain.chain.family === 'solana' &&
        crossChainCapabilities.solana &&
        getCrossChainSendAssetGroup(selection.asset.asset) === MARKET_ASSETS.usdc))
  )
  const destinationCandidates = useMemo(
    () =>
      selection && supportsCrossChainDestination && currentNetwork === 'mainnet' && activeAccount
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: selection.chain.chain.id,
            chains: activeAccount.networks,
            enabledChainIds: activeAccount.networks.map(network => network.chain.id) ?? [],
            capabilities: crossChainCapabilities,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : [],
    [currentNetwork, selection, activeAccount, supportsCrossChainDestination]
  )

  useEffect(() => {
    if (
      !selection ||
      !supportsCrossChainDestination ||
      currentNetwork !== 'mainnet' ||
      domain.shieldActive ||
      domain.assetPickerOpen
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
    domain.shieldActive,
    domain.assetPickerOpen,
    destinationCacheAttempt
  ])

  const destinationNetworks = selection
    ? buildPublicSendDestinationNetworks({
        source: {
          id: selection.chain.chain.id,
          family: selection.chain.chain.family,
          displayName: selection.chain.chain.displayName,
          transactionAvailable:
            selection.chain.chain.capabilities.transaction.status === 'available'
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
    domain.currentSession.publicZcash && zcashNetworkOption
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

  const applyReturnedDraft = (draft: CrossChainSendDraft) => {
    setReturnedDraft(previous => ({
      key: sendEntryKey,
      draft,
      revision: (previous?.revision ?? 0) + 1
    }))
  }
  const startCrossChainSend = (draft: CrossChainSendDraft) => {
    if (currentNetwork !== 'mainnet' || !entry.effectiveWalletId || !entry.effectiveAccountId)
      return
    domain.setAssetPickerOpen(false)
    setCrossChainSession({
      key: sendEntryKey,
      draft: {
        ...draft,
        walletId: entry.effectiveWalletId,
        accountId: entry.effectiveAccountId
      }
    })
  }
  const openPublicZcash = () => {
    if (!zcashNetworkOption) return
    setCrossChainSession(null)
    selectionState.setSelection(null)
    domain.selectZcash('transparent')
  }
  const selectAssetFromPublicZcash = (asset: SendAsset) => {
    const assetId = asset.asset.asset.id
    domain.switchSource('main', assetId, '', undefined, '', asset)
    applyReturnedDraft({
      sourceAssetId: assetId,
      destinationAssetId: assetId,
      destinationChainId: asset.chain.chain.id,
      recipient: '',
      amount: ''
    })
  }
  const selectNativePublicNetwork = async (chainId: string) => {
    const network = activeAccount?.networks.find(item => item.chain.id === chainId)
    const family = network?.chain.family
    if (
      !network ||
      (family !== 'evm' && family !== 'solana' && family !== 'near') ||
      !isSelectableChainFamily(family, __ENABLED_CHAIN_FEATURE_FLAGS__) ||
      network.chain.capabilities.transaction.status !== 'available'
    )
      return
    const isNativeAsset = (asset: SendAsset['asset']) =>
      asset.asset.chainId === chainId && asset.asset.kind === 'native'
    const applyNative = (asset: SendAsset) => {
      setCrossChainSession(null)
      selectAssetFromPublicZcash(asset)
    }
    const cached = selectionState.assets.find(({ asset }) => isNativeAsset(asset))
    if (cached) {
      applyNative(cached)
      return
    }
    await entry.refresh(false, { chainIds: [chainId], additionalChainIds: [chainId] })
    const latest = await entry.readLatest()
    if (!isPortfolioModelForScope(latest, entry.effectiveWalletId, entry.effectiveAccountId)) return
    const chain = latest?.chains.find(item => item.chain.id === chainId)
    const asset = chain?.assets.find(isNativeAsset)
    if (!asset || !chain) throw new Error('Unable to load the asset for this network.')
    applyNative({ asset, chain })
  }
  const selectDestinationNetwork = async (
    destinationChainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => {
    if (!selection || !entry.effectiveWalletId || !entry.effectiveAccountId) return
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
    const destinationChain = activeAccount?.networks.find(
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
  const selectReturnedSource = (
    asset: SendAsset | null,
    zcashSource: FundingSource = entry.defaultZcashFundingSource
  ) => {
    const draft = domain.currentAssetPicker?.draft
    if (!draft || !entry.effectiveWalletId || !entry.effectiveAccountId) {
      if (asset) {
        selectionState.setSelection(asset)
        domain.setAssetPickerOpen(false)
      } else {
        domain.selectZcash(zcashSource)
      }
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
    const destinationChain = activeAccount?.networks.find(
      network => network.chain.id === destinationChainId
    )
    const group = asset ? getCrossChainSendAssetGroup(asset.asset.asset) : null
    const matchingDestinationAssetId =
      destinationChainId === requestedDestinationChainId &&
      destinationSupport?.status === 'available'
        ? destinationSupport.destinationAssetId
        : destinationChainId && group
          ? getCrossChainSendDestinationAssetId(destinationChainId, group)
          : null
    const destinationDescriptor = destinationChain
      ? getEnabledSwapChains([destinationChain.chain])[0]
      : null
    const enabledDescriptor = (descriptor: typeof destinationDescriptor) =>
      descriptor &&
      ((descriptor.walletFamily === 'evm' && crossChainCapabilities.evm) ||
        (descriptor.walletFamily === 'solana' && crossChainCapabilities.solana) ||
        (descriptor.walletFamily === 'near' && crossChainCapabilities.near))
    const validDestinationChain =
      currentNetwork === 'mainnet' &&
      asset &&
      destinationChainId &&
      activeAccount?.networks.some(network => network.chain.id === asset.chain.chain.id) &&
      activeAccount?.networks.some(network => network.chain.id === destinationChainId) &&
      destinationChain &&
      isSelectableChainFamily(destinationChain.chain.family, __ENABLED_CHAIN_FEATURE_FLAGS__) &&
      destinationChain?.chain.capabilities.transaction.status === 'available' &&
      enabledDescriptor(destinationDescriptor)
        ? destinationChain
        : null
    const previousDestination = activeAccount?.networks.find(
      network => network.chain.id === requestedDestinationChainId
    )
    const recipient =
      requestedDestinationChainId !== destinationChainId &&
      previousDestination?.chain.family !== destinationChain?.chain.family
        ? ''
        : (draft.recipient ?? entry.requestedRecipient ?? '')
    const amount = draft?.amount ?? entry.requestedAmount
    if (!asset) {
      domain.selectZcash(zcashSource)
      return
    }
    selectionState.setSelection(asset)
    domain.setDomainSession({
      ...domain.currentSession,
      source: 'main',
      publicVisited: true,
      publicZcash: false
    })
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
    domain.setAssetPickerOpen(false)
    applyReturnedDraft({
      sourceAssetId,
      destinationAssetId: sourceAssetId,
      destinationChainId: asset.chain.chain.id,
      recipient: previousDestination?.chain.family === asset.chain.chain.family ? recipient : '',
      amount
    })
  }
  const handleCrossChainReturn = (
    draft: CrossChainSendDraft,
    action: 'network' | 'asset' | 'shield'
  ) => {
    setCrossChainSession(null)
    applyReturnedDraft(draft)
    if (action === 'asset') {
      domain.setAssetPickerState({
        key: sendEntryKey,
        open: true,
        draft,
        resumeCrossChain: draft
      })
    } else if (action === 'shield') {
      const asset = selectionState.assets.find(item => item.asset.asset.id === draft.sourceAssetId)
      domain.switchSource(
        'shield',
        draft.sourceAssetId,
        draft.recipient,
        draft.destinationChainId,
        draft.amount,
        asset
      )
    }
  }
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
      if (!activityPath && entry.canReturnToOriginHistory) entry.goBack()
      else
        entry.navigate(activityPath ?? entry.originPath ?? (submitted ? '/' : retryPath), {
          replace: true
        })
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
    [
      entry.canReturnToOriginHistory,
      entry.goBack,
      entry.navigate,
      entry.originPath,
      selection,
      submission
    ]
  )

  return {
    submission,
    setSubmission,
    activeCrossChainSend,
    zcashNetworkOption,
    accountSendChains,
    currentReturnedDraft,
    returnDraft,
    onchainFormKey,
    destinationNetworks,
    zcashDestinationNetworks,
    requestDestinationCache,
    selectDestinationNetwork,
    selectNativePublicNetwork,
    openPublicZcash,
    selectAssetFromPublicZcash,
    selectReturnedSource,
    startCrossChainSend,
    handleCrossChainReturn,
    leaveOnchainResult
  }
}
