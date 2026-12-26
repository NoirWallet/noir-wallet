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
import { useLockedQuoteStore } from '@/popup/pages/transactions/locked-page/store'
import type { SwapApprovalContinuation } from '@/background/swap/swap-approval-continuation'
import type { TransactionGraph } from '@/core/transactions/domain'
import type { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'

type LockedFlow = ReturnType<typeof useLockedQuoteFlow>

export function useLockedQuoteApproval(
  flow: LockedFlow,
  options: { readonly purpose?: 'public-private-send' } = {}
) {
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
  const patch = useLockedQuoteStore(state => state.patch)
  const viewStep = useLockedQuoteStore(state => state.viewStep)
  const submittedApproval = useLockedQuoteStore(state => state.submittedApproval)
  const quote = useLockedQuoteStore(state => state.quote)
  const quoteKey = useLockedQuoteStore(state => state.quoteKey)
  const tokenIn = useLockedQuoteStore(state => state.tokenIn)
  const tokenOut = useLockedQuoteStore(state => state.tokenOut)
  const amountIn = useLockedQuoteStore(state => state.amountIn)
  const recipientAddress = useLockedQuoteStore(state => state.recipientAddress)
  const combinedProgress = useLockedQuoteStore(state => state.combinedProgress)
  const [continuation, setContinuation] = useState<SwapApprovalContinuation | undefined>(undefined)
  const [restore, setRestore] = useState<{
    record: SwapApprovalContinuation
    graph: TransactionGraph
  } | null>(null)
  const restoredId = useRef<string | null>(null)
  const preparing = useRef(false)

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
          record.network !== currentNetwork ||
          record.walletId !== walletId ||
          record.accountId !== accountId ||
          (options.purpose && record.purpose !== options.purpose) ||
          (!options.purpose && record.purpose === 'public-private-send')
        ) {
          patch({ quoteError: t('swap.resumeFailed') })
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
  }, [accountId, currentNetwork, options.purpose, patch, resumeApprovalId, t, walletId])

  useEffect(() => {
    if (!restore || restoredId.current === restore.record.transactionId) return
    if (flow.swap.areTokensLoading || flow.swap.destinationTokensLoading) return
    const restored = flow.swap.restoreSelection({
      sourceMode: restore.record.sourceMode,
      sourceAssetId: restore.record.sourceAssetId,
      destinationAssetId: restore.record.destinationAssetId,
      amountIn: restore.record.amountIn,
      recipientAddress: restore.record.recipientAddress
    })
    if (!restored) {
      const source = flow.swap.sourceTokens.find(
        token => token.assetId === restore.record.sourceAssetId
      )
      const destination = flow.swap.destinationTokens.find(
        token => token.assetId === restore.record.destinationAssetId
      )
      if (!source || !destination) {
        patch({ quoteError: t('swap.restoreChanged') })
        return
      }
      flow.swap.selectTokenIn(source, false)
      flow.swap.selectTokenOutForFlow(destination)
      flow.swap.updateAmountIn(restore.record.amountIn)
      flow.swap.setRecipientAddress(restore.record.recipientAddress)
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
      amountIn: restore.record.amountIn,
      recipientAddress: restore.record.recipientAddress,
      viewStep: 'approval-pending'
    })
  }, [flow.swap, patch, restore, t])

  const continueAfterApproval = useSwapApprovalContinuation({
    phase: viewStep,
    approval: submittedApproval,
    continuation,
    walletId,
    accountId,
    intent: {
      sourceAssetId: tokenIn?.assetId,
      destinationAssetId: tokenOut?.assetId,
      amountIn,
      recipientAddress,
      sourceMode: flow.sourceMode,
      destinationMode: flow.destinationMode
    },
    requestKey: flow.liveQuoteRequest?.key,
    quote,
    quoteKey,
    preparing,
    sequence: flow.sequence,
    onPreparing: preparingNext => patch({ preparing: preparingNext }),
    onError: error => patch({ approvalError: error?.message ?? null }),
    onApprovalSubmitted: approval => patch({ submittedApproval: approval }),
    onReady: ({ restoredQuote }) => {
      if (restoredQuote && tokenOut) {
        patch({
          quote: restoredQuote,
          quoteKey: flow.liveQuoteRequest?.key ?? null,
          amountOut: formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, tokenOut.decimals)
        })
      }
      patch({
        submittedApproval: null,
        recoveringApproval: true,
        viewStep: 'input'
      })
      void flow.review().finally(() => patch({ recoveringApproval: false }))
    }
  })

  const approvalId = combinedProgress?.approvalId
  const pending =
    combinedProgress?.status === 'approving' || combinedProgress?.status === 'submitting'

  useEffect(() => {
    if (!approvalId || !pending) return
    let active = true
    let timer: number | undefined
    const read = async () => {
      const progress = await swapApprovalContinuationClient
        .getCombined(approvalId)
        .catch(() => null)
      if (!active) return
      if (progress) patch({ combinedProgress: progress })
      if (!progress || progress.status === 'approving' || progress.status === 'submitting') {
        timer = window.setTimeout(read, 1_000)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [approvalId, patch, pending])

  useEffect(() => {
    if (combinedProgress?.status !== 'broadcast') return
    flow.navigateToResult(combinedProgress.swapHash, combinedProgress.swapId)
    patch({ combinedProgress: null, combinedNetworkName: null })
  }, [combinedProgress, flow, patch])

  return { continueAfterApproval }
}
