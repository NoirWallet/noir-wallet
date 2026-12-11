import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import {
  collapseNearWrapReceiveTokens,
  formatSwapReceiveSymbol,
  swapReceiveTokenSearchFields
} from '@/lib/swap-receive-symbol'
import {
  normalSwapTokenKey,
  type NormalSwapPickerQuery,
  type NormalTokenPickerPurpose
} from '@/popup/components/tokens/token-picker/normal'
import type { AccountNetworksView } from '@/core/accounts/account-networks-view'
import {
  isCrossChainSendDestination,
  type CrossChainSendCapabilities
} from '@/popup/services/cross-chain-send-assets'
import type { QuoteDepositExecutionMode } from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import {
  findSwapTokenInCatalog,
  getEnabledSwapChains
} from '@/popup/pages/swap/model/catalog-loading'
import {
  filterSelectableSwapDestinationTokens,
  isConfidentialSwapDestinationSupported,
  isIncognitoSwapDestinationChain,
  isIncognitoSwapDestinationToken,
  resolveNativeZecNearIntentsDestination,
  resolveSwapRecipientChainId,
  resolveSwapSelectorBalanceMode
} from '@/popup/pages/swap/model/page-model'
import type { ShieldFundingAsset } from '@/popup/pages/shield/model/transfer'
import type { IntentsManagedAsset, NearIntentsToken } from '@/services/clients/near-intents/types'
import type { FundingSource, Network } from '@/types'

import { isZecToken } from './helper'

export interface SwapTokenSelectorViewModel {
  readonly purpose: NormalTokenPickerPurpose
  readonly crossChainSendRequested: boolean
  readonly selectedKey?: string
  readonly excludeAssetId?: string
  readonly swap: NormalSwapPickerQuery
  readonly onSelectToken: (token: RheaSwapToken) => void
}

export interface SwapTokenSelectorRequestInput {
  readonly purpose: 'in' | 'out'
  readonly canSwitchTokens: boolean
  readonly capabilities: CrossChainSendCapabilities
  readonly crossChainSendRequested: boolean
  readonly currentNetwork: Network
  readonly destinationMode: QuoteDepositExecutionMode
  readonly destinationTokens: readonly RheaSwapToken[]
  readonly effectiveAccountId: string | null
  readonly effectiveWalletId: string | null
  readonly executionSourceMode: QuoteDepositExecutionMode
  readonly fundingSource: FundingSource
  readonly hasManagedZcashDestination: boolean
  readonly isPrivateFunding: boolean
  readonly isSelectablePrivateSource: (token: RheaSwapToken) => boolean
  readonly loadSelectorTokens: (
    direction: 'from' | 'cross-chain-to',
    onTokens: (tokens: readonly RheaSwapToken[]) => void,
    isCancelled: () => boolean,
    chainIds: readonly number[]
  ) => Promise<readonly RheaSwapToken[]>
  readonly nativeConfidentialDestinations: readonly ShieldFundingAsset[]
  readonly nativeNearIntentsCatalog: readonly NearIntentsToken[]
  readonly nativeNearIntentsManagedAssets: readonly IntentsManagedAsset[]
  readonly ordinarySwapRequested: boolean
  readonly portfolio: PortfolioReadModel | null
  readonly privateDestinationSelectionRequested: boolean
  readonly privateSwapRequested: boolean
  readonly requiresRecipientAddress: boolean
  readonly selectionSwapChains: readonly ChainDefinition[] | undefined
  readonly shieldNativeZecSwap: boolean
  readonly shieldSwapSelected: boolean
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly storageV2Account: AccountNetworksView | null
  readonly supportsPrivateDestination: (
    token: RheaSwapToken,
    mode?: QuoteDepositExecutionMode
  ) => boolean
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly walletSourcesScope: string | null
  readonly zecDestinationType: FundingSource
}

export interface SwapTokenSelectorActions {
  readonly close: () => void
  readonly clearPendingQuote: () => void
  readonly rememberRequestedDestination: () => void
  readonly selectTokenIn: (token: RheaSwapToken) => void
  readonly selectTokenOut: (token: RheaSwapToken) => void
  readonly switchTokens: () => void
}

