import { useEffect } from 'react'
import { classifyError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  cancelNativeZecNearIntentsSwap,
  prepareNativeZecNearIntentsSwap,
  type NativeZecNearIntentsSwapReview
} from '@/popup/pages/swap/client/native-zec-swap-client'
import {
  getSwapQuoteFailureMessage,
  isSwapQuoteTimeout,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/services/swap/providers/rhea/quote-errors'
import {
  publishSwapPageFields,
  readSwapPageRefs,
  readSwapPageState,
  setSwapPageState,
  useSwapPageStore
} from '@/popup/pages/swap/swap-page-store'
import { cancelPublicNativeQuote } from './use-rhea-swap-quote'

const QUOTE_DEBOUNCE_MS = 800
const QUOTE_EXPIRY_BUFFER_MS = 5_000

export function useNativeZecSwapQuote({
  setAmountOut,
  setDepositAddress,
  setQuoteError,
  setIsQuoting
}: {
  readonly setAmountOut: (amount: string) => void
  readonly setDepositAddress: (address: string) => void
  readonly setQuoteError: (message: string | null) => void
  readonly setIsQuoting: (quoting: boolean) => void
}) {
  const nativeNearIntentsQuote = useSwapPageStore(state => state.nativeNearIntentsQuote)
  const page = readSwapPageState()
  const request = page.nativeNearIntentsRequest
  const effectiveWalletId = page.effectiveWalletId
  const effectiveAccountId = page.effectiveAccountId
  const onExpire = page.handleNativeNearIntentsQuoteExpiry
  const outputDecimals = page.swap?.tokenOut?.decimals
  const active = Boolean(page.shieldNativeZecSwap && page.swap?.isZecSource)
  const expiryActive = active || page.nativeNearIntentsRoute
  const pauseExpiry = Boolean(page.isSending || page.viewStep === 'review')
  const { nativeNearIntentsSubmittingQuoteId: submittingQuoteId, quoteRequestSequence } =
    readSwapPageRefs()
  const setNativeNearIntentsQuote = (
    quote: { readonly key: string; readonly review: NativeZecNearIntentsSwapReview } | null
  ) => setSwapPageState({ nativeNearIntentsQuote: quote })
  const setQuoteRetryable = (quoteRetryable: boolean) => setSwapPageState({ quoteRetryable })
  const requestKey = request?.key ?? null
  useEffect(() => {
    // The public best-price quote is owned by the RHEA quote hook.
    if (!active) {
      if (readSwapPageState().swapQuoteProvider !== 'near-intents') setNativeNearIntentsQuote(null)
      return
    }
    cancelPublicNativeQuote()
    const sequence = ++quoteRequestSequence.current
    const request = useSwapPageStore.getState().nativeNearIntentsRequest
    setNativeNearIntentsQuote(null)
    setAmountOut('')
    setDepositAddress('')
    setQuoteError(null)
    setQuoteRetryable(false)
    if (!request) {
      setIsQuoting(false)
      return
    }
    setIsQuoting(true)
    let disposed = false
    let preparedQuoteId: string | null = null
    const timer = window.setTimeout(() => {
      void prepareNativeZecNearIntentsSwap(request.input)
        .then(review => {
          preparedQuoteId = review.quoteId
          if (disposed || sequence !== quoteRequestSequence.current) {
            void cancelNativeZecNearIntentsSwap(review.quoteId).catch(() => {})
            return
          }
          if (
            outputDecimals === undefined ||
            review.destination.assetId !== request.input.destination.assetId ||
            review.destination.protocolAssetId !== request.input.destination.protocolAssetId ||
            review.quoteBinding.recipientType !== request.input.recipientType ||
            review.quoteBinding.fundingSource !== request.input.fundingSource
          ) {
            void cancelNativeZecNearIntentsSwap(review.quoteId).catch(() => {})
            setQuoteError('Swap quote changed. Try again.')
            setQuoteRetryable(true)
            return
          }
          setNativeNearIntentsQuote({ key: request.key, review })
          setAmountOut(formatBaseUnitDecimalAmount(review.expectedOutputRaw, outputDecimals))
          setDepositAddress(review.depositAddress)
        })
        .catch(error => {
          if (disposed || sequence !== quoteRequestSequence.current) return
          const projected = getSwapQuoteFailureMessage(error)
          setQuoteError(
            isSwapQuoteTimeout(error) || projected === SWAP_QUOTE_DISPLAY_ERROR
              ? SWAP_QUOTE_DISPLAY_ERROR
              : (projected ?? classifyError(error).userMessage)
          )
          setQuoteRetryable(true)
          logger.warn(
            '[Swap] Intents quote failed',
            effectiveWalletId ?? undefined,
            effectiveAccountId ?? undefined,
            error
          )
        })
        .finally(() => {
          if (!disposed && sequence === quoteRequestSequence.current) setIsQuoting(false)
        })
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      if (preparedQuoteId && submittingQuoteId.current !== preparedQuoteId)
        void cancelNativeZecNearIntentsSwap(preparedQuoteId).catch(() => {})
    }
  }, [
    active,
    requestKey,
    outputDecimals,
    quoteRequestSequence,
    setQuoteRetryable,
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setIsQuoting,
    effectiveWalletId,
    effectiveAccountId
  ])
  const nativeNearIntentsQuoteReady = Boolean(
    requestKey &&
    nativeNearIntentsQuote &&
    nativeNearIntentsQuote.key === requestKey &&
    nativeNearIntentsQuote.review.expiresAt > Date.now() + QUOTE_EXPIRY_BUFFER_MS
  )
  useEffect(() => {
    if (
      !expiryActive ||
      !nativeNearIntentsQuote ||
      nativeNearIntentsQuote.key !== requestKey ||
      pauseExpiry ||
      !onExpire
    )
      return
    const remaining = nativeNearIntentsQuote.review.expiresAt - Date.now() - QUOTE_EXPIRY_BUFFER_MS
    const timer = window.setTimeout(onExpire, Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [expiryActive, nativeNearIntentsQuote, requestKey, pauseExpiry, onExpire])

  publishSwapPageFields({ nativeNearIntentsQuoteReady }, ['nativeNearIntentsQuoteReady'])
}
