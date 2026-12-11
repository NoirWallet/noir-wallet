import { parseShieldSwapZecSourceParam } from '@/popup/pages/shield/model/swap-zec-source-param'
import type {
  SwapExecutionMode,
  SwapPageQuotePurpose,
  SwapRouteIntent,
  SwapRouteKind
} from '../types'

export function resolveSwapRouteIntent(input: {
  readonly pathname: string
  readonly searchParams: URLSearchParams
  readonly crossChainSend?: {
    readonly sourceAssetId: string
    readonly destinationAssetId: string | null
    readonly destinationChainId: string | null
    readonly recipient: string | null
    readonly amount: string | null
  } | null
}): SwapRouteIntent {
  const crossChainSendRequested = Boolean(input.crossChainSend)
  const searchParams = crossChainSendRequested ? new URLSearchParams() : input.searchParams
  const publicPrivacySendRequested = searchParams.get('publicPrivacySend') === '1'
  const crossChainWithdrawRequested = searchParams.has('crossChainWithdraw')
  const privateTransferRequested =
    searchParams.get('privateTransfer') === '1' ||
    publicPrivacySendRequested ||
    crossChainWithdrawRequested
  const privateDestinationRequested = searchParams.get('privateDestination') === '1'
  const privateFundingDestinationChain = searchParams.get('destinationChain')
  const privateFundingRequestId = searchParams.get('privateFundingRequestId')
  const isPrivateFunding = Boolean(
    privateDestinationRequested &&
    (privateFundingDestinationChain === 'near' ||
      /^\d+$/.test(privateFundingDestinationChain ?? ''))
  )
  const ordinarySwapRequested =
    !crossChainSendRequested && !privateTransferRequested && !isPrivateFunding
  const lockedAssetFlowRequested = isPrivateFunding || privateTransferRequested
  const privateBalanceTransferRequested = Boolean(
    searchParams.get('balanceTransfer') === '1' && lockedAssetFlowRequested
  )
  const nearBalanceWithdrawRequested = Boolean(
    privateTransferRequested &&
    privateBalanceTransferRequested &&
    !crossChainWithdrawRequested &&
    !publicPrivacySendRequested &&
    !isPrivateFunding &&
    privateFundingDestinationChain === 'near'
  )
  const initialShieldSelected =
    input.pathname === '/shield-swap' || searchParams.get('balanceDomain') === 'shield'
  const parsedShieldZecSource = parseShieldSwapZecSourceParam(searchParams.get('shieldZecSource'))
  const amount = searchParams.get('amount') ?? ''
  const isTransferAnalyticsFlow =
    privateTransferRequested ||
    privateBalanceTransferRequested ||
    crossChainSendRequested ||
    isPrivateFunding
  return {
    kind: resolveSwapRouteKind({
      crossChainWithdrawRequested,
      publicPrivacySendRequested,
      privateTransferRequested,
      crossChainSendRequested,
      isPrivateFunding,
      initialShieldSelected
    }),
    crossChainSendRequested,
    requestedSourceAssetId: input.crossChainSend?.sourceAssetId ?? searchParams.get('source'),
    requestedDestinationAssetId:
      input.crossChainSend?.destinationAssetId ?? searchParams.get('destination'),
    requestedSendDestinationChainId: input.crossChainSend?.destinationChainId ?? null,
    requestedCrossChainRecipient: input.crossChainSend?.recipient ?? null,
    requestedCrossChainAmount: input.crossChainSend?.amount ?? null,
    requestedCrossChainSourceMode: searchParams.get('sourceMode'),
    publicPrivacySendRequested,
    crossChainWithdrawRequested,
    privateTransferRequested,
    autoReviewRequested: searchParams.get('review') === '1',
    resumeApprovalId: searchParams.get('resumeApproval'),
    privateTransferRecipient: searchParams.get('recipient') ?? '',
    privateTransferAmount: amount,
    privateDestinationRequested,
    privateFundingRequestId,
    privateFundingDestinationChain,
    privateFundingDestinationAsset: searchParams.get('destinationAsset'),
    privateFundingMinimumRaw: searchParams.get('minimumOutputRaw'),
    privateFundingSuggestedOutputRaw: searchParams.get('suggestedOutputRaw'),
    privateFundingAmount: amount,
    isPrivateFunding,
    ordinarySwapRequested,
    lockedAssetFlowRequested,
    privateBalanceTransferRequested,
    nearBalanceWithdrawRequested,
    balanceAction: privateBalanceTransferRequested
      ? privateTransferRequested
        ? 'Withdraw'
        : 'Deposit'
      : null,
    isTransferAnalyticsFlow,
    transferAnalyticsKind: crossChainSendRequested ? 'transfer' : 'private-transfer',
    initialShieldSelected,
    initialShieldZecSource: parsedShieldZecSource ?? 'intents',
    shieldZecSourceExplicit: parsedShieldZecSource !== null,
    initialFundingSource:
      searchParams.get('fundingSource') === 'transparent' ? 'transparent' : 'shielded',
    maximumRequested: searchParams.get('maximum') === '1',
    legacyShieldSwapRequested:
      ordinarySwapRequested &&
      searchParams.get('balanceDomain') === 'shield' &&
      searchParams.get('fundingSource') === 'shielded' &&
      !searchParams.has('shieldZecSource')
  }
}