export function buildSwapTokenSelectorRequest(
  input: SwapTokenSelectorRequestInput,
  actions: SwapTokenSelectorActions
): SwapTokenSelectorViewModel {
  const {
    purpose,
    canSwitchTokens,
    capabilities,
    crossChainSendRequested,
    currentNetwork,
    destinationMode,
    destinationTokens,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    fundingSource,
    hasManagedZcashDestination,
    isPrivateFunding,
    isSelectablePrivateSource,
    loadSelectorTokens,
    nativeConfidentialDestinations,
    nativeNearIntentsCatalog,
    nativeNearIntentsManagedAssets,
    ordinarySwapRequested,
    portfolio,
    privateDestinationSelectionRequested,
    privateSwapRequested,
    requiresRecipientAddress,
    selectionSwapChains,
    shieldNativeZecSwap,
    shieldSwapSelected,
    sourceTokens,
    storageV2Account,
    supportsPrivateDestination,
    tokenIn,
    tokenOut,
    walletSourcesScope,
    zecDestinationType
  } = input
  const selectorConfidentiality = privateDestinationSelectionRequested ? 'basic' : undefined
  const allowPairSwitch = !crossChainSendRequested && canSwitchTokens
  const selectorBalanceMode = resolveSwapSelectorBalanceMode({
    purpose,
    sourceMode: executionSourceMode,
    destinationMode: isPrivateFunding ? 'private' : destinationMode,
    isPrivateFunding,
    externalRecipient: requiresRecipientAddress
  })
  const selectorZcashFundingSource =
    purpose === 'in'
      ? fundingSource
      : privateSwapRequested
        ? 'shielded'
        : ordinarySwapRequested && !shieldSwapSelected
          ? 'transparent'
          : zecDestinationType
  const enabledChains = getEnabledSwapChains(selectionSwapChains ?? [])
  const filterDestinations = (tokens: readonly RheaSwapToken[]) =>
    filterSelectableSwapDestinationTokens({
      tokens,
      confidentiality: privateSwapRequested ? undefined : selectorConfidentiality,
      crossChainSendRequested,
      sourceToken: tokenIn,
      capabilities
    }).filter(
      token =>
        (!ordinarySwapRequested ||
          shieldNativeZecSwap ||
          storageV2Account?.networks.some(
            network => network.chain.id === resolveSwapRecipientChainId(token, currentNetwork)
          )) &&
        (!shieldNativeZecSwap ||
          resolveNativeZecNearIntentsDestination(
            token,
            portfolio,
            currentNetwork,
            nativeNearIntentsManagedAssets,
            nativeNearIntentsCatalog,
            nativeConfidentialDestinations
          ) !== null) &&
        (!privateDestinationSelectionRequested ||
          privateSwapRequested ||
          isConfidentialSwapDestinationSupported(token)) &&
        (!privateSwapRequested ||
          (isIncognitoSwapDestinationChain(token, tokenIn) &&
            isIncognitoSwapDestinationToken(token) &&
            supportsPrivateDestination(token, 'private')))
    )
  const visibleDestinations = (tokens: readonly RheaSwapToken[]) =>
    collapseNearWrapReceiveTokens(filterDestinations(tokens), tokenOut)
  const filterSources = (tokens: readonly RheaSwapToken[]) =>
    tokens.filter(
      token =>
        (!ordinarySwapRequested || !isZecToken(token) || hasManagedZcashDestination) &&
        (!privateSwapRequested || isSelectablePrivateSource(token))
    )

  const selectedToken = (purpose === 'in' ? tokenIn : tokenOut) || undefined
  const filterTokens = purpose === 'out' ? visibleDestinations : filterSources
  const executionMode =
    walletSourcesScope && effectiveWalletId && effectiveAccountId ? selectorBalanceMode : null
  return {
    purpose: purpose === 'in' ? 'swap-source' : 'swap-destination',
    crossChainSendRequested,
    selectedKey: selectedToken ? normalSwapTokenKey(selectedToken) : undefined,
    excludeAssetId: allowPairSwitch
      ? undefined
      : purpose === 'in'
        ? tokenOut?.assetId
        : tokenIn?.assetId,
    swap: {
      executionMode,
      zcashFundingSource: selectorZcashFundingSource,
      initialTokens:
        purpose === 'in' ? filterSources(sourceTokens) : visibleDestinations(destinationTokens),
      filterTokens,
      formatListSymbol: purpose === 'out' ? formatSwapReceiveSymbol : undefined,
      tokenSearchFields: purpose === 'out' ? swapReceiveTokenSearchFields : undefined,
      catalogDirection: purpose === 'in' ? 'from' : 'cross-chain-to',
      loadTokens: (filter, onTokens, isCancelled) =>
        loadSelectorTokens(
          purpose === 'in' ? 'from' : 'cross-chain-to',
          tokens => onTokens(filterTokens(tokens)),
          isCancelled,
          enabledChains
            .filter(chain => filter.network === 'all' || chain.blockchain === filter.network)
            .map(chain => chain.tokenListChainId)
        ).then(tokens => filterTokens(tokens))
    },
    onSelectToken: token => {
      if (
        purpose === 'out' &&
        privateDestinationSelectionRequested &&
        !(privateSwapRequested
          ? isIncognitoSwapDestinationToken(token)
          : isConfidentialSwapDestinationSupported(token))
      )
        return
      actions.close()
      const oppositeToken = purpose === 'in' ? tokenOut : tokenIn
      if (allowPairSwitch && oppositeToken && findSwapTokenInCatalog([oppositeToken], token)) {
        actions.switchTokens()
        return
      }
      actions.clearPendingQuote()
      if (purpose === 'in') {
        actions.selectTokenIn(token)
        return
      }
      if (!crossChainSendRequested || isCrossChainSendDestination(tokenIn, token, capabilities)) {
        actions.rememberRequestedDestination()
        actions.selectTokenOut(token)
      }
    }
  }
}
