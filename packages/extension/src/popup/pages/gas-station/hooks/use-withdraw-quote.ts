import { useEffect, useState } from 'react'
import type { QuoteResult } from '@/services/clients/near-intents/one-click/intents-api'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { selectGasStationDepositTarget, useGasStationChainStore } from '@/store/gas-station-store'
import type { Network } from '@/types'
import type { GasStationWithdrawAsset } from '@/services/gas-station/withdraw-assets'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { gasStationWithdrawAmountRaw } from '@/core/gas-station/withdrawal-amount'
import {
  fetchGasStationWithdrawQuote,
  resolveGasStationWithdrawPair
} from '@/services/gas-station/withdraw-quote'

export function useWithdrawQuote(input: {
  readonly open: boolean
  readonly network: Network
  readonly catalog: readonly SwapToken[]
  readonly catalogLoading: boolean
  readonly chain: GasStationChain | undefined
  readonly asset: GasStationWithdrawAsset | undefined
  readonly amount: string
  readonly recipient: string
}) {
  const origin = useGasStationChainStore(state =>
    selectGasStationDepositTarget(state, input.network)
  )
  const [quoteState, setQuoteState] = useState<{ key: string; quote: QuoteResult } | null>(null)
  const [quoteLoadingKey, setQuoteLoadingKey] = useState<string | null>(null)
  const [quoteError, setQuoteError] = useState<{ key: string; message: string } | null>(null)
  const amountRaw = gasStationWithdrawAmountRaw(input.amount)
  const pair =
    input.catalog.length > 0 && input.asset
      ? resolveGasStationWithdrawPair({
          network: input.network,
          catalog: input.catalog,
          origin,
          chain: input.asset.kind === 'stablecoin' ? input.chain : undefined,
          token: input.asset.kind === 'stablecoin' ? input.asset.token : null,
          assetId: input.asset.kind === 'asset' ? input.asset.assetId : null,
          recipient: input.recipient
        })
      : null
  const quoteKey = JSON.stringify([
    input.open,
    input.network,
    origin?.protocolId,
    origin?.recipient,
    input.asset?.key,
    input.amount,
    amountRaw,
    input.recipient,
    pair?.origin.assetId,
    pair?.destination.assetId
  ])
  const shownQuote =
    quoteState?.key === quoteKey &&
    Date.parse(quoteState.quote.quoteSuccessResult?.quote.deadline ?? '') > Date.now()
      ? quoteState.quote.quoteSuccessResult?.quote
      : null
  const quoteEligible = Boolean(input.open && pair && amountRaw)
  const quoteLoading = Boolean(
    (input.open && amountRaw && input.catalogLoading) ||
    (quoteEligible &&
      !shownQuote &&
      quoteError?.key !== quoteKey &&
      (quoteLoadingKey === quoteKey || quoteState?.key !== quoteKey))
  )

  useEffect(() => {
    if (!quoteEligible) return
    const controller = new AbortController()
    setQuoteLoadingKey(quoteKey)
    const timer = window.setTimeout(() => {
      void fetchGasStationWithdrawQuote({
        network: input.network,
        catalog: input.catalog,
        origin,
        chain: input.asset?.kind === 'stablecoin' ? input.chain : undefined,
        token: input.asset?.kind === 'stablecoin' ? input.asset.token : null,
        assetId: input.asset?.kind === 'asset' ? input.asset.assetId : null,
        recipient: input.recipient,
        amount: input.amount,
        signal: controller.signal
      })
        .then(quote => {
          if (controller.signal.aborted) return
          if (quote.quoteStatus === 'error') {
            setQuoteError({ key: quoteKey, message: quote.message ?? 'Quote unavailable' })
          } else if (
            quote.quoteSuccessResult &&
            !quote.quoteSuccessResult.quote.depositMemo &&
            Date.parse(quote.quoteSuccessResult.quote.deadline) > Date.now()
          ) {
            setQuoteState({ key: quoteKey, quote })
            setQuoteError(null)
          } else {
            setQuoteError({ key: quoteKey, message: 'Withdrawal quote unavailable' })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setQuoteError({ key: quoteKey, message: 'Withdrawal quote unavailable' })
        })
        .finally(() => {
          if (!controller.signal.aborted)
            setQuoteLoadingKey(current => (current === quoteKey ? null : current))
        })
    }, 350)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // Quote inputs are encoded in quoteKey. Catalog identity changes alone must not restart a quote.
  }, [quoteEligible, quoteKey])

  return {
    amountRaw,
    shownQuote,
    quoteLoading,
    quoteError:
      quoteError?.key === quoteKey
        ? quoteError.message
        : input.open &&
            amountRaw &&
            input.recipient &&
            input.asset &&
            !input.catalogLoading &&
            !pair
          ? 'Withdrawal quote unavailable'
          : null,
    quoteReady: Boolean(shownQuote)
  }
}

export function useWithdrawCatalog(open: boolean) {
  const [catalog, setCatalog] = useState<readonly SwapToken[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setCatalogLoading(true)
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        if (!cancelled) setCatalog(tokens)
      })
      .catch(() => {
        if (!cancelled) setCatalog([])
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])
  return { catalog, catalogLoading }
}
