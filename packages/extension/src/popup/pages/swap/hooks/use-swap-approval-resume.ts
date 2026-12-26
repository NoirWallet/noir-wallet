import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseTransactionId } from '@/core/transactions/domain'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { useSwapApprovalContinuation } from '@/popup/hooks/useSwapApprovalContinuation'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'
import type { SwapApprovalContinuation } from '@/background/swap/swap-approval-continuation'
import type { TransactionGraph } from '@/core/transactions/domain'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>

export function useSwapApprovalResume(publicSwap: PublicSwap | null, review: QuoteReview) {
  const { t } = useTranslation()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const [params] = useSearchParams()
  const resumeApprovalId = params.get('resumeApproval')
  const patch = useSwapPageStore(state => state.patch)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const submittedApproval = useSwapPageStore(state => state.submittedApproval)
  const quote = useSwapPageStore(state => state.quote)
  const quoteKey = useSwapPageStore(state => state.quoteKey)
  const tokenIn = useSwapPageStore(state => state.tokenIn)
  const tokenOut = useSwapPageStore(state => state.tokenOut)
  const amountIn = useSwapPageStore(state => state.amountIn)
  const recipientAddress = useSwapPageStore(state => state.recipientAddress)
  const domain = useSwapPageStore(state => state.domain)
  const [continuation, setContinuation] = useState<SwapApprovalContinuation | undefined>(undefined)
  const [restore, setRestore] = useState<{
    record: SwapApprovalContinuation
    graph: TransactionGraph
  } | null>(null)
  const restoredId = useRef<string | null>(null)
  const preparing = useRef(false)
  const sourceMode = publicSwap?.sourceMode ?? (domain === 'private' ? 'private' : 'main')

  useEffect(() => {
    if (!resumeApprovalId) {
      setContinuation(undefined)
      setRestore(null)
      restoredId.current = null
      return
    }
    let cancelled = false
    void swapApprovalContinuationClient
      .get(resumeApprovalId)
      .then(async record => {
        if (cancelled) return
        if (
          !record ||
          record.purpose === 'public-private-send' ||
          record.network !== currentNetwork ||
          record.walletId !== walletId ||
          record.accountId !== accountId
        ) {
          if (record?.purpose !== 'public-private-send') {
            patch({ quoteError: t('swap.resumeFailed') })
          }
          setContinuation(undefined)
          return
        }
        const graph = await new IndexedDbTransactionRepository().get(
          {
            keyDomainId: parseKeyDomainId(record.walletId),
            accountId: parseAccountId(record.accountId)
          },
          parseTransactionId(record.transactionId)
        )
        if (cancelled) return
        if (!graph) {
          patch({ quoteError: t('swap.resumeFailed') })
          return
        }
        setContinuation(record)
        setRestore({ record, graph })
      })
      .catch(() => {
        if (!cancelled) patch({ quoteError: t('swap.resumeFailed') })
      })
    return () => {
      cancelled = true
    }
  }, [accountId, currentNetwork, patch, resumeApprovalId, t, walletId])

  useEffect(() => {
    if (!restore || !publicSwap || restoredId.current === restore.record.transactionId) return
    if (publicSwap.swap.areTokensLoading || publicSwap.swap.destinationTokensLoading) return
    const restored = publicSwap.swap.restoreSelection({
      sourceMode: restore.record.sourceMode,
      sourceAssetId: restore.record.sourceAssetId,
      destinationAssetId: restore.record.destinationAssetId,
      amountIn: restore.record.amountIn,
      recipientAddress: ''
    })
    if (!restored) {
      patch({ quoteError: t('swap.restoreChanged') })
      return
    }
    restoredId.current = restore.record.transactionId
    patch({
      submittedApproval: {
        graph: restore.graph,
        token: restore.record.token,
        spender: restore.record.spender,
        amountRaw: restore.record.amountRaw,
        owner: restore.record.owner,
        executionMode: restore.record.sourceMode
      },
      viewStep: 'approval-pending',
      domain: restore.record.sourceMode === 'private' ? 'private' : 'public'
    })
  }, [patch, publicSwap, restore, t])

  const continueAfterApproval = useSwapApprovalContinuation({
    phase: viewStep === 'progress' ? 'input' : viewStep,
    approval: submittedApproval,
    continuation,
    walletId,
    accountId,
    intent: {
      sourceAssetId: tokenIn?.assetId,
      destinationAssetId: tokenOut?.assetId,
      amountIn,
      recipientAddress,
      sourceMode,
      destinationMode: sourceMode
    },
    requestKey: publicSwap?.liveQuoteRequest?.key,
    quote,
    quoteKey,
    preparing,
    sequence: publicSwap?.sequence ?? { current: 0 },
    onPreparing: preparingNext => patch({ preparing: preparingNext }),
    onError: error => patch({ approvalError: error?.message ?? null }),
    onApprovalSubmitted: approval => patch({ submittedApproval: approval }),
    onReady: ({ restoredQuote }) => {
      if (restoredQuote && tokenOut) {
        patch({
          quote: restoredQuote,
          quoteKey: publicSwap?.liveQuoteRequest?.key ?? null,
          amountOut: formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, tokenOut.decimals)
        })
      }
      patch({
        submittedApproval: null,
        recoveringApproval: true,
        viewStep: 'input'
      })
      void review.reviewPublic().finally(() => patch({ recoveringApproval: false }))
    }
  })

  return { continueAfterApproval }
}
