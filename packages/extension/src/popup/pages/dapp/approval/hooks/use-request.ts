import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  canRetryPendingApprovalLoad,
  parsePendingApprovalResponse,
  type DAppApprovalRequest
} from '@/services/dapp/dapp-approval-request'
import { presentDAppSite } from '@/services/dapp/dapp-site'
import { isZcashBoundApprovalAction } from '../utils/actions'
import { readPreselectedIds, readScopeSelections } from '../utils/accounts'

type ReviewUpdate =
  | { type: 'DAPP_NETWORK_FEE_TIER_CHANGE'; feeTier: NetworkFeeTier }
  | { type: 'DAPP_EVM_APPROVAL_AMOUNT_CHANGE'; amountRaw: string }
  | { type: 'DAPP_EVM_FEE_SELECTION_CHANGE'; feeSelection: EvmFeeSelection }
  | { type: 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE'; enabled: boolean }

interface LoadedApproval {
  request: DAppApprovalRequest
  reviewData?: Record<string, unknown>
  selectedIds: string[]
  selectedScopes: Record<string, string[]>
}

const emptyData = {}

export function useRequest(requestId: string | null) {
  const { t } = useTranslation()
  const [loaded, setLoaded] = useState<LoadedApproval | null>(null)
  const current = loaded?.request.id === requestId ? loaded : null
  const request = current?.request
  const site = presentDAppSite(request?.origin, request?.data)
  const action = request?.action ?? 'unknown'
  const viewingKeyReview = request?.action === 'exportViewingKey' ? request : null
  const approvalBinding =
    request?.walletId && request.accountId && isZcashBoundApprovalAction(action)
      ? { walletId: request.walletId, accountId: request.accountId }
      : null
  const data: any = current?.reviewData ?? request?.data ?? emptyData
  const [error, setError] = useState<string | { key: MessageKey }>(
    requestId ? '' : { key: 'dapp.invalidRequest' }
  )
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [canRetryLoad, setCanRetryLoad] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [readyRequest, setReadyRequest] = useState<DAppApprovalRequest>()
  const walletReady = Boolean(approvalBinding || (request && request === readyRequest))
  const fetchedRequestId = useRef<string | null>(null)

  useEffect(() => {
    if (!requestId) return

    if (fetchedRequestId.current === requestId) return

    fetchedRequestId.current = requestId
    setLoaded(null)
    setError('')
    setCanRetryLoad(false)
    let cancelled = false

    chrome.runtime.sendMessage({ type: 'GET_PENDING_REQUEST', requestId }, (response: unknown) => {
      if (cancelled) return
      const runtimeError = chrome.runtime.lastError
      if (runtimeError) {
        setCanRetryLoad(true)
        setError({ key: 'dapp.loadApprovalFailed' })
        return
      }

      const parsed = parsePendingApprovalResponse(response, requestId)
      if (parsed.status === 'error') {
        setCanRetryLoad(canRetryPendingApprovalLoad(parsed.error))
        setError(parsed.error)
        return
      }

      const request = parsed.request
      const connectionData = request.action === 'exportViewingKey' ? emptyData : request.data
      setLoaded({
        request,
        selectedIds: readPreselectedIds(connectionData),
        selectedScopes: readScopeSelections(connectionData)
      })
    })

    return () => {
      cancelled = true
      if (fetchedRequestId.current === requestId) fetchedRequestId.current = null
    }
  }, [requestId, loadAttempt])

  useEffect(() => {
    if (!request || (action !== 'sendTransaction' && action !== 'shieldFunds') || walletReady)
      return
    let cancelled = false
    zcashWalletRuntimeClient
      .waitForAccountReady(20000)
      .then(() => !cancelled && setReadyRequest(request))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [request, action, walletReady])

  const setData = useCallback(
    (
      update:
        | Record<string, unknown>
        | ((previous: Record<string, unknown>) => Record<string, unknown>)
    ) => {
      setLoaded(previous => {
        if (!request || request.action === 'exportViewingKey' || previous?.request !== request)
          return previous
        const reviewData =
          typeof update === 'function' ? update(previous.reviewData ?? request.data) : update
        return { ...previous, reviewData }
      })
    },
    [request]
  )

  const updateReview = async (message: ReviewUpdate, failure: MessageKey, invalid: MessageKey) => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    const response: unknown = await chrome.runtime.sendMessage({ ...message, requestId })
    if (typeof response !== 'object' || response === null || Array.isArray(response)) {
      throw new Error(t(failure))
    }
    const responseError = Reflect.get(response, 'error')
    if (typeof responseError === 'string') throw new Error(responseError)
    const updatedData = Reflect.get(response, 'data')
    if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
      throw new Error(t(invalid))
    }
    setData(updatedData)
  }

  return {
    requestId,
    request,
    site,
    action,
    viewingKeyReview,
    data,
    setData,
    updateReview,
    error,
    setError,
    retryLoad: () => setLoadAttempt(value => value + 1),
    canRetryLoad,
    setCanRetryLoad,
    isLoading,
    setIsLoading,
    walletReady,
    approvalBinding,
    selectedIds: current?.selectedIds ?? [],
    setSelectedIds: (update: string[] | ((previous: string[]) => string[])) =>
      setLoaded(previous =>
        previous && previous.request === request
          ? {
              ...previous,
              selectedIds: typeof update === 'function' ? update(previous.selectedIds) : update
            }
          : previous
      ),
    selectedScopes: current?.selectedScopes ?? {},
    setSelectedScopes: (update: (previous: Record<string, string[]>) => Record<string, string[]>) =>
      setLoaded(previous => {
        if (!previous || previous.request !== request) return previous
        const selectedScopes = update(previous.selectedScopes)
        return selectedScopes === previous.selectedScopes
          ? previous
          : { ...previous, selectedScopes }
      }),
    fetchedRequestId
  }
}

export type ApprovalRequestState = ReturnType<typeof useRequest>
