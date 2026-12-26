import { useEffect, useMemo, useRef } from 'react'
import { canAuthorizeNearConfidentialShield } from '@/services/confidential/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import {
  hasNativeZecConfidentialSwapRoute,
  resolveShieldNativeZecSwapAvailable
} from '@/services/confidential/shield-swap-zec-sources'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { needsHardwareWalletTab } from '@/services/confidential/shield-hardware-tab'
import { nearShieldKeyUnsupported } from '@/services/confidential/shield-login'
import { getSwapDisplayChains } from '@/services/swap/swap-catalog-loading'
import { getRheaSwapErrorMessage } from '@/services/swap/rhea/rhea-swap-client'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { getIncognito } from '@/services/account/account-networks-client'
import { resolveSwapPrivateNetworks } from '@/services/swap/swap-page-model'
import { useSwapMode } from '@/popup/pages/swap/hooks/use-swap-mode'
import { useHydrateSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import { createSwapTokenPreferenceScope } from '@/services/swap/swap-token-selection'
import { useSearchParams } from 'react-router-dom'
import {
  isOrdinarySwapDestinationEnabled,
  isOrdinarySwapSourceCatalogToken
} from '@/services/swap/swap-page-model'
import { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'
import { useSwapSubmit } from '@/popup/pages/swap/hooks/use-swap-submit'
import { useSwapApprovalResume } from '@/popup/pages/swap/hooks/use-swap-approval-resume'
import { useSwapCombinedApproval } from '@/popup/pages/swap/hooks/use-swap-combined-approval'
import { useSwapFeeControls } from '@/popup/pages/swap/hooks/use-swap-fee-controls'
import { useSwapGasStationPayment } from '@/popup/pages/swap/hooks/use-swap-gas-station-payment'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { resetSwapPageActions, setSwapPageActions } from '@/popup/pages/swap/swap-page-actions'
import { SwapPageShell } from '@/popup/pages/swap/swap-page-shell'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'

export function SwapPage() {
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount, refresh: refreshAccountNetworks } = useActiveAccountNetworks({
    retryOnError: true
  })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const walletSourcesScope =
    walletId && accountId
      ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
  const enabledChains = useMemo(
    () => activeAccount?.networks.map(network => network.chain),
    [activeAccount]
  )
  const incognito = getIncognito(activeAccount, currentNetwork)
  const privateExecutionSupported = useMemo(
    () =>
      resolveSwapPrivateNetworks(incognito.transactionNetworks, __ENABLED_CHAIN_FEATURE_FLAGS__)
        .size > 0,
    [incognito.transactionNetworks]
  )
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const confidentialAvailable = canAuthorizeNearConfidentialShield(
    activeAccount,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const nearKeyUnsupported = nearShieldKeyUnsupported(activeAccount, nearMessageKey)
  const nativeZecAvailable =
    hasNativeZecConfidentialSwapRoute(
      activeAccount,
      currentNetwork,
      __ENABLED_CHAIN_FEATURE_FLAGS__
    ) &&
    resolveShieldNativeZecSwapAvailable({
      network: currentNetwork,
      portfolio,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      zcashAccountEnabled: Boolean(
        activeAccount?.networks.some(network => network.chain.family === 'zcash')
      )
    })
  const available = useMemo((): readonly SwapBalanceDomain[] => {
    return [
      'public',
      ...(privateExecutionSupported ? (['private'] as const) : []),
      ...(confidentialAvailable || nearKeyUnsupported || nativeZecAvailable
        ? (['shield'] as const)
        : [])
    ]
  }, [confidentialAvailable, nativeZecAvailable, nearKeyUnsupported, privateExecutionSupported])
  const mode = useSwapMode(available, {
    confidentialAvailable,
    nativeZecAvailable,
    enabledChains
  })
  const domain = useSwapPageStore(state => state.domain)
  const zecSourceRows = useSwapPageStore(state => state.zecSourceRows)
  const hasManagedZcashDestination = Boolean(
    currentAccount?.addresses.shielded &&
    currentAccount.addresses.transparent &&
    currentWalletId === activeAccount?.walletId &&
    currentAccountId === activeAccount.accountId &&
    activeAccount.networks.some(network => network.chain.family === 'zcash')
  )
  const reset = useSwapPageStore(state => state.reset)
  const patch = useSwapPageStore(state => state.patch)
  const publicActive = domain !== 'shield'
  const preferenceScope = createSwapTokenPreferenceScope(walletId, accountId, currentNetwork)
  const [params] = useSearchParams()
  useHydrateSwapPageSession(preferenceScope, !params.get('resumeApproval'))
  const reviewPublicRef = useRef<
    (trade?: Parameters<ReturnType<typeof useSwapQuoteReview>['reviewPublic']>[0]) => void
  >(() => {})
  const publicSwap = usePublicIncognitoSwap(mode.entry, publicActive, trade => {
    reviewPublicRef.current(trade)
  })
  const privateSwap = usePrivateSwap(mode.entry, !publicActive, mode.shieldSource)
  const review = useSwapQuoteReview(
    publicActive ? publicSwap : null,
    !publicActive ? privateSwap : null
  )
  reviewPublicRef.current = trade => {
    void review.reviewPublic(trade)
  }
  const gas = useSwapGasStationPayment()
  const submit = useSwapSubmit(
    publicActive ? publicSwap : null,
    !publicActive ? privateSwap : null,
    review,
    gas
  )
  const approvalResume = useSwapApprovalResume(publicActive ? publicSwap : null, review)
  useSwapCombinedApproval((swapHash, swapId) => {
    submit.navigateToSwapResult(swapHash, undefined, swapId)
  })
  useSwapFeeControls(publicActive ? publicSwap : null, !publicActive ? privateSwap : null)

  useEffect(() => {
    const state = useSwapPageStore.getState()
    if (state.scopeKey === walletSourcesScope) {
      patch({ enabledChains })
      return
    }
    reset(walletSourcesScope, domain)
    patch({ enabledChains })
  }, [domain, enabledChains, patch, reset, walletSourcesScope])

  useEffect(() => {
    setSwapPageActions({
      setAmountIn: value => {
        if (publicActive) publicSwap.swap.updateAmountIn(value)
        else patch({ amountIn: value.replace(/[^0-9.]/g, ''), amountOut: '' })
      },
      selectToken: side => patch({ picker: side }),
      loadCatalogTokens: async (filter, onTokens, isCancelled) => {
        const swapState = publicActive ? publicSwap.swap : privateSwap.swap
        const side = useSwapPageStore.getState().picker
        if (!swapState || !side) {
          onTokens(
            side === 'in'
              ? useSwapPageStore.getState().sourceTokens
              : useSwapPageStore.getState().destinationTokens
          )
          return
        }
        await swapState.loadSelectorTokens(
          side === 'in' ? 'from' : 'cross-chain-to',
          tokens =>
            onTokens(
              side === 'out' && !publicActive
                ? privateSwap.nativeDestinationTokens.filter(token =>
                    tokens.some(candidate => candidate.assetId === token.assetId)
                  )
                : side === 'out'
                  ? tokens.filter(token =>
                      isOrdinarySwapDestinationEnabled(token, enabledChains, currentNetwork)
                    )
                  : tokens.filter(token =>
                      isOrdinarySwapSourceCatalogToken(token, {
                        zecSourceRowCount: zecSourceRows.length,
                        hasManagedZcashDestination
                      })
                    )
            ),
          isCancelled,
          getSwapDisplayChains(enabledChains ?? [])
            .filter(chain => filter.network === 'all' || chain.blockchain === filter.network)
            .map(chain => chain.tokenListChainId)
        )
      },
      applyCatalogToken: (side, token) => {
        if (publicActive) {
          if (side === 'in') publicSwap.swap.selectTokenIn(token)
          else publicSwap.swap.selectTokenOut(token)
        } else if (privateSwap.swap) {
          if (side === 'in') privateSwap.swap.selectTokenIn(token, false)
          else privateSwap.swap.selectTokenOut(token)
        }
        patch({ picker: null, quote: null, review: null, amountOut: '' })
      },
      applyShieldPickerKey: (side, key) => privateSwap.applyShieldPickerKey(side, key),
      switchTokens: () => {
        if (!useSwapPageStore.getState().canSwitchTokens) return
        patch({ reverseError: null })
        if (publicActive) {
          void publicSwap.swap
            .switchTokens({
              isCancelled: () => false,
              onReversed: () => publicSwap.reverseZecSelection()
            })
            .catch(error => {
              patch({
                reverseError: getRheaSwapErrorMessage(error),
                quoteError: getRheaSwapErrorMessage(error)
              })
            })
        } else {
          try {
            privateSwap.switchAssets()
          } catch (error) {
            patch({
              reverseError: getRheaSwapErrorMessage(error),
              quoteError: getRheaSwapErrorMessage(error)
            })
          }
        }
      },
      getQuote: review.getQuote,
      confirm: () => {
        void submit.confirm()
      },
      cancelReview: () => {
        review.cancelReview()
      },
      refreshQuote: () => {
        if (useSwapPageStore.getState().viewStep === 'review' && !publicActive) {
          review.getQuote()
          return
        }
        if (publicActive) publicSwap.refreshQuote()
        else privateSwap.refreshQuote()
      },
      retryCatalog: () => {
        if (publicActive) publicSwap.swap.retryTokenCatalog()
        else {
          privateSwap.retryCatalog()
          void refreshAccountNetworks()
        }
      },
      selectMaximum: () => {
        if (publicActive) publicSwap.maximum.selectMaximum()
        else privateSwap.selectMaximum()
      },
      selectProviderRoute: routeIndex => {
        if (publicActive) void publicSwap.selectProviderRoute(routeIndex)
      },
      acceptNewPrice: () => {
        review.quoteReview.accept(review.reviewScope, review.reviewId)
      },
      changeDomain: mode.changeDomain,
      connect: privateSwap.connect,
      retryFee: () => {
        if (publicActive) publicSwap.feeEstimate.retry()
        else privateSwap.feeEstimate.retry()
      },
      retryPreparation: () => {
        if (useSwapPageStore.getState().viewStep === 'approval-pending') {
          void approvalResume.continueAfterApproval()
          return
        }
        review.getQuote()
      },
      invalidateQuote: () => {
        if (publicSwap) publicSwap.reviewRefreshTarget.current = null
        patch({ quote: null, review: null, amountOut: '', quoteError: null })
        if (publicActive) publicSwap.refreshQuote()
        else privateSwap.refreshQuote()
      },
      selectZecSource: fundingSource => {
        if (!publicActive) return
        const zec = publicSwap.swap.getNativeZecSource()
        if (zec) publicSwap.swap.selectTokenIn(zec, false)
        publicSwap.session.dispatch({
          type: 'funding',
          selection: { kind: 'wallet', fundingSource }
        })
        patch({ picker: null, quote: null, review: null, amountOut: '', fundingSource })
      },
      selectZecDestination: fundingSource => {
        if (!publicActive) return
        const zec = publicSwap.swap.getNativeZecSource()
        if (zec) publicSwap.swap.selectTokenOut(zec)
        if (domain === 'public') publicSwap.swap.setAddressType(fundingSource)
        patch({
          picker: null,
          quote: null,
          review: null,
          amountOut: '',
          zecDestinationType: domain === 'private' ? 'shielded' : fundingSource
        })
      },
      continueApproval: () => {
        void approvalResume.continueAfterApproval()
      },
      setGasPayer: payer => {
        gas.setPayer(payer)
        patch({ gasPayer: payer })
        if (useSwapPageStore.getState().viewStep === 'review') review.getQuote()
      },
      applyGasFeeSelection: selection => {
        const state = useSwapPageStore.getState()
        if (selection.kind === 'tier') {
          patch({
            networkFeeTier: selection.tier,
            gasCustomFee: null,
            gasFeeSelection: selection,
            swapFeeError: null
          })
        } else {
          patch({
            gasCustomFee: {
              approval: Boolean(state.pendingApproval),
              selection
            },
            gasFeeSelection: selection,
            swapFeeError: null
          })
        }
        if (state.viewStep === 'review') review.getQuote()
      }
    })
    return resetSwapPageActions
  }, [
    currentNetwork,
    domain,
    enabledChains,
    hasManagedZcashDestination,
    zecSourceRows.length,
    mode.changeDomain,
    patch,
    privateSwap,
    publicActive,
    publicSwap,
    refreshAccountNetworks,
    approvalResume,
    gas,
    review,
    submit
  ])

  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  useEffect(() => {
    if (!needsHardwareWalletTab(hostedSigning)) {
      if (!useSwapPageStore.getState().hardwareTabRequired) return
      patch({ hardwareTabRequired: false })
      return
    }
    patch({
      hardwareTabRequired: true,
      hardwarePath: `/swap?balanceDomain=${domain}`
    })
  }, [domain, hostedSigning, patch])

  return <SwapPageShell available={available} omniDialog={publicSwap.omni.dialog} />
}
