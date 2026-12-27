import { useCallback, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useNavigate } from '@/popup/provider/Router'
import { useApprovalRestore } from '@/popup/hooks/useSwapApprovalContinuation'
import { useSwapPreferences } from '@/store/swap-store'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import {
  resolveSwapBalanceDomain,
  swapSearchWithDomain,
  type SwapBalanceDomain
} from '@/popup/pages/swap/swap-route'
import { resolveSwapEntry } from '@/services/workflows/shield-swap'
import {
  parseShieldSwapZecSourceParam,
  resolveDefaultShieldZecSource
} from '@/services/shield/swap-zec-sources'
import { resolveSharedSwapPair } from '@/services/swap/swap-token-selection'
import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import type { PrivateSwapPath, SwapPageState } from '@/popup/pages/swap/swap-state'

export function useSwapMode(
  available: readonly SwapBalanceDomain[],
  shieldDefault: {
    readonly confidentialAvailable: boolean
    readonly nativeZecAvailable: boolean
    readonly enabledChains: readonly ChainDefinition[] | undefined
  }
) {
  const [params] = useSearchParams()
  const { navigate } = useNavigate()
  const domain = useSwapWorkflowState(state => state.domain)
  const privatePath = useSwapWorkflowState(state => state.privatePath)
  const session = useSwapWorkflowState(state => state.session)
  const sessionSnapshotScope = useSwapWorkflowState(state => state.sessionSnapshotScope)
  const patch = useSwapWorkflowState(state => state.patch)
  const { effective, preferenceScope, currentNetwork, walletId, accountId } = useSwapAccount()
  const { restore, restoredId } = useApprovalRestore(
    currentNetwork,
    walletId,
    accountId,
    'swap',
    patch
  )
  const savedSelection = useSwapPreferences(state =>
    preferenceScope ? state.tokenSelections[preferenceScope] : undefined
  )
  const sourceWalletId = params.get('sourceWalletId')
  const sourceAccountId = params.get('sourceAccountId')
  const scopeMatches =
    (!sourceWalletId && !sourceAccountId) ||
    (sourceWalletId === effective?.walletId && sourceAccountId === effective?.accountId)
  const record = restore?.record
  const approval =
    scopeMatches &&
    record?.transactionId === params.get('resumeApproval') &&
    record.network === currentNetwork &&
    record.walletId === walletId &&
    record.accountId === accountId
      ? restore
      : null
  const requested = scopeMatches ? resolveSwapBalanceDomain(params, approval?.record) : 'public'
  const entry = useMemo(
    () =>
      resolveSwapEntry('/swap', params) ?? {
        domain: null,
        selection: null,
        pair: null,
        amount: '',
        revision: 0
      },
    [params]
  )
  const shieldSource = parseShieldSwapZecSourceParam(params.get('shieldZecSource'))
  const sharedSwapPair = useMemo(
    () => resolveSharedSwapPair(savedSelection, shieldDefault.enabledChains),
    [savedSelection, shieldDefault.enabledChains]
  )
  const defaultShieldSource = resolveDefaultShieldZecSource({
    nativeZecShieldAvailable: shieldDefault.nativeZecAvailable,
    nativeZecConfidentialAvailable: shieldDefault.nativeZecAvailable,
    confidentialShieldAvailable: shieldDefault.confidentialAvailable,
    savedTokenInId: sharedSwapPair.tokenInId
  })
  const shieldPathReady =
    Boolean(preferenceScope) &&
    sessionSnapshotScope === preferenceScope &&
    shieldDefault.enabledChains !== undefined

  useEffect(() => {
    const next = available.includes(requested) ? requested : 'public'
    const nextPrivatePath = resolveShieldPrivatePath({
      next,
      shieldSource,
      sessionSelection: session.selection,
      defaultShieldSource,
      shieldPathReady
    })
    if (next === 'shield' && !shieldPathReady && !shieldSource && !session.selection) {
      if (domain !== next) {
        patch({
          domain: next,
          viewStep: 'input',
          amountIn: '',
          amountDraft: '',
          amountOut: '',
          quote: null,
          review: null,
          nativeReview: null,
          confidentialReview: null,
          quoteError: null,
          preparationError: null
        })
      }
      return
    }
    if (domain !== next || (next === 'shield' && privatePath !== nextPrivatePath)) {
      patch({
        domain: next,
        privatePath: nextPrivatePath,
        viewStep: 'input',
        amountIn: '',
        amountDraft: '',
        amountOut: '',
        quote: null,
        review: null,
        nativeReview: null,
        confidentialReview: null,
        quoteError: null,
        preparationError: null
      })
    }
  }, [
    available,
    defaultShieldSource,
    domain,
    patch,
    privatePath,
    requested,
    session.selection,
    shieldPathReady,
    shieldSource
  ])

  const changeDomain = useCallback(
    (next: SwapBalanceDomain) => {
      if (!available.includes(next) || next === domain) return
      const search = swapSearchWithDomain(params, next, 'manual').toString()
      navigate(`/swap?${search}`, { replace: true })
      patch({
        amountFocusToken: Date.now(),
        ...(params.has('resumeApproval') && { submittedApproval: null, approvalError: null })
      })
    },
    [available, domain, navigate, params, patch]
  )

  return {
    domain,
    restore: domain === requested && available.includes(requested) ? approval : null,
    restoredId,
    entry,
    shieldSource,
    changeDomain
  }
}

function resolveShieldPrivatePath(input: {
  readonly next: SwapBalanceDomain
  readonly shieldSource: ReturnType<typeof parseShieldSwapZecSourceParam>
  readonly sessionSelection: SwapPageState['session']['selection']
  readonly defaultShieldSource: ReturnType<typeof resolveDefaultShieldZecSource>
  readonly shieldPathReady: boolean
}): PrivateSwapPath {
  if (input.next !== 'shield') return 'confidential'
  if (input.sessionSelection?.kind === 'native-zec') return 'native-zec'
  if (input.sessionSelection?.kind === 'confidential') return 'confidential'
  if (input.shieldSource && input.shieldSource !== 'intents') return 'native-zec'
  if (input.shieldSource === 'intents') return 'confidential'
  if (!input.shieldPathReady) return 'confidential'
  return input.defaultShieldSource === 'native-shielded' ? 'native-zec' : 'confidential'
}
