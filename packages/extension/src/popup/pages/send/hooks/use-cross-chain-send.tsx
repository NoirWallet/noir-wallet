import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { confidentialFeeCoverageAmounts } from '@/services/confidential/near-confidential-send'
import type { ConfidentialFeeCoverageMode } from '@/popup/components/transaction/ConfidentialFeeCoverage'
import {
  buildCrossChainSendNetworkOptions,
  createCrossChainSendCapabilities,
  getCrossChainSendDestinationCandidates,
  getCrossChainSendRouteCost,
  getCrossChainSendWalletAssetId,
  isCrossChainSendRecipientValid,
  listPublicSendRouteChains,
  resolveCrossChainSendDraft,
  resolveCrossChainSendRouteAssetDisplay
} from '@/services/send/cross-chain-send-assets'
import { getEnabledSwapChains } from '@/services/swap/swap-catalog-loading'
import {
  loadEvmSendDestinationCatalogs,
  readEvmSendDestinationSupport
} from '@/services/send/evm-send-catalog'
import { nearGasStationPreviewFundingAmount } from '@/popup/pages/gas-station/gas-panel'
import {
  previewSwapFormEvmTier,
  swapFormEvmTierMaximumFeeWei
} from '@/services/swap/swap-network-fee'
import { resolveSwapSourceExecutionTarget } from '@/services/swap/swap-page-model'
import { usePublicSendFee, usePublicSendGasBalance } from './use-public-send-fee'
import { usePublicSendRecipient } from './use-public-send-recipient'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import type { CrossChainSendDraft } from '@/services/send/cross-chain-send-assets'

