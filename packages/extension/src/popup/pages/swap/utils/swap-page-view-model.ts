import { safeBig } from '@/lib/big'
import { privateFundingMinimumShortfall } from './private-funding-minimum'
import { formatInsufficientBalance, formatSymbol } from '@/lib/format'
import { SWAP_QUOTE_DISPLAY_ERROR } from '@/services/swap/providers/rhea/quote-errors'
import type {
  SwapExecutionMode,
  SwapInputHeaderVariant,
  SwapUnavailableNotice,
  SwapViewStep
} from '../types'

export function resolveSwapProgressHeaderTitle(
  crossChainSendRequested: boolean
): 'Cross-chain Send' | 'Swap' {
  return crossChainSendRequested ? 'Cross-chain Send' : 'Swap'
}

export function resolveSwapReviewHeaderTitle(input: {
  readonly crossChainSendRequested: boolean
  readonly approvalWithoutCombined: boolean
  readonly publicPrivacySendRequested: boolean
  readonly balanceAction: 'Deposit' | 'Withdraw' | null
  readonly lockedAssetFlowRequested: boolean
}): string {
  if (input.crossChainSendRequested && input.approvalWithoutCombined) return 'Token approval'
  if (input.publicPrivacySendRequested || input.crossChainSendRequested) return 'Confirm Send'
  if (input.balanceAction) return `Confirm ${input.balanceAction}`
  if (input.lockedAssetFlowRequested) return 'Transfer'
  return 'Confirm Swap'
}

export function resolveSwapInputHeader(input: {
  readonly crossChainSendRequested: boolean
  readonly viewStep: SwapViewStep
  readonly ordinarySwapInput: boolean
  readonly publicPrivacySendRequested: boolean
  readonly lockedAssetFlowRequested: boolean
}): { readonly variant: SwapInputHeaderVariant; readonly title: string } {
  if (input.crossChainSendRequested && input.viewStep === 'input') {
    return { variant: 'cross-chain-send', title: 'Send' }
  }
  if (input.ordinarySwapInput) return { variant: 'ordinary-swap', title: 'Swap' }
  if (input.viewStep === 'approval-pending') {
    return { variant: 'approval-pending', title: 'Token approval' }
  }
  if (input.publicPrivacySendRequested || input.crossChainSendRequested) {
    return { variant: 'send', title: 'Send' }
  }
  if (input.lockedAssetFlowRequested) return { variant: 'transfer', title: 'Transfer' }
  return { variant: 'swap', title: 'Swap' }
}

export function resolvePublicPrivacySendUnavailable(input: {
  readonly publicPrivacySendRequested: boolean
  readonly initializing: boolean
  readonly routeReady: boolean
  readonly lockedAssetFlowReady: boolean
  readonly fundingReady: boolean
}): string | null {
  if (!input.publicPrivacySendRequested || input.initializing) return null
  if (!input.routeReady) return 'This Send request has changed.'
  if (input.lockedAssetFlowReady && !input.fundingReady) {
    return 'Public funds are unavailable for this Send.'
  }
  return null
}

export function resolveCrossChainSendUnavailable(input: {
  readonly crossChainSendRequested: boolean
  readonly mainnet: boolean
  readonly hasSourceAssetId: boolean
}): string | null {
  if (!input.crossChainSendRequested) return null
  if (!input.mainnet) return 'Cross-chain Send is available in Mainnet Mode.'
  if (!input.hasSourceAssetId) return 'Select an asset in Send first.'
  return null
}

export function resolveCrossChainWithdrawUnavailable(input: {
  readonly crossChainWithdrawRequested: boolean
  readonly accountNetworksLoading: boolean
  readonly hasRoute: boolean
  readonly tokensLoading: boolean
  readonly destinationTokensLoading: boolean
  readonly selectionPending: boolean
  readonly flowReady: boolean
}): string | null {
  if (!input.crossChainWithdrawRequested || input.accountNetworksLoading) return null
  if (
    !input.hasRoute ||
    (!input.tokensLoading &&
      !input.destinationTokensLoading &&
      !input.selectionPending &&
      !input.flowReady)
  ) {
    return 'This Withdraw route is unavailable.'
  }
  return null
}

