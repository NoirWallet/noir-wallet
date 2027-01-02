import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type {
  OmniAccountResult,
  OmniPaymentTransaction,
  RheaSwapQuoteView,
  RheaSwapReviewView
} from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { getRheaSwapErrorMessage, rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { isOmniTrade, resolveMcaWallet } from '@/services/clients/crosschain-dex/protocol'
import { assertSwapReviewMatchesRequest } from '@/services/swap/swap-network-fee'
import { isSwapRouteUnavailable } from '@/services/swap/swap-quote-error-message'
import type { OmniAccountAction, RheaSwapQuoteRequest } from '@/core/swap/rhea-swap-request'

const ROUTE_RETRIES = 3

export interface FinalizedOmniTrade {
  quote: RheaSwapQuoteView
  review: RheaSwapReviewView
}

interface AccountState {
  handle: string
  result?: OmniAccountResult
  payment?: OmniPaymentTransaction
  busy?: OmniAccountAction['kind'] | 'sign'
  retry?: number
  error?: string
  manual?: boolean
}

function failedAttempt(
  { handle, payment, result, retry = 0 }: AccountState,
  error: unknown
): AccountState {
  const progress = result?.kind === 'creating' || result?.kind === 'upgrading' ? result : undefined
  const recovery = { handle, payment, result: progress }
  if (retry < ROUTE_RETRIES && isSwapRouteUnavailable(error))
    return { ...recovery, retry: retry + 1 }
  return { ...recovery, error: getRheaSwapErrorMessage(error) }
}

export function useOmniTrade(
  scope: string | null,
  request: RheaSwapQuoteRequest | undefined,
  onFinalized: (trade: FinalizedOmniTrade) => void
) {
  const [state, setState] = useState<AccountState | null>(null)
  const active = useRef<AccountState | null>(null)
  const finalized = useRef<{ handle: string; original: string } | null>(null)
  const update = useCallback((next: AccountState | null) => {
    active.current = next
    setState(next)
  }, [])
  useLayoutEffect(() => {
    update(null)
    return () => {
      active.current = null
    }
  }, [scope, update])

  const resolve = useCallback(
    async (current: AccountState, action: OmniAccountAction) => {
      if (active.current !== current || current.busy || !request) return
      const pending = { ...current, busy: action.kind, error: undefined, manual: false }
      update(pending)
      try {
        const result = await rheaSwapClient.omniAccount(current.handle, action)
        if (active.current !== pending) return
        if (result.kind === 'ready') {
          const { quote } = result
          if (
            !isOmniTrade(quote.router) ||
            result.sender !== resolveMcaWallet(request)?.sender ||
            quote.recipient !== request.recipient ||
            request.swapType !== undefined ||
            (quote.amountIn ?? request.amountIn) !== request.amountIn
          )
            throw new Error('RHEA Swap quote does not match its request')
        }
        update({
          handle: current.handle,
          result,
          payment:
            result.kind === 'creating'
              ? result.transaction
              : result.kind === 'create'
                ? undefined
                : current.payment,
          manual: result.kind === 'upgrading' && current.result?.kind === 'upgrading'
        })
      } catch (error) {
        if (active.current === pending) update(failedAttempt(current, error))
      }
    },
    [request, update]
  )

  const poll = useEffectEvent((current: AccountState) => void resolve(current, { kind: 'check' }))
  useEffect(() => {
    if (!state || state.busy || state.manual || state.error) return
    const kind = state.result?.kind
    if (!state.retry && kind !== 'creating' && kind !== 'upgrading') return
    const delay = state.retry ? 3_000 : kind === 'creating' ? 10_000 : 30_000
    const timer = window.setTimeout(() => poll(state), delay)
    return () => window.clearTimeout(timer)
  }, [state])

  const confirm = async () => {
    if (
      !state ||
      active.current !== state ||
      state.busy ||
      !request ||
      state.result?.kind !== 'ready'
    )
      return
    const { quote, payloadFingerprint } = state.result
    if (!isRheaSwapQuoteFresh(quote)) return
    const pending = { ...state, busy: 'sign' as const }
    update(pending)
    try {
      const review = await rheaSwapClient.confirmOmniTrade(quote.quoteHandle, payloadFingerprint)
      if (active.current !== pending) return
      assertSwapReviewMatchesRequest(review, {
        quote,
        swapType: 'EXACT_INPUT',
        requestedAmount: request.amountIn
      })
      finalized.current = { handle: quote.quoteHandle, original: state.handle }
      update(null)
      onFinalized({ quote, review })
    } catch (error) {
      if (active.current === pending) update(failedAttempt(state, error))
    }
  }

  return {
    start(handle: string) {
      if (!scope || active.current || !request) return
      const initial = {
        handle: finalized.current?.handle === handle ? finalized.current.original : handle
      }
      active.current = initial
      void resolve(initial, { kind: 'check' })
    },
    dialog: state && {
      result: state.result,
      payment: state.payment,
      error: state.error,
      manual: state.manual,
      busy: state.busy,
      retryLabel: state.retry ? `${state.retry}/${ROUTE_RETRIES}` : undefined,
      onAction: (action: OmniAccountAction) => void resolve(state, action),
      onConfirm: () => void confirm(),
      onCancel: () => {
        if (state.result?.kind === 'ready' && !state.busy) {
          void rheaSwapClient.discard(state.result.quote.quoteHandle).catch(() => {})
        }
        update(null)
      }
    }
  }
}