const CROSS_CHAIN_SEND_CAPABILITIES = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export function useCrossChainSend(options: {
  readonly draft: CrossChainSendDraft & { walletId: string; accountId: string }
  readonly originPath: string | null
  readonly localDestinations?: readonly {
    option: { id: string; name: string; icon: string }
    onSelect: () => void | Promise<void>
  }[]
  readonly onReturn: (draft: CrossChainSendDraft, action: 'network' | 'asset' | 'shield') => void
}) {
  const { t } = useTranslation()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const [destinationChainId, setDestinationChainId] = useState(options.draft.destinationChainId)
  const [destinationAssetId, setDestinationAssetId] = useState(options.draft.destinationAssetId)
  const [feeCoverage, setFeeCoverage] = useState<ConfidentialFeeCoverageMode>('deduct')
  const publicSendRouteChains = useMemo(
    () => listPublicSendRouteChains(activeAccount?.networks ?? []),
    [activeAccount]
  )
  const sendDestinationCandidates = useMemo(
    () =>
      getCrossChainSendDestinationCandidates({
        sourceChainId: options.draft.sourceAssetId.split('/')[0],
        chains: publicSendRouteChains,
        enabledChainIds: publicSendRouteChains.map(network => network.chain.id),
        capabilities: CROSS_CHAIN_SEND_CAPABILITIES,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      }),
    [options.draft.sourceAssetId, publicSendRouteChains]
  )
  const selectedDestination = sendDestinationCandidates.find(
    item => item.chain.chain.id === destinationChainId
  )
  const destinationApiChainId = selectedDestination?.descriptor.apiChainId ?? null
  const draft = resolveCrossChainSendDraft({
    network: currentNetwork,
    walletId,
    accountId,
    draft: options.draft
  })
  const publicCover = feeCoverage === 'cover'
  const config = useMemo(
    () => ({
      purpose: 'public-cross-chain-send' as const,
      sourceMode: 'main' as const,
      destinationMode: 'main' as const,
      sourceAssetId: options.draft.sourceAssetId,
      destinationAssetId,
      destinationChain: destinationApiChainId,
      destinationMatch: 'cross-chain' as const,
      recipient: options.draft.recipient,
      amount: options.draft.amount,
      autoReview: false,
      maximum: false,
      customRecipient: true,
      crossChainSend: true,
      originPath: options.originPath,
      resultActionName: 'Cross-chain Send',
      allowCombinedApproval: true,
      allowGasStation: true,
      ...(publicCover
        ? { swapType: 'EXACT_OUTPUT' as const, confidentiality: 'basic' as const }
        : {})
    }),
    [destinationApiChainId, destinationAssetId, options.draft, options.originPath, publicCover]
  )
  const flow = useLockedQuoteFlow(config, Boolean(draft))
  const { state } = flow
  const {
    formFee,
    feeTier,
    formFeeEdit,
    savedFeeTier,
    selectFormFee,
    sourceNetworkFee,
    formAppFee,
    activeQuote,
    quotedSourceRaw
  } = usePublicSendFee(
    flow,
    draft ? 'public-cross-chain-send' : null,
    publicCover ? 'basic' : undefined
  )
  const sourceChain = publicSendRouteChains.find(
    item => item.chain.id === options.draft.sourceAssetId.split('/')[0]
  )
  const sourceDescriptor = sourceChain ? getEnabledSwapChains([sourceChain.chain])[0] : undefined
  const [destinationCatalogRevision, setDestinationCatalogRevision] = useState(0)
  const [destinationCatalogReady, setDestinationCatalogReady] = useState(false)
  useEffect(() => {
    if (!sourceChain || currentNetwork !== 'mainnet') {
      setDestinationCatalogReady(true)
      return
    }
    let cancelled = false
    setDestinationCatalogReady(false)
    void loadEvmSendDestinationCatalogs({
      sourceChain: sourceChain.chain,
      destinationChains: sendDestinationCandidates.map(item => item.chain.chain)
    }).then(() => {
      if (!cancelled) setDestinationCatalogReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [currentNetwork, destinationCatalogRevision, sendDestinationCandidates, sourceChain])
  const destinationSupport = useMemo(
    () =>
      new Map(
        sendDestinationCandidates.map(item => [
          item.chain.chain.id,
          readEvmSendDestinationSupport({
            sourceAssetId: options.draft.sourceAssetId,
            sourceToken: state.tokenIn,
            destinationChainId: item.chain.chain.id,
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES
          })
        ])
      ),
    [destinationCatalogReady, options.draft.sourceAssetId, sendDestinationCandidates, state.tokenIn]
  )
  const destinationOptions = buildCrossChainSendNetworkOptions({
    source:
      sourceChain && sourceDescriptor
        ? { chain: sourceChain.chain, descriptor: sourceDescriptor }
        : null,
    candidates: sendDestinationCandidates.map(({ chain, descriptor }) => ({
      chain: chain.chain,
      descriptor
    })),
    destination:
      selectedDestination && selectedDestination.descriptor
        ? {
            chain: selectedDestination.chain.chain,
            descriptor: selectedDestination.descriptor
          }
        : null,
    support: destinationSupport
  })
  const formRouteCost =
    activeQuote && flow.liveQuoteRequest && state.tokenIn && state.tokenOut && quotedSourceRaw
      ? getCrossChainSendRouteCost({
          source: state.tokenIn,
          destination: state.tokenOut,
          amountInRaw: quotedSourceRaw,
          estimatedOutRaw: activeQuote.estimatedOut
        })
      : undefined
  const reviewRouteCost =
    state.review && state.tokenIn && state.tokenOut
      ? getCrossChainSendRouteCost({
          source: state.tokenIn,
          destination: state.tokenOut,
          amountInRaw: state.review.amountIn,
          estimatedOutRaw: state.review.estimatedOut
        })
      : null
  const routeCost = state.viewStep === 'review' ? reviewRouteCost : formRouteCost
  const executionTarget =
    state.review && state.tokenIn
      ? resolveSwapSourceExecutionTarget({
          review: state.review,
          prepared: state.preparedTransfer,
          tokenIn: state.tokenIn,
          approvalPending: Boolean(state.pendingApproval)
        })
      : null
  const routeDisplay = resolveCrossChainSendRouteAssetDisplay({
    network: currentNetwork,
    sourceAssetId: options.draft.sourceAssetId,
    destinationAssetId,
    destinationChainId
  })
  const recipient = state.recipientAddress || options.draft.recipient
  const recipientError = isZecToken(state.tokenOut)
    ? recipient && !isZcashPaymentAddress(recipient, currentNetwork)
      ? t('swap.invalidAddress')
      : null
    : state.tokenOut && recipient && !isCrossChainSendRecipientValid(state.tokenOut, recipient)
      ? t('swap.invalidAddress')
      : null
  const { recipientNetworkSupported, selectRecipient } = usePublicSendRecipient(
    flow,
    flow.walletSourcesScope
  )
  const coverageAmounts = confidentialFeeCoverageAmounts({
    entered: state.amountIn || options.draft.amount,
    quotedReceive: state.amountOut,
    exactInput: feeCoverage === 'deduct'
  })
  const combinedLimit = state.pendingApproval?.combined?.limit
  const combinedFeeAsset =
    state.preparedTransfer?.family === 'evm'
      ? state.preparedTransfer.source.networkFeeAsset
      : flow.walletOwnedSource?.family === 'evm'
        ? flow.walletOwnedSource.networkFeeAsset
        : null
  const combinedNetworkFee =
    combinedLimit && combinedFeeAsset
      ? {
          amount: formatBaseUnitAmount(
            (combinedLimit.approvalFeeWei + combinedLimit.swapFeeWei).toString(),
            combinedFeeAsset.metadata.decimals
          ),
          symbol: combinedFeeAsset.metadata.symbol
        }
      : undefined
  const payAtMost =
    feeCoverage === 'cover' && state.quote?.amountIn && state.tokenIn
      ? {
          value: formatBaseUnitDecimalAmount(state.quote.amountIn, state.tokenIn.decimals),
          symbol: formatSymbol(state.tokenIn.symbol)
        }
      : undefined
  const reviewMatchesRequest = Boolean(
    state.quote &&
    state.review &&
    state.quote.quoteHandle === state.review.quoteHandle &&
    flow.liveQuoteRequest?.key &&
    state.quoteKey === flow.liveQuoteRequest.key
  )
  const reviewedQuoteReady =
    reviewMatchesRequest &&
    !flow.quoteExpired &&
    (flow.quoteAccepted || Boolean(flow.quoteAcceptanceLabel))
  const destinationNetworksLoading = Boolean(selectedDestination) && !destinationCatalogReady
  const selectedDestinationSupport = selectedDestination
    ? destinationSupport.get(selectedDestination.chain.chain.id)
    : undefined
  const destinationCatalogError =
    !destinationNetworksLoading &&
    selectedDestination &&
    !state.tokenOut &&
    selectedDestinationSupport?.status === 'unknown'
      ? t('swap.networkLoadFailed')
      : null
  const destinationTokenMissing = Boolean(
    selectedDestination &&
    state.tokenIn &&
    !state.tokenOut &&
    !flow.swap.destinationTokensLoading &&
    !destinationNetworksLoading &&
    !destinationCatalogError
  )
  const sourceUnavailable =
    Boolean(options.draft.sourceAssetId) &&
    !state.tokenIn &&
    !flow.swap.areTokensLoading &&
    !flow.swap.catalogError
  const inputQuoteError = sourceUnavailable
    ? t('swap.sourceUnavailableForSend')
    : destinationCatalogError
      ? destinationCatalogError
      : destinationTokenMissing
        ? `${formatSymbol(state.tokenIn?.symbol ?? '')} is not available on ${selectedDestination?.chain.chain.displayName ?? 'this network'}. Choose another network.`
        : state.quoteError
  const maxDisabled =
    !recipient || !flow.walletOwnedSource || flow.maximum.selectableAmount === null
  const maxDisabledReason =
    flow.walletOwnedSource && BigInt(flow.walletOwnedSource.asset.balance.availableRaw) === 0n
      ? t('swap.noBalance')
      : !recipient
        ? t('swap.maxAddress')
        : t('swap.maxUnavailable')
  const previewFormEvmFee =
    formFee.evm && flow.walletOwnedSource?.family === 'evm'
      ? previewSwapFormEvmTier(
          formFee.evm,
          feeTier,
          flow.walletOwnedSource.networkFeeAsset.metadata.decimals
        )
      : formFee.evm
  const previewFormNearFundingAmount =
    formFee.near && flow.walletOwnedSource?.family === 'near'
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: flow.walletOwnedSource.networkFeeAsset.balance.availableRaw,
          nativePrincipal:
            flow.walletOwnedSource.asset.asset.kind === 'native' ? (quotedSourceRaw ?? '0') : '0',
          maximumNetworkFee: formFee.near.maximumNetworkFee,
          storageReserve: formFee.near.storageReserve,
          attachedDeposits: formFee.near.attachedDeposits
        })
      : null
  const reviewStationFeeRaw =
    flow.walletOwnedSource?.family === 'near'
      ? state.signingReview?.kind === 'batch'
        ? nearGasStationPreviewFundingAmount({
            nativeBalance: flow.walletOwnedSource.networkFeeAsset.balance.availableRaw,
            nativePrincipal:
              flow.walletOwnedSource.asset.asset.kind === 'native'
                ? (state.review?.amountIn ?? '0')
                : '0',
            maximumNetworkFee: state.signingReview.review.networkFeeYocto,
            storageReserve: state.signingReview.review.storageReserveYocto,
            attachedDeposits: state.signingReview.review.attachedDepositsYocto
          })
        : state.preparedTransfer?.family === 'near'
          ? (state.preparedTransfer.review.graph.root.intent?.networkFee?.amountRaw ??
            state.preparedTransfer.review.graph.root.intent?.feeLimit?.amountRaw ??
            null)
          : null
      : flow.walletOwnedSource?.family === 'evm'
        ? state.preparedTransfer?.family === 'evm' &&
          state.preparedTransfer.review.review.summary.schema === 'evm.transaction.v1'
          ? state.preparedTransfer.review.review.summary.fields.maximumFeeWei
          : (previewFormEvmFee?.amountRaw ?? null)
        : null
  const stationFeeAmountRaw =
    flow.walletOwnedSource?.family === 'near'
      ? (previewFormNearFundingAmount ?? reviewStationFeeRaw)
      : (previewFormEvmFee?.amountRaw ?? reviewStationFeeRaw)
  const { stationFee, gasBalanceNotice } = usePublicSendGasBalance(
    flow,
    formFee.loading,
    stationFeeAmountRaw,
    previewFormEvmFee?.feeEstimate.l1FeeWei ?? null,
    flow.walletOwnedSource?.family === 'near'
      ? (previewFormNearFundingAmount ?? reviewStationFeeRaw)
      : formFee.evm
        ? (swapFormEvmTierMaximumFeeWei(formFee.evm)?.standard ?? null)
        : reviewStationFeeRaw
  )
  const sourceAccountName = flow.walletOwnedSource
    ? (activeAccount?.accountDisplayName ?? undefined)
    : undefined
  const sourceDomain = flow.walletOwnedSource ? ('public' as const) : undefined
  const sourceNetwork = flow.walletOwnedSource?.chain.chain.displayName
  const retryCatalog = () => {
    setDestinationCatalogRevision(value => value + 1)
    flow.swap.retryTokenCatalog()
  }
  const onRetryQuote = destinationCatalogError
    ? retryCatalog
    : sourceUnavailable
      ? retryCatalog
      : state.quoteError && flow.quoteRetryable && flow.liveQuoteRequest
        ? flow.retryQuote
        : undefined

  const returnToSend = (action: 'network' | 'asset' | 'shield') => {
    if (!draft) return
    const sourceChainId = options.draft.sourceAssetId.split('/')[0]
    const nextDestinationChainId = action === 'network' ? sourceChainId : destinationChainId
    const nextDestinationAssetId =
      action === 'network'
        ? options.draft.sourceAssetId
        : state.tokenOut
          ? getCrossChainSendWalletAssetId(state.tokenOut)
          : destinationAssetId
    options.onReturn(
      {
        sourceAssetId: options.draft.sourceAssetId,
        destinationAssetId:
          nextDestinationAssetId?.split('/')[0] === nextDestinationChainId
            ? nextDestinationAssetId
            : null,
        destinationChainId: nextDestinationChainId,
        recipient: state.recipientAddress || options.draft.recipient,
        amount: state.amountIn || options.draft.amount
      },
      action
    )
  }

  const selectDestination = (chainId: string) => {
    const local = options.localDestinations?.find(
      item => item.option.id === chainId || item.option.id === destinationApiChainId
    )
    if (
      local &&
      (chainId === local.option.id || selectedDestination?.descriptor.apiChainId === chainId)
    ) {
      void local.onSelect()
      return
    }
    if (sourceDescriptor && chainId === sourceDescriptor.apiChainId) {
      returnToSend('network')
      return
    }
    const destination = sendDestinationCandidates.find(
      item => item.descriptor.apiChainId === chainId
    )
    if (!destination) return
    setDestinationChainId(destination.chain.chain.id)
    setDestinationAssetId(null)
    flow.swap.clearTokenOutForFlow()
  }

  return {
    draft,
    flow,
    state,
    destinationOptions: [
      ...destinationOptions,
      ...(options.localDestinations ?? [])
        .map(item => item.option)
        .filter(option => !destinationOptions.some(existing => existing.id === option.id))
    ],
    selectedDestinationChainId: destinationApiChainId ?? destinationChainId,
    routeCost,
    formRouteCost,
    reviewRouteCost,
    executionTarget,
    routeDisplay,
    recipientError,
    quoteError: inputQuoteError,
    destinationNetworksLoading,
    maxDisabled,
    maxDisabledReason,
    onRetryQuote,
    retryCatalog,
    previewFormEvmFee,
    previewFormNearFundingAmount,
    stationFee,
    gasBalanceNotice,
    sourceAccountName,
    sourceDomain,
    sourceNetwork,
    walletId,
    accountId,
    recipientNetworkSupported,
    selectRecipient,
    feeCoverage,
    setFeeCoverage,
    coverageAmounts,
    formFee,
    formFeeEdit,
    selectFormFee,
    activeQuote,
    formAppFee,
    feeTier,
    zcashFeeTier: savedFeeTier,
    sourceNetworkFee,
    combinedNetworkFee,
    payAtMost,
    reviewedQuoteReady,
    selectDestination,
    returnToSend
  }
}