export function resolvePrivateSwapRequested(
  intent: Pick<
    SwapRouteIntent,
    | 'crossChainSendRequested'
    | 'privateTransferRequested'
    | 'isPrivateFunding'
    | 'publicPrivacySendRequested'
  >,
  runtime: {
    readonly shieldSwapSelected: boolean
    readonly sourceMode: SwapExecutionMode
  }
): boolean {
  return (
    !intent.crossChainSendRequested &&
    !intent.privateTransferRequested &&
    !intent.isPrivateFunding &&
    !intent.publicPrivacySendRequested &&
    !runtime.shieldSwapSelected &&
    runtime.sourceMode === 'private'
  )
}

export function resolveSwapQuotePurpose(
  intent: Pick<
    SwapRouteIntent,
    | 'crossChainWithdrawRequested'
    | 'publicPrivacySendRequested'
    | 'privateTransferRequested'
    | 'crossChainSendRequested'
    | 'isPrivateFunding'
    | 'privateFundingRequestId'
    | 'ordinarySwapRequested'
  >,
  executionSourceMode: SwapExecutionMode,
  runtime: {
    readonly shieldSwapSelected: boolean
    readonly sourceMode: SwapExecutionMode
  }
): SwapPageQuotePurpose | undefined {
  if (intent.crossChainWithdrawRequested) return 'private-cross-chain-withdraw'
  if (intent.publicPrivacySendRequested) return 'public-private-send'
  if (resolvePrivateSwapRequested(intent, runtime) && executionSourceMode === 'private') {
    return 'private-swap'
  }
  if (intent.privateTransferRequested) return 'private-transfer'
  if (intent.crossChainSendRequested && executionSourceMode === 'private') {
    return 'private-cross-chain-send'
  }
  if (intent.crossChainSendRequested) return 'public-cross-chain-send'
  if (intent.isPrivateFunding) {
    return intent.privateFundingRequestId ? 'confidential-funding' : 'public-private-move'
  }
  if (intent.ordinarySwapRequested) return 'wallet-swap'
  return undefined
}

function resolveSwapRouteKind(input: {
  readonly crossChainWithdrawRequested: boolean
  readonly publicPrivacySendRequested: boolean
  readonly privateTransferRequested: boolean
  readonly crossChainSendRequested: boolean
  readonly isPrivateFunding: boolean
  readonly initialShieldSelected: boolean
}): SwapRouteKind {
  if (input.crossChainWithdrawRequested) return 'cross-chain-withdraw'
  if (input.publicPrivacySendRequested) return 'public-private-send'
  if (input.privateTransferRequested) return 'private-transfer'
  if (input.crossChainSendRequested) return 'cross-chain-send'
  if (input.isPrivateFunding) return 'confidential-funding'
  if (input.initialShieldSelected) return 'shield-swap'
  return 'wallet-swap'
}
