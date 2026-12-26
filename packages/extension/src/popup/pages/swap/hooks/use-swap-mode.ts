import { useCallback, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useNavigate } from '@/popup/provider/Router'
import type { BalanceDomain } from '@/popup/components/account/BalanceDomainTabs'
import { useWalletStore } from '@/store/wallet-store'
import { useSwapPreferences } from '@/store/swap-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import {
  resolveSwapBalanceDomain,
  swapSearchWithDomain,
  type SwapBalanceDomain
} from '@/popup/pages/swap/swap-route'
import { resolveSwapEntry } from '@/services/swap/swap-page-model'
import {
  parseShieldSwapZecSourceParam,
  resolveDefaultShieldZecSource
} from '@/services/confidential/shield-swap-zec-sources'
import {
  createSwapTokenPreferenceScope,
  resolveSharedSwapPair
} from '@/services/swap/swap-token-selection'
import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import type { PrivateSwapPath } from '@/popup/pages/swap/store/swap-page-store'

export function useSwapMode(
  available: readonly BalanceDomain[],
  shieldDefault: {
    readonly confidentialAvailable: boolean
    readonly nativeZecAvailable: boolean
    readonly enabledChains: readonly ChainDefinition[] | undefined
  }
) {
  const [params] = useSearchParams()
  const { navigate } = useNavigate()
  const domain = useSwapPageStore(state => state.domain)
  const privatePath = useSwapPageStore(state => state.privatePath)
  const session = useSwapPageStore(state => state.session)
  const sessionHydrated = useSwapPageStore(state => state.sessionHydrated)
  const sessionSnapshotScope = useSwapPageStore(state => state.sessionSnapshotScope)
  const patch = useSwapPageStore(state => state.patch)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const preferenceScope = createSwapTokenPreferenceScope(
    effective?.walletId ?? null,
    effective?.accountId ?? null,
    currentNetwork
  )
  const savedSelection = useSwapPreferences(state =>
    preferenceScope ? state.tokenSelections[preferenceScope] : undefined
  )
  const sourceWalletId = params.get('sourceWalletId')
  const sourceAccountId = params.get('sourceAccountId')
  const scopeMatches =
    (!sourceWalletId && !sourceAccountId) ||
    (sourceWalletId === effective?.walletId && sourceAccountId === effective?.accountId)
  const requested = scopeMatches ? resolveSwapBalanceDomain(params) : 'public'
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
    sessionHydrated &&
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
      const search = swapSearchWithDomain(params, next).toString()
      navigate(`/swap?${search}`, { replace: true })
      patch({ amountFocusToken: Date.now() })
    },
    [available, domain, navigate, params, patch]
  )

  return {
    domain,
    entry,
    shieldSource,
    changeDomain,
    available
  }
}

function resolveShieldPrivatePath(input: {
  readonly next: SwapBalanceDomain
  readonly shieldSource: ReturnType<typeof parseShieldSwapZecSourceParam>
  readonly sessionSelection: ReturnType<typeof useSwapPageStore.getState>['session']['selection']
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
