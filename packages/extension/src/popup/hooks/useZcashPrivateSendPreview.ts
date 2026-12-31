import { useEffect, useRef, useState } from 'react'
import type { FeeTier } from '@/config/fee'
import { safeBig } from '@/lib/big'
import { buildZcashPublicPrivateSendPreviewRequest } from '@/services/workflows/send-privately'
import { rheaSwapClient, getRheaSwapIssue } from '@/services/swap/rhea/rhea-swap-client'
import { useTranslation } from '@/i18n'
import {
  SwapQuoteError,
  swapQuoteIssue,
  type SwapQuoteIssue
} from '@/services/swap/swap-quote-error-message'
import { isRheaSwapQuoteFresh, getRheaSwapQuoteDeadline } from '@/services/swap/swap-page-model'
import type { RheaSwapQuoteMode, RheaSwapQuoteView } from '@/core/swap/rhea-quote-view'
import type { FeeCoverageSwapType } from '@/services/send/fee-coverage'

export function useZcashPrivateSendPreview({
  enabled,
  scopeKey,
  sender,
  fundingSource,
  recipient,
  amount,
  available,
  feeTier,
  slippage,
  quoteMode,
  swapType = 'EXACT_INPUT'
}: {
  readonly enabled: boolean
  readonly scopeKey: string
  readonly sender: string
  readonly fundingSource: Parameters<
    typeof buildZcashPublicPrivateSendPreviewRequest
  >[0]['fundingSource']
  readonly recipient: string
  readonly amount: string
  readonly available: string
  readonly feeTier: FeeTier
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly swapType?: FeeCoverageSwapType
}) {
  const [preview, setPreview] = useState<{
    key: string
    quote: RheaSwapQuoteView
    amountRaw: string
  } | null>(null)
  const { t } = useTranslation()
  const [failure, setFailure] = useState<{ key: string; issue: SwapQuoteIssue } | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const key =
    enabled &&
    sender &&
    recipient &&
    safeBig(amount || '0').gt(0) &&
    (swapType === 'EXACT_OUTPUT' || safeBig(amount || '0').lte(available))
      ? JSON.stringify([
          scopeKey,
          fundingSource,
          sender,
          recipient,
          amount,
          feeTier,
          slippage,
          quoteMode,
          swapType
        ])
      : null
  const currentKey = useRef(key)
  currentKey.current = key
  const ready = Boolean(key && preview?.key === key && isRheaSwapQuoteFresh(preview.quote))

  useEffect(() => {
    setPreview(null)
    setFailure(null)
    if (!key) return
    let cancelled = false
    let quoteHandle: string | null = null
    let expiryTimer: number | undefined
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const [source, destination] = await Promise.all([
            rheaSwapClient.listTokens({ direction: 'from', tokenListChainIds: [900010] }),
            rheaSwapClient.listTokens({ direction: 'cross-chain-to', tokenListChainIds: [900010] })
          ])
          if (cancelled || currentKey.current !== key) return
          const request = buildZcashPublicPrivateSendPreviewRequest({
            sourceTokens: source.tokens,
            destinationTokens: destination.tokens,
            amount,
            slippage,
            quoteMode,
            sender,
            fundingSource,
            recipient,
            swapType
          })
          if (!request) throw new Error('Confidential route unavailable')
          const quote = await rheaSwapClient.quote(
            request.request,
            'public-private-send',
            fundingSource
          )
          if (cancelled || currentKey.current !== key) {
            void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
            return
          }
          quoteHandle = quote.quoteHandle
          if (
            !isRheaSwapQuoteFresh(quote) ||
            quote.recipient !== recipient ||
            (swapType === 'EXACT_OUTPUT' && !quote.amountIn)
          )
            throw new SwapQuoteError('expired')
          setPreview({ key, quote, amountRaw: request.amount })
          expiryTimer = window.setTimeout(
            () => {
              if (cancelled || currentKey.current !== key) return
              setPreview(null)
              setFailure({ key, issue: swapQuoteIssue('expired', t) })
              if (quoteHandle) void rheaSwapClient.discard(quoteHandle).catch(() => {})
              quoteHandle = null
            },
            Math.max(0, getRheaSwapQuoteDeadline(quote) - Date.now())
          )
        } catch (cause) {
          if (quoteHandle) {
            void rheaSwapClient.discard(quoteHandle).catch(() => {})
            quoteHandle = null
          }
          if (!cancelled && currentKey.current === key)
            setFailure({ key, issue: getRheaSwapIssue(cause, t) })
        }
      })()
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      if (quoteHandle) void rheaSwapClient.discard(quoteHandle).catch(() => {})
    }
  }, [key, retryCount])

  const issue = failure?.key === key ? failure.issue : null
  return {
    preview: ready ? preview : null,
    error: issue?.message ?? null,
    reason: issue?.reason,
    ready,
    key,
    retry: () => setRetryCount(value => value + 1)
  }
}
