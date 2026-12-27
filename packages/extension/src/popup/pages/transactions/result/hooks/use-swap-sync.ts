import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActivityItem } from '@/core/activity'
import type { ConfidentialFundingPlan } from '@/services/confidential'
import { getConfidentialFundingProgress } from '@/core/transactions/confidential-funding-progress'
import { findSwapTransaction, getSwapResultProgress } from '@/core/swap/swap-progress'
import { loadTransactions } from '@/lib/indexed-db'
import { buildAccountKey } from '@/core/wallet/account-scope'
import type { Transaction } from '@/types'
import { refreshSwapResult } from '@/services/swap/settlement-refresh'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { selectActivityObservation } from '@/services/activity/activity-observation'
import {
  confidentialFundingClient,
  getConfidentialFundingResult
} from '@/services/confidential/confidential-funding-client'
import { evmWalletClient } from '@/services/chains/evm/evm-wallet-client'
import { pendingHardwareRheaOrderId, rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { useWalletStore } from '@/store/wallet-store'
import type { useScope } from './use-scope'
import { resolveScopedConfidentialPlan, resolveScopedOriginActivity } from '../utils/scope'

const RHEA_STATUS_RECHECK_INTERVAL_MS = 15_000

export function useSwapSync(scope: ReturnType<typeof useScope>) {
  const {
    data,
    activeAccount,
    activityTransactionId,
    confidentialFundingPlanId,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    rheaQuoteHandle,
    sourceExecutionMode,
    swapStatusPollingProvider,
    updateConfidentialFunding,
    swapZcashTransaction
  } = scope
  const accountKey =
    effectiveWalletId && effectiveAccountId
      ? buildAccountKey(currentNetwork, effectiveWalletId, effectiveAccountId)
      : undefined
  const [record, setRecord] = useState<{ accountKey: string; transaction: Transaction }>()
  const [confidentialPlan, setConfidentialPlan] = useState<ConfidentialFundingPlan | null>(null)
  const [originActivity, setOriginActivity] = useState<ActivityItem | null>(null)
  const [originActivityNetwork, setOriginActivityNetwork] = useState<string | null>(null)
  const [orderToAuthorize, setOrderToAuthorize] = useState<string | null>(null)
  const [authorizingOrder, setAuthorizingOrder] = useState(false)
  const originActivityRef = useRef<ActivityItem | null>(null)
  const scopedOriginActivity = resolveScopedOriginActivity({
    originActivity,
    originActivityNetwork,
    activityTransactionId,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    data
  })
  const transaction =
    record && record.accountKey === accountKey && data?.type === 'swap'
      ? (findSwapTransaction(data, currentNetwork, [record.transaction]) ?? swapZcashTransaction)
      : swapZcashTransaction
  const progress =
    data?.type === 'swap'
      ? getSwapResultProgress(data, currentNetwork, scopedOriginActivity, transaction)
      : null
  const pendingOrder = pendingHardwareRheaOrderId(
    scopedOriginActivity,
    activeAccount,
    currentNetwork,
    currentNetwork
  )
  const scopedConfidentialPlan = resolveScopedConfidentialPlan({
    confidentialPlan,
    confidentialFundingPlanId,
    scopedOriginActivity,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId
  })
  const applyConfidentialPlan = useCallback(
    (plan: ConfidentialFundingPlan) => {
      setConfidentialPlan(plan)
      const result = getConfidentialFundingResult(plan)
      const progress = getConfidentialFundingProgress(plan)
      updateConfidentialFunding({
        phase: plan.phase,
        completed: result.completed,
        total: result.total,
        stage: progress.stage,
        message: progress.message,
        status: result.status
      })
    },
    [updateConfidentialFunding]
  )

  useEffect(() => {
    setOriginActivity(null)
    setOriginActivityNetwork(null)
    originActivityRef.current = null
    if (!activityTransactionId || !effectiveWalletId || !effectiveAccountId) return
    let active = true
    const refresh = () => {
      void evmWalletClient
        .getActivity('read', sourceExecutionMode)
        .then(model => {
          if (!active) return
          const walletState = useWalletStore.getState()
          const latestAccount = resolveEffectiveActiveAccountIdentity({
            currentWalletId: walletState.currentWalletId,
            currentAccountId: walletState.currentAccountId,
            nativeAccount: activeAccount
          })
          const item = model?.items.find(
            candidate =>
              candidate.id === activityTransactionId &&
              candidate.scope.keyDomainId === effectiveWalletId &&
              candidate.scope.accountId === effectiveAccountId
          )
          if (
            !item ||
            model?.scope.keyDomainId !== effectiveWalletId ||
            model.scope.accountId !== effectiveAccountId ||
            walletState.currentNetwork !== currentNetwork ||
            latestAccount?.walletId !== effectiveWalletId ||
            latestAccount.accountId !== effectiveAccountId
          )
            return
          const latestItem = originActivityRef.current
            ? selectActivityObservation(originActivityRef.current, item)
            : item
          originActivityRef.current = latestItem
          setOriginActivity(latestItem)
          setOriginActivityNetwork(currentNetwork)
        })
        .catch(() => {})
    }
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object' || !('type' in message)) return
      if (
        message.type === 'TRANSACTION_ADDED' ||
        message.type === 'TRANSACTION_UPDATED' ||
        message.type === 'TRANSACTION_STATUS_UPDATED' ||
        message.type === 'CROSS_CHAIN_STATUS_UPDATED'
      ) {
        refresh()
      }
    }
    refresh()
    const timer = setInterval(refresh, 10_000)
    chrome.runtime.onMessage.addListener(listener)
    return () => {
      active = false
      clearInterval(timer)
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [
    activeAccount,
    activityTransactionId,
    effectiveAccountId,
    currentNetwork,
    effectiveWalletId,
    sourceExecutionMode
  ])

  useEffect(() => {
    if (!pendingOrder) {
      setOrderToAuthorize(null)
      return
    }
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refreshAuthorization = async () => {
      try {
        const required = await rheaSwapClient.getOrderAuthorization(pendingOrder).catch(() => false)
        if (active) setOrderToAuthorize(required ? pendingOrder : null)
      } finally {
        if (active) timer = setTimeout(() => void refreshAuthorization(), 15_000)
      }
    }
    void refreshAuthorization()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [pendingOrder, authorizingOrder])

  useEffect(() => {
    setConfidentialPlan(null)
    if (!confidentialFundingPlanId) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const recheck = async () => {
      try {
        const plan = await confidentialFundingClient.get(confidentialFundingPlanId)
        if (!active) return
        applyConfidentialPlan(plan)
        if (
          !['ready', 'partial', 'refunded', 'failed', 'expired', 'cancelled'].includes(plan.phase)
        ) {
          timer = setTimeout(() => void recheck(), 5_000)
        }
      } catch {
        if (active) timer = setTimeout(() => void recheck(), 5_000)
      }
    }
    void recheck()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [applyConfidentialPlan, confidentialFundingPlanId])

  const isRheaRecheck = swapStatusPollingProvider === 'rhea-swap'
  const nativeQuote = data?.type === 'swap' ? data.nativeIntentsQuoteHandle : undefined
  const deposit = data?.type === 'swap' ? data.depositAddress : undefined
  const recheckId =
    rheaQuoteHandle ?? nativeQuote ?? activityTransactionId ?? scope.resultTransactionId ?? deposit
  const legacy = Boolean(
    nativeQuote ||
    scope.resultTransactionId ||
    scopedOriginActivity?.source === 'zcash-v1' ||
    (data?.type === 'swap' && data.originChain === 'zcash') ||
    progress?.waiting
  )
  const terminal = progress?.terminal
  useEffect(() => {
    if (!accountKey || !recheckId || terminal || confidentialFundingPlanId) return
    const controller = new AbortController()
    const current = () => {
      const wallet = useWalletStore.getState()
      const result = useTransactionResultStore.getState().data
      if (
        result?.type !== 'swap' ||
        wallet.currentNetwork !== currentNetwork ||
        wallet.currentWalletId !== effectiveWalletId ||
        wallet.currentAccountId !== effectiveAccountId ||
        (result.zcashAccountKey && result.zcashAccountKey !== accountKey) ||
        result.activityTransactionId !== activityTransactionId ||
        result.zcashTransactionId !== scope.resultTransactionId ||
        result.nativeIntentsQuoteHandle !== nativeQuote ||
        result.rheaQuoteHandle !== rheaQuoteHandle ||
        result.depositAddress !== deposit
      )
        return undefined
      return result
    }
    void refreshSwapResult(controller.signal, {
      accountKey,
      network: currentNetwork,
      legacy,
      rhea: isRheaRecheck,
      interval: legacy ? 5_000 : RHEA_STATUS_RECHECK_INTERVAL_MS,
      current,
      read: loadTransactions,
      publish: transaction => setRecord({ accountKey, transaction }),
      send: message => chrome.runtime.sendMessage(message)
    })
    return () => controller.abort()
  }, [
    accountKey,
    recheckId,
    terminal,
    legacy,
    isRheaRecheck,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    confidentialFundingPlanId,
    activityTransactionId,
    scope.resultTransactionId,
    nativeQuote,
    rheaQuoteHandle,
    deposit
  ])

  useEffect(() => {
    const listener = (message: any, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      const currentData = useTransactionResultStore.getState().data

      if (message.type === 'CROSS_CHAIN_STATUS_UPDATED' && currentData?.type === 'swap') {
        if (message.accountKey && message.accountKey !== accountKey) return
        const transactionId = currentData.activityTransactionId ?? currentData.zcashTransactionId
        if (transactionId && message.transactionId && message.transactionId !== transactionId)
          return
        if (message.quoteHandle && message.quoteHandle !== currentData.rheaQuoteHandle) return
        if (message.depositAddress && message.depositAddress !== currentData.depositAddress) return
        if (!message.quoteHandle && !message.depositAddress) return
        const { updateSwapStatus } = useTransactionResultStore.getState()
        updateSwapStatus(message.status)
      }
    }

    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [accountKey])

  return {
    confidentialPlan,
    applyConfidentialPlan,
    progress,
    scopedOriginActivity,
    scopedConfidentialPlan,
    pendingOrder,
    orderToAuthorize,
    setOrderToAuthorize,
    authorizingOrder,
    setAuthorizingOrder
  }
}
