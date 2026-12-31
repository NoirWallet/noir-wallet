import { useEffect, useMemo, useRef } from 'react'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { canAuthorizeNearConfidentialShield } from '@/services/shield/login'
import {
  hasNativeZecConfidentialSwapRoute,
  selectZcashSwapSource
} from '@/services/shield/swap-zec-sources'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { needsHardwareWalletTab } from '@/popup/lib/wallet-tab'
import { nearShieldKeyUnsupported } from '@/services/shield/login'
import { getSwapDisplayChains } from '@/services/swap/swap-catalog-loading'
import { getRheaSwapIssue, rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { useTranslation } from '@/i18n'
import { getIncognito } from '@/services/account/account-networks-client'
import { resolveSwapPrivateNetworks } from '@/services/swap/swap-page-model'
import { useSwapMode } from '@/popup/pages/swap/hooks/use-swap-mode'
import { useHydrateSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import { useSearchParams } from 'react-router-dom'
import { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'
import { useSwapSubmit } from '@/popup/pages/swap/hooks/use-swap-submit'
import { useSwapApprovalResume } from '@/popup/pages/swap/hooks/use-swap-approval-resume'
import { useSwapCombinedApproval } from '@/popup/pages/swap/hooks/use-swap-combined-approval'
import { useSwapFeeControls } from '@/popup/pages/swap/hooks/use-swap-fee-controls'
import { useSwapGasStationPayment } from '@/popup/pages/swap/hooks/use-swap-gas-station-payment'
import {
  SwapStateProvider,
  useSwapAccount,
  useSwapWorkflowState,
  useSwapStore
} from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'
import { SwapFlow } from '@/popup/pages/swap/components/swap-flow'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'

export function SwapPage() {
  return (
    <SwapStateProvider>
      <SwapWorkflow />
    </SwapStateProvider>
  )
}

function SwapWorkflow() {
  const { t } = useTranslation()
  const { getState } = useSwapStore()
  const {
    currentNetwork,
    activeAccount,
    refreshAccountNetworks,
    walletSourcesScope,
    nativeZecShieldAvailable,
    preferenceScope,
    enabledChains,
    nearMessageKey
  } = useSwapAccount()
  const incognito = getIncognito(activeAccount, currentNetwork)
  const privateExecutionSupported = useMemo(
    () =>
      resolveSwapPrivateNetworks(incognito.transactionNetworks, __ENABLED_CHAIN_FEATURE_FLAGS__)
        .size > 0,
    [incognito.transactionNetworks]
  )
  const confidentialAvailable = canAuthorizeNearConfidentialShield(
    activeAccount,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const nearKeyUnsupported = nearShieldKeyUnsupported(activeAccount, nearMessageKey)
  const nativeZecAvailable =
    nativeZecShieldAvailable &&
    hasNativeZecConfidentialSwapRoute(
      activeAccount,
      currentNetwork,
      __ENABLED_CHAIN_FEATURE_FLAGS__
    )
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
  const { domain } = mode
  const reset = useSwapWorkflowState(state => state.reset)
  const patch = useSwapWorkflowState(state => state.patch)
  const publicActive = domain !== 'shield'
  const [params] = useSearchParams()
  useHydrateSwapPageSession(preferenceScope, !params.get('resumeApproval'))
  const reviewPublicRef = useRef<
    (trade?: Parameters<ReturnType<typeof useSwapQuoteReview>['reviewPublic']>[0]) => void
  >(() => {})
  const publicSwap = usePublicIncognitoSwap(
    mode.entry,
    publicActive,
    mode.restore?.record,
    trade => {
      reviewPublicRef.current(trade)
    }
  )
  const privateSwap = usePrivateSwap(mode.entry, !publicActive, mode.shieldSource)
  const review = useSwapQuoteReview(
    publicActive ? publicSwap : null,
    !publicActive ? privateSwap : null
  )
  reviewPublicRef.current = trade => {
    void review.reviewPublic(trade)
  }
  const gas = useSwapGasStationPayment(
    publicActive ? publicSwap : null,
    publicActive ? null : privateSwap
  )
  const submit = useSwapSubmit(
    publicActive ? publicSwap : null,
    !publicActive ? privateSwap : null,
    review,
    gas
  )
  const approvalResume = useSwapApprovalResume(publicActive ? publicSwap : null, review, mode)
  const confirming = useRef(false)
  useSwapCombinedApproval((swapHash, swapId) => {
    submit.navigateToSwapResult({ txHash: swapHash, transactionId: swapId })
  })
  useSwapFeeControls(publicActive ? publicSwap : null, !publicActive ? privateSwap : null)

  useEffect(() => {
    const state = getState()
    if (state.scopeKey === walletSourcesScope) {
      patch({ enabledChains })
      return
    }
    reset(walletSourcesScope, domain)
    patch({ enabledChains })
  }, [domain, enabledChains, getState, patch, reset, walletSourcesScope])

  const actions: SwapInteractions = {
    setAmountIn: value => {
      if (publicActive) publicSwap.swap.updateAmountIn(value)
      else privateSwap.updateAmountIn(value)
    },
    selectToken: side => patch({ picker: side }),
    filterCatalogTokens: publicSwap.filterCatalogTokens,
    loadCatalogTokens: async (side, filter, onTokens, isCancelled) => {
      if (!publicActive) return
      await publicSwap.swap.loadSelectorTokens(
        side === 'in' ? 'from' : 'cross-chain-to',
        onTokens,
        isCancelled,
        getSwapDisplayChains(enabledChains ?? [])
          .filter(chain => filter.network === 'all' || chain.blockchain === filter.network)
          .map(chain => chain.tokenListChainId)
      )
    },
    applyCatalogToken: (side, token) => {
      if (!publicActive || getState().picker !== side) return
      if (side === 'in') publicSwap.swap.selectTokenIn(token)
      else publicSwap.swap.selectTokenOut(token)
      patch({ picker: null, quote: null, review: null, amountOut: '' })
    },
    applyShieldPickerKey: (side, key) => {
      if (getState().picker === side) privateSwap.applyShieldPickerKey(side, key)
    },
    switchTokens: () => {
      if (!getState().canSwitchTokens) return
      patch({ reverseError: null })
      const reportFailure = (error: unknown) => {
        const issue = getRheaSwapIssue(error, t)
        patch({ reverseError: issue, quoteError: issue.message, quoteReason: issue.reason })
      }
      if (publicActive) {
        void publicSwap.switchTokens().catch(reportFailure)
      } else {
        try {
          privateSwap.switchAssets()
        } catch (error) {
          reportFailure(error)
        }
      }
    },
    getQuote: review.getQuote,
    confirm: () => {
      if (confirming.current) return
      confirming.current = true
      void submit.confirm().finally(() => {
        confirming.current = false
      })
    },
    cancelReview: () => {
      gas.feeRef.current?.dismiss()
      review.cancelReview()
    },
    refreshQuote: () => {
      if (publicActive && getState().signingReview?.kind === 'exchange') {
        void review.reviewPublic()
        return
      }
      if (getState().viewStep === 'review' && !publicActive) {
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
    routesOpen: publicActive && publicSwap.routesOpen,
    setRoutesOpen: publicSwap.setRoutesOpen,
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
      if (getState().viewStep === 'approval-pending') {
        void approvalResume.continueAfterApproval()
        return
      }
      review.getQuote()
    },
    invalidateQuote: () => {
      const current = getState()
      publicSwap.reviewRefreshTarget.current = null
      if (publicActive && current.viewStep === 'input') {
        publicSwap.sequence.current += 1
        if (current.quote) void rheaSwapClient.discard(current.quote.quoteHandle).catch(() => {})
      }
      patch({
        quote: null,
        quoteKey: null,
        review: null,
        amountOut: '',
        depositAddress: '',
        quoteError: null
      })
      if (publicActive) publicSwap.refreshQuote()
      else privateSwap.refreshQuote()
    },
    selectZecSource: (fundingSource, address) => {
      if (!publicActive) return
      if (!selectZcashSwapSource(getState().zecSourceRows, fundingSource, address)) return
      const zec = publicSwap.swap.getNativeZecSource()
      if (!zec) return
      const target = isZecToken(publicSwap.swap.tokenOut)
        ? publicSwap.swap.tokenIn
        : publicSwap.swap.tokenOut
      publicSwap.swap.selectTokenPair(zec, target)
      publicSwap.session.dispatch({
        type: 'pair',
        from: zec,
        to: target,
        selection: { kind: 'wallet', fundingSource, address }
      })
      patch({
        picker: null,
        quote: null,
        quoteKey: null,
        review: null,
        depositAddress: '',
        amountOut: '',
        fundingSource
      })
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
    canContinueApproval: approvalResume.canContinue,
    continueApproval: () => {
      void approvalResume.continueAfterApproval()
    },
    gas,
    applyGasFeeSelection: selection => {
      const state = getState()
      if (confirming.current || state.sending || state.preparing || gas.feeState?.submission) return
      if (publicActive && state.viewStep === 'review' && state.preparedTransfer?.family === 'evm') {
        void review.reviewPublic(undefined, undefined, {
          approval: Boolean(state.pendingApproval),
          selection
        })
        return
      }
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
  }

  const hardwarePath = needsHardwareWalletTab(usesWalletSigning(activeAccount?.walletSource))
    ? `/swap?balanceDomain=${domain}`
    : privateSwap.requiresHardwareTab
      ? '/swap'
      : undefined
  return (
    <SwapFlow
      actions={actions}
      available={available}
      hardwarePath={hardwarePath}
      omniDialog={publicSwap.omni.dialog}
    />
  )
}