export function resolveSwapUnavailableNotice(input: {
  readonly legacyShieldSwapRequested: boolean
  readonly publicPrivacySendUnavailable: string | null
  readonly crossChainWithdrawUnavailable: string | null
  readonly crossChainSendUnavailable: string | null
  readonly catalogError: boolean
}): SwapUnavailableNotice | null {
  if (input.crossChainSendUnavailable && input.catalogError) {
    return { kind: 'retry-catalog', message: input.crossChainSendUnavailable }
  }
  if (input.legacyShieldSwapRequested) {
    return {
      kind: 'notice',
      message: 'This Swap link is unavailable.',
      back: 'swap'
    }
  }
  const message =
    input.publicPrivacySendUnavailable ??
    input.crossChainWithdrawUnavailable ??
    input.crossChainSendUnavailable
  if (!message) return null
  return {
    kind: 'notice',
    message,
    back: input.publicPrivacySendUnavailable
      ? 'public-privacy-send'
      : input.crossChainWithdrawUnavailable
        ? 'withdraw'
        : 'send'
  }
}

export function resolveSwapInputQuoteError(input: {
  readonly nearKeyUnsupported: boolean
  readonly executionSourceMode: SwapExecutionMode
  readonly nearIncognitoFundingError: string | null
  readonly hasActiveSharedPair: boolean
  readonly amountIn: string
  readonly selectionReady: boolean
  readonly catalogError: boolean
  readonly tokensLoading: boolean
  readonly walletSourcesLoading: boolean
  readonly shieldNativeZecSwap: boolean
  readonly nativeNearIntentsCatalogSettled: boolean
  readonly destinationTokensLoading: boolean
  readonly hasTokenIn: boolean
  readonly hasTokenOut: boolean
  readonly unsupportedPrivateDestination: boolean
  readonly sharedPairMatches: boolean
  readonly shieldSwapSelected: boolean
  readonly accountNetworksLoading: boolean
  readonly shieldRouteAvailable: boolean
  readonly nativeZecShieldAvailable: boolean
  readonly crossChainPrivateSourceUnavailable: boolean
  readonly ordinarySwapRequested: boolean
  readonly hasResolvedRecipient: boolean
  readonly recipientNetworkSupported: boolean
  readonly privateSwapRequested: boolean
  readonly destinationMode: SwapExecutionMode
  readonly privateDestinationSupportedOnMain: boolean
  readonly crossChainSendRequested: boolean
  readonly crossChainSendRecipientReady: boolean
  readonly isPrivateFunding: boolean
  readonly hasPrivateFundingDestinationToken: boolean
  readonly nativeDestinationMissing: boolean
  readonly hasFreshFundingQuote: boolean
  readonly privateFundingMinimumRaw: string | null
  readonly quoteMinAmountOut: string | null
  readonly tokenOutSymbol: string | null
  readonly reverseError: string | null
  readonly feeError: string | null
  readonly quoteError: string | null
}): string | null {
  if (
    input.nearKeyUnsupported &&
    (input.executionSourceMode === 'private' || input.shieldSwapSelected)
  ) {
    return 'Add an Ed25519 key to use this feature.'
  }
  if (input.nearIncognitoFundingError) return input.nearIncognitoFundingError
  if (
    input.hasActiveSharedPair &&
    safeBig(input.amountIn).gt(0) &&
    input.selectionReady &&
    !input.catalogError &&
    !input.tokensLoading &&
    !input.walletSourcesLoading &&
    (input.shieldNativeZecSwap
      ? input.nativeNearIntentsCatalogSettled
      : !input.destinationTokensLoading) &&
    (!input.hasTokenIn ||
      !input.hasTokenOut ||
      input.unsupportedPrivateDestination ||
      !input.sharedPairMatches)
  ) {
    return SWAP_QUOTE_DISPLAY_ERROR
  }
  if (input.shieldSwapSelected && !input.accountNetworksLoading && !input.shieldRouteAvailable) {
    return 'Shield Swap is unavailable for this account.'
  }
  if (input.shieldNativeZecSwap && !input.nativeZecShieldAvailable) {
    return 'Zcash source is unavailable for this account.'
  }
  if (input.crossChainPrivateSourceUnavailable) {
    return 'Confidential source is unavailable for this asset.'
  }
  if (
    input.ordinarySwapRequested &&
    !input.shieldNativeZecSwap &&
    input.hasTokenOut &&
    !input.hasResolvedRecipient &&
    !input.destinationTokensLoading &&
    !input.walletSourcesLoading &&
    input.selectionReady
  ) {
    return input.recipientNetworkSupported
      ? 'Receive account unavailable for this asset.'
      : 'This destination network is unavailable in this wallet.'
  }
  if (input.unsupportedPrivateDestination) {
    return input.privateSwapRequested &&
      input.destinationMode === 'private' &&
      input.privateDestinationSupportedOnMain
      ? 'Incognito account unavailable for this destination.'
      : 'Select a supported destination asset.'
  }
  if (
    input.crossChainSendRequested &&
    input.hasTokenOut &&
    input.hasResolvedRecipient &&
    !input.crossChainSendRecipientReady
  ) {
    return 'Enter a valid address on the destination network.'
  }
  if (
    input.isPrivateFunding &&
    !input.destinationTokensLoading &&
    !input.hasPrivateFundingDestinationToken
  ) {
    return 'This asset is not available for Confidential funding.'
  }
  if (input.nativeDestinationMissing) return SWAP_QUOTE_DISPLAY_ERROR
  if (input.isPrivateFunding && input.hasFreshFundingQuote) {
    const shortfall = privateFundingMinimumShortfall({
      minimumRaw: input.privateFundingMinimumRaw,
      amountOutRaw: input.quoteMinAmountOut,
      symbol: input.tokenOutSymbol ?? 'Gas'
    })
    if (shortfall) return shortfall
  }
  return input.reverseError ?? input.feeError ?? input.quoteError
}

