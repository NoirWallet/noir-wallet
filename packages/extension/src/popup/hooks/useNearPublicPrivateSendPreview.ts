import { useCallback, useEffect, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { RheaSwapQuoteView } from '@/core/services/rhea-swap'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import { quotedDebitRaw, type NearIntentsSwapType } from '@/popup/services/near-confidential-send'
import { getRheaSwapErrorMessage, rheaSwapClient } from '@/popup/services/rhea-swap-client'
import {
  buildPublicPrivateSendPreviewRequest,
  createPublicPrivateSendPreviewKey,
  getPublicPrivateSendRouteCost,
  resolvePublicPrivateSendQuotePair
} from '@/popup/services/public-private-send-preview'
import { getEnabledSwapChains } from '@/popup/services/swap-catalog-loading'
import { getRheaSwapQuoteDeadline, isRheaSwapQuoteFresh } from '@/popup/services/swap-page-model'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { useWalletStore } from '@/store/wallet-store'

const CONFIDENTIAL_ROUTE_UNAVAILABLE = 'Confidential route unavailable'

export interface NearPublicPrivateSendPreview {
  readonly key: string
  readonly sourceAmountRaw: string
  readonly quote: RheaSwapQuoteView
  readonly routeCost: string | null
  readonly estimatedReceive: string
}

export function useNearPublicPrivateSendPreview({
  active,
  accountScope,
  asset,
  chain,
  sender,
  recipient,
  amount,
  amountRaw,
  availableRaw,
  availableKnown,
  swapType = 'EXACT_INPUT'
}: {
  readonly active: boolean
  readonly accountScope: ActiveAccountIdentity | null
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly sender: string
  readonly recipient: string
  readonly amount: string
  readonly amountRaw: string | null
  readonly availableRaw: string
  readonly availableKnown: boolean
  readonly swapType?: NearIntentsSwapType
}) {
  const walletId = accountScope?.walletId ?? null
  const accountId = accountScope?.accountId ?? null
  const network = useWalletStore(state => state.currentNetwork)
  const slippage = useSwapPreferences(state => state.slippage)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const endpointKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const portfolio = usePortfolioSnapshot(walletId, accountId, {
    enabled: active,
    autoRefresh: false,
    refreshConfidential: false
  }).model
  const [preview, setPreview] = useState<NearPublicPrivateSendPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const portfolioReady = Boolean(
    portfolio &&
    walletId &&
    accountId &&
    portfolio.scope.keyDomainId === walletId &&
    portfolio.scope.accountId === accountId
  )
  const inputs = {
    network,
    walletId: walletId ?? '',
    accountId: accountId ?? '',
    endpointKey,
    portfolioWalletId: portfolio?.scope.keyDomainId ?? '',
    portfolioAccountId: portfolio?.scope.accountId ?? '',
    assetId: asset.asset.id,
    assetReference: asset.asset.reference,
    assetDecimals: asset.metadata.decimals,
    chainId: chain.chain.id,
    sender,
    recipient,
    amountRaw: amountRaw ?? '',
    amount,
    slippage,
    quoteMode,
    swapType,
    feeSelectionKey: '',
    portfolio,
    chain,
    asset
  }
  const quoteable =
    amountRaw !== null &&
    availableKnown &&
    (swapType === 'EXACT_OUTPUT' || BigInt(amountRaw) <= BigInt(availableRaw))
  const previewKey =
    active &&
    network === 'mainnet' &&
    chain.chain.id === 'near:mainnet' &&
    portfolioReady &&
    Boolean(sender && recipient && quoteable && amountRaw && walletId && accountId)
      ? createPublicPrivateSendPreviewKey(inputs)
      : null
  const latestInputs = useRef(inputs)
  latestInputs.current = inputs
  const currentPreviewKey = useRef(previewKey)
  currentPreviewKey.current = previewKey
  const ready = Boolean(
    previewKey &&
    preview?.key === previewKey &&
    preview.quote.recipient === recipient &&
    isRheaSwapQuoteFresh(preview.quote)
  )

  useEffect(() => {
    if (!previewKey) {
      setPreview(null)
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    let heldQuoteHandle: string | null = null
    let expiryTimer: number | undefined
    setPreview(null)
    setLoading(true)
    setError(null)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const current = latestInputs.current
          const portfolioModel = current.portfolio
          if (!portfolioModel) throw new Error(CONFIDENTIAL_ROUTE_UNAVAILABLE)
          const descriptor = getEnabledSwapChains([current.chain.chain])[0]
          if (!descriptor) throw new Error(CONFIDENTIAL_ROUTE_UNAVAILABLE)
          const [catalog, targets] = await Promise.all([
            rheaSwapClient
              .listTokens({
                direction: 'from',
                tokenListChainIds: [descriptor.tokenListChainId]
              })
              .catch(() => null),
            receiveTargetsClient.getAdditionalTargets({
              keyDomainId: current.walletId,
              accountId: current.accountId
            })
          ])
          if (cancelled || currentPreviewKey.current !== previewKey) return
          if (!targets) throw new Error(CONFIDENTIAL_ROUTE_UNAVAILABLE)
          const pair = resolvePublicPrivateSendQuotePair({
            assetId: current.asset.asset.id,
            chainId: current.chain.chain.id,
            sender: current.sender,
            portfolio: portfolioModel,
            receiveTargets: targets,
            sourceTokens: catalog?.tokens ?? [],
            destinationTokens: catalog?.tokens ?? []
          })
          if (!pair) throw new Error(CONFIDENTIAL_ROUTE_UNAVAILABLE)
          const request = buildPublicPrivateSendPreviewRequest({
            network: current.network,
            walletId: current.walletId,
            accountId: current.accountId,
            endpointKey: current.endpointKey,
            portfolioWalletId: portfolioModel.scope.keyDomainId,
            portfolioAccountId: portfolioModel.scope.accountId,
            assetId: current.asset.asset.id,
            assetReference: current.asset.asset.reference,
            assetDecimals: current.asset.metadata.decimals,
            chainId: current.chain.chain.id,
            sender: current.sender,
            recipient: current.recipient,
            amount: current.amount,
            amountRaw: current.amountRaw,
            slippage: current.slippage,
            quoteMode: current.quoteMode,
            swapType: current.swapType,
            feeSelectionKey: current.feeSelectionKey,
            sourceToken: pair.sourceToken,
            destinationToken: pair.destinationToken
          })
          if (!request || request.key !== previewKey) {
            throw new Error(CONFIDENTIAL_ROUTE_UNAVAILABLE)
          }
          const quote = await rheaSwapClient.quote(request.request, 'public-private-send')
          if (cancelled || currentPreviewKey.current !== previewKey) {
            void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
            return
          }
          if (
            !isRheaSwapQuoteFresh(quote) ||
            quote.recipient !== current.recipient ||
            (current.swapType === 'EXACT_OUTPUT' && !quote.amountIn)
          ) {
            void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
            throw new Error('Quote expired. Try again.')
          }
          heldQuoteHandle = quote.quoteHandle
          const debitRaw = quotedDebitRaw(current.swapType, request.amountRaw, quote.amountIn)
          setPreview({
            key: request.key,
            sourceAmountRaw: debitRaw,
            quote,
            routeCost: getPublicPrivateSendRouteCost({
              amountInRaw: debitRaw,
              estimatedOutRaw: quote.estimatedOut,
              decimals: current.asset.metadata.decimals
            }),
            estimatedReceive: formatBaseUnitDecimalAmount(
              quote.estimatedOut,
              current.asset.metadata.decimals
            )
          })
          setLoading(false)
          expiryTimer = window.setTimeout(
            () => {
              if (cancelled || currentPreviewKey.current !== previewKey) return
              setPreview(null)
              setError('Quote expired. Try again.')
              if (heldQuoteHandle) void rheaSwapClient.discard(heldQuoteHandle).catch(() => {})
              heldQuoteHandle = null
            },
            Math.max(0, getRheaSwapQuoteDeadline(quote) - Date.now())
          )
        } catch (cause) {
          if (cancelled || currentPreviewKey.current !== previewKey) return
          setPreview(null)
          setLoading(false)
          setError(getRheaSwapErrorMessage(cause))
        }
      })()
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      if (heldQuoteHandle) void rheaSwapClient.discard(heldQuoteHandle).catch(() => {})
    }
  }, [previewKey, retryCount])

  const retry = useCallback(() => setRetryCount(count => count + 1), [])
  const reportUnavailable = useCallback(() => setError('Quote unavailable. Try again.'), [])
  return {
    key: previewKey,
    preview,
    ready,
    loading,
    error,
    retry,
    reportUnavailable
  }
}
