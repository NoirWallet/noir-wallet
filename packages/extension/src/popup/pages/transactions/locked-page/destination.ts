import type { RheaSwapToken } from '@/core/services/rhea-swap'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { AdditionalReceiveTargetsView } from '@/popup/services/receive-targets-client'
import {
  createCrossChainSendCapabilities,
  isCrossChainSendDestination,
  resolveCrossChainSendDestinationByWalletAssetId
} from '@/popup/services/cross-chain-send-assets'
import {
  isConfidentialSwapDestinationSupported,
  isSamePublicPrivateSendDestination,
  resolveConfidentialFundingDestinationToken
} from '@/popup/services/swap-page-model'

const CROSS_CHAIN_SEND_CAPABILITIES = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export type LockedDestinationMatch =
  | 'same-source'
  | 'public-private-send'
  | 'confidential-funding'
  | 'cross-chain'

export function resolveLockedDestinationToken(input: {
  readonly match: LockedDestinationMatch
  readonly sourceToken: RheaSwapToken | null
  readonly destinationTokens: readonly RheaSwapToken[]
  readonly destinationAssetId: string | null
  readonly destinationChain: string | null
  readonly portfolio: PortfolioReadModel | null
  readonly receiveTargets: AdditionalReceiveTargetsView | null
}): RheaSwapToken | null {
  const { sourceToken, destinationTokens } = input
  if (input.match === 'public-private-send') {
    if (!sourceToken) return null
    return (
      destinationTokens.find(token => isSamePublicPrivateSendDestination(sourceToken, token)) ??
      null
    )
  }
  if (input.match === 'same-source') {
    if (!sourceToken) return null
    return (
      destinationTokens.find(
        token =>
          token.assetId === sourceToken.assetId &&
          token.blockchain === sourceToken.blockchain &&
          isConfidentialSwapDestinationSupported(token)
      ) ?? null
    )
  }
  if (input.match === 'confidential-funding') {
    return resolveConfidentialFundingDestinationToken({
      tokens: destinationTokens,
      destinationChain: input.destinationChain,
      destinationAsset: input.destinationAssetId,
      portfolio: input.portfolio,
      receiveTargets: input.receiveTargets
    })
  }
  if (!sourceToken) return null
  if (input.destinationAssetId) {
    const matched = resolveCrossChainSendDestinationByWalletAssetId(
      sourceToken,
      input.destinationAssetId,
      destinationTokens,
      CROSS_CHAIN_SEND_CAPABILITIES
    )
    if (matched) return matched
  }
  if (!input.destinationChain) return null
  return (
    destinationTokens.find(
      token =>
        token.rheaChainId === input.destinationChain &&
        isCrossChainSendDestination(sourceToken, token, CROSS_CHAIN_SEND_CAPABILITIES)
    ) ?? null
  )
}
