import { useEffect, useRef, useState } from 'react'
import type { ActivityItem } from '@/core/activity'
import type { ConfidentialFundingPlan } from '@/services/confidential'
import { getConfidentialFundingProgress } from '@/services/confidential'
import { getRheaSwapProgressStatus } from '@/services/swap/swap-progress'
import { ZCASH_CONFIRMATIONS } from '@/config/wallet'
import { getNetworkConfig } from '@/lib/runtime-network'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { pollingTransactionConfirmations } from '@/lib/zcash-node-rpc'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { selectActivityObservation } from '@/services/activity/activity-observation'
import {
  confidentialFundingClient,
  getConfidentialFundingResult
} from '@/services/confidential/confidential-funding-client'
import { evmWalletClient } from '@/services/chains/evm/evm-wallet-client'
import { getNativeZecIntentsSwapStatus } from '@/services/swap/intents/native-zec-intents-swap-client'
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
    destinationZcashTxHash,
    effectiveAccountId,
    effectiveWalletId,
    nativeIntentsInternalDestination,
    nativeIntentsQuoteHandle,
    rheaQuoteHandle,
    sourceExecutionMode,
    swapStatusPollingProvider,
    updateConfidentialFunding,
    updateSwapStatus,
    waitsForZcashDestination
  } = scope
  const dataRef = useRef(data)
  const [destinationConfirmations, setDestinationConfirmations] = useState<number | null>(null)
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

  useEffect(() => {
    dataRef.current = data
  }, [data])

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
          const current = useTransactionResultStore.getState().data
          if (
            current?.type === 'swap' &&
            current.rheaQuoteHandle &&
            current.activityTransactionId === item.id
          ) {
            updateSwapStatus(
              getRheaSwapProgressStatus(
                latestItem.segments,
                current.status ?? { status: 'PENDING_DEPOSIT' }
              )
            )
          }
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
    sourceExecutionMode,
    updateSwapStatus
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
  }, [confidentialFundingPlanId, updateConfidentialFunding])

  useEffect(() => {
    if (!nativeIntentsInternalDestination || !nativeIntentsQuoteHandle) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const recheck = async () => {
      try {
        const status = await getNativeZecIntentsSwapStatus(nativeIntentsQuoteHandle)
        if (!active) return
        const current = useTransactionResultStore.getState().data
        const wallet = useWalletStore.getState()
        if (
          current?.type !== 'swap' ||
          !current.nativeIntentsInternalDestination ||
          current.nativeIntentsQuoteHandle !== nativeIntentsQuoteHandle ||
          wallet.currentNetwork !== currentNetwork ||
          wallet.currentWalletId !== effectiveWalletId ||
          wallet.currentAccountId !== effectiveAccountId
        )
          return
        if (status) {
          updateSwapStatus(status)
          if (['SUCCESS', 'FAILED', 'REFUNDED'].includes(status.status)) return
        }
      } catch {
        // A later check can recover after temporary service worker or provider failures.
      }
      if (active) timer = setTimeout(() => void recheck(), 5_000)
    }
    void recheck()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [
    nativeIntentsInternalDestination,
    nativeIntentsQuoteHandle,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    updateSwapStatus
  ])

  useEffect(() => {
    if (swapStatusPollingProvider !== 'rhea-swap') return

    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const recheck = async () => {
      try {
        const response: unknown = await chrome.runtime.sendMessage({
          type: 'RECHECK_PENDING_TRANSACTIONS'
        })
        if (!active) return
        const rheaPending =
          typeof response === 'object' && response !== null
            ? Reflect.get(response, 'rheaPending')
            : undefined
        if (rheaPending === false) return
      } catch {
        // The persistent alarm remains the fallback when the service worker is unavailable.
      }
      if (active) timer = setTimeout(() => void recheck(), RHEA_STATUS_RECHECK_INTERVAL_MS)
    }
    void recheck()

    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [rheaQuoteHandle, swapStatusPollingProvider])

  useEffect(() => {
    if (!activityTransactionId || rheaQuoteHandle) return
    const activityStatus = scopedOriginActivity?.status
    if (activityStatus === 'final' || activityStatus === 'failed') return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const recheck = async () => {
      try {
        await chrome.runtime.sendMessage({ type: 'RECHECK_FAST_PENDING_TRANSACTIONS' })
      } catch {
        // The persistent alarm remains the fallback when the service worker is unavailable.
      }
      if (active) timer = setTimeout(() => void recheck(), RHEA_STATUS_RECHECK_INTERVAL_MS)
    }
    void recheck()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [activityTransactionId, rheaQuoteHandle, scopedOriginActivity?.status])

  useEffect(() => {
    setDestinationConfirmations(null)
    if (!waitsForZcashDestination || !destinationZcashTxHash) return

    const controller = new AbortController()
    void pollingTransactionConfirmations(
      getNetworkConfig(currentNetwork),
      destinationZcashTxHash,
      ZCASH_CONFIRMATIONS,
      setDestinationConfirmations,
      { interval: 5_000, signal: controller.signal }
    ).catch(error => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      console.error('[TransactionOutcome] Zcash confirmation polling failed:', error)
    })

    return () => controller.abort()
  }, [currentNetwork, destinationZcashTxHash, waitsForZcashDestination])

  useEffect(() => {
    const listener = (message: any, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      const currentData = dataRef.current

      if (
        message.type === 'CROSS_CHAIN_STATUS_UPDATED' &&
        currentData?.type === 'swap' &&
        !currentData.nativeIntentsInternalDestination
      ) {
        if (
          (typeof message.quoteHandle === 'string' &&
            message.quoteHandle !== currentData.rheaQuoteHandle) ||
          (typeof message.depositAddress === 'string' &&
            message.depositAddress !== currentData.depositAddress)
        ) {
          return
        }
        const { updateSwapStatus } = useTransactionResultStore.getState()
        updateSwapStatus(message.status)
      }
    }

    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [])

  return {
    confidentialPlan,
    setConfidentialPlan,
    destinationConfirmations,
    scopedOriginActivity,
    scopedConfidentialPlan,
    pendingOrder,
    orderToAuthorize,
    setOrderToAuthorize,
    authorizingOrder,
    setAuthorizingOrder
  }
}