export function resolveCrossChainSendQuoteError(input: {
  readonly nearIncognitoFundingError: string | null
  readonly crossChainPrivateSourceUnavailable: boolean
  readonly sourceAssetMissing: boolean
  readonly destinationCatalogError: string | null
  readonly destinationTokenMissing: boolean
  readonly sourceSymbol: string
  readonly destinationNetworkName: string
  readonly quoteError: string | null
}): string | null {
  if (input.nearIncognitoFundingError) return input.nearIncognitoFundingError
  if (input.crossChainPrivateSourceUnavailable) {
    return 'Confidential source is unavailable for this asset.'
  }
  if (input.sourceAssetMissing) return 'Source asset is unavailable for cross-chain Send.'
  if (input.destinationCatalogError) return input.destinationCatalogError
  if (input.destinationTokenMissing) {
    return `${formatSymbol(input.sourceSymbol)} is not available on ${input.destinationNetworkName}. Choose another network.`
  }
  return input.quoteError
}

export function resolveTransferPreparationStatusError(input: {
  readonly transferPreparationError: string | null
  readonly catalogError: boolean
  readonly lockedAssetUnavailable: boolean
  readonly insufficientSymbol: string | null
  readonly quoteError: string | null
}): string | null {
  return (
    input.transferPreparationError ??
    (input.catalogError ? 'Could not load transfer assets.' : null) ??
    (input.lockedAssetUnavailable
      ? 'The selected asset is not available for Confidential transfers.'
      : null) ??
    (input.insufficientSymbol ? formatInsufficientBalance(input.insufficientSymbol) : null) ??
    input.quoteError
  )
}

export function resolveSwapInputActionLabel(input: {
  readonly isPrivateFunding: boolean
  readonly privateFundingRequestId: string | null
  readonly privateTransferRequested: boolean
  readonly crossChainSendRequested: boolean
}): string {
  if (input.isPrivateFunding)
    return input.privateFundingRequestId ? 'Add Gas' : 'Transfer to Incognito'
  if (input.privateTransferRequested) return 'Send Privately'
  if (input.crossChainSendRequested) return 'Review Send'
  return 'Swap'
}
