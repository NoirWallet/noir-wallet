import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  loadPendingApproval,
  updateApprovalReview,
  type DAppApprovalRequest
} from '@/services/dapp/dapp-approval-request'
import { presentDAppSite } from '@/services/dapp/dapp-site'
import { isZcashBoundApprovalAction } from '../utils/actions'
import { readPreselectedIds, readScopeSelections } from '../utils/accounts'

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
  const action: DAppApprovalRequest['action'] | 'unknown' = request?.action ?? 'unknown'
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

    void loadPendingApproval(requestId).then(parsed => {
      if (cancelled) return
      if (parsed.status === 'transport-error') {
        setCanRetryLoad(true)
        setError({ key: 'dapp.loadApprovalFailed' })
        return
      }

      if (parsed.status === 'error') {
        setCanRetryLoad(parsed.retryable)
        setError({ key: parsed.retryable ? 'dapp.loadApprovalFailed' : 'dapp.approvalUnavailable' })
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

  const updateReview = async (
    message: Parameters<typeof updateApprovalReview>[1],
    failure: MessageKey,
    invalid: MessageKey
  ) => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    setData(
      await updateApprovalReview(requestId, message, { failed: t(failure), invalid: t(invalid) })
    )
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
