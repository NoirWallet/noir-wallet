import { useEffect, useMemo, useState } from 'react'
import { MARKET_ASSETS } from '@/config/asset-market-assets'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import type { SendAsset } from '@/popup/services/send-asset-order'
import {
  createCrossChainSendCapabilities,
  getCrossChainSendAssetGroup,
  getCrossChainSendDestinationCandidates,
  listPublicSendRouteChains
} from '@/popup/services/cross-chain-send-assets'
import { loadEvmSendDestinationCatalogs } from '@/popup/services/evm-send-catalog'
import {
  buildPublicSendDestinationNetworks,
  type PublicSendNetworkChain
} from '@/popup/services/public-send-networks'

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export function usePublicSendDestinations(input: {
  readonly selection: SendAsset | null | undefined
  readonly currentNetwork: 'mainnet' | 'testnet'
  readonly storageV2Account: AccountNetworksView | null | undefined
  readonly shieldActive: boolean
  readonly assetPickerOpen: boolean
  readonly sendEntryKey: string
  readonly mainSendChainIds: ReadonlySet<string>
  readonly accountSendChains: readonly PublicSendNetworkChain[]
  readonly zcashNetworkOption: {
    readonly chainId: string
    readonly name: string
    readonly icon: string
    readonly switchesAsset: boolean
  } | null
  readonly publicZcash: boolean
}) {
  const [destinationCacheAttempt, requestDestinationCache] = useState(0)
  const [, refreshDestinationSupport] = useState(0)
  const supportsCrossChainDestination = Boolean(
    input.selection &&
    (input.selection.chain.chain.family === 'evm' ||
      (input.selection.chain.chain.family === 'near' && crossChainCapabilities.near) ||
      (input.selection.chain.chain.family === 'solana' &&
        crossChainCapabilities.solana &&
        getCrossChainSendAssetGroup(input.selection.asset.asset) === MARKET_ASSETS.usdc))
  )
  const publicSendRouteChains = useMemo(
    () => listPublicSendRouteChains(input.storageV2Account?.networks ?? []),
    [input.storageV2Account]
  )
  const destinationCandidates = useMemo(
    () =>
      input.selection &&
      supportsCrossChainDestination &&
      input.currentNetwork === 'mainnet' &&
      input.storageV2Account
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: input.selection.chain.chain.id,
            chains: publicSendRouteChains,
            enabledChainIds: publicSendRouteChains.map(network => network.chain.id),
            capabilities: crossChainCapabilities,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : [],
    [
      input.currentNetwork,
      publicSendRouteChains,
      input.selection,
      input.storageV2Account,
      supportsCrossChainDestination
    ]
  )
  useEffect(() => {
    if (
      !input.selection ||
      !supportsCrossChainDestination ||
      input.currentNetwork !== 'mainnet' ||
      input.shieldActive ||
      input.assetPickerOpen
    )
      return
    let cancelled = false
    void loadEvmSendDestinationCatalogs({
      sourceChain: input.selection.chain.chain,
      destinationChains: destinationCandidates.map(item => item.chain.chain)
    }).then(() => {
      if (!cancelled) refreshDestinationSupport(revision => revision + 1)
    })
    return () => {
      cancelled = true
    }
  }, [
    input.selection,
    supportsCrossChainDestination,
    destinationCandidates,
    input.sendEntryKey,
    input.currentNetwork,
    input.shieldActive,
    input.assetPickerOpen,
    destinationCacheAttempt
  ])
  const destinationNetworks = input.selection
    ? buildPublicSendDestinationNetworks({
        source: {
          id: input.selection.chain.chain.id,
          family: input.selection.chain.chain.family,
          displayName: input.selection.chain.chain.displayName,
          transactionAvailable: input.mainSendChainIds.has(input.selection.chain.chain.id)
        },
        accountChains: input.accountSendChains,
        crossChainChains: destinationCandidates.map(item => ({
          id: item.chain.chain.id,
          family: item.chain.chain.family,
          displayName: item.chain.chain.displayName,
          transactionAvailable: item.chain.chain.capabilities.transaction.status === 'available'
        })),
        zcash: input.zcashNetworkOption,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      })
    : []
  const zcashDestinationNetworks =
    input.publicZcash && input.zcashNetworkOption
      ? buildPublicSendDestinationNetworks({
          source: {
            id: input.zcashNetworkOption.chainId,
            family: 'zcash',
            displayName: input.zcashNetworkOption.name,
            transactionAvailable: true
          },
          accountChains: input.accountSendChains,
          crossChainChains: [],
          zcash: input.zcashNetworkOption,
          enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
        }).map(({ chainId, name, icon }) => ({ id: chainId, name, icon }))
      : []

  return {
    publicSendRouteChains,
    destinationCandidates,
    destinationNetworks,
    zcashDestinationNetworks,
    requestDestinationCache
  }
}
