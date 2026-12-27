import { useEffect, useRef, useState } from 'react'
import type { MessageKey } from '@/i18n'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  canRetryPendingApprovalLoad,
  parsePendingApprovalResponse,
  type DAppApprovalRequest
} from '@/services/dapp/dapp-approval-request'
import { presentDAppSite } from '@/services/dapp/dapp-site'
import { isZcashBoundApprovalAction } from '../utils/actions'
import { readPreselectedIds, readScopeSelections } from '../utils/accounts'
import type { ApprovalBinding } from './use-scope'

export function useRequest(requestId: string | null) {
  const [approvalBinding, setApprovalBinding] = useState<ApprovalBinding | null>(null)
  const [loadedRequest, setLoadedRequest] = useState<DAppApprovalRequest | null>(null)
  const request = loadedRequest?.id === requestId ? loadedRequest : null
  const site = presentDAppSite(request?.origin, request?.data)
  const action = request?.action ?? 'unknown'
  const viewingKeyReview = request?.action === 'exportViewingKey' ? request : null
  const [data, setData] = useState<any>({})
  const [error, setError] = useState<string | { key: MessageKey }>(
    requestId ? '' : { key: 'dapp.invalidRequest' }
  )
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [canRetryLoad, setCanRetryLoad] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [walletReady, setWalletReady] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedScopes, setSelectedScopes] = useState<Record<string, string[]>>({})
  const fetchedRequestId = useRef<string | null>(null)

  useEffect(() => {
    if (!requestId) return

    if (fetchedRequestId.current === requestId) return

    fetchedRequestId.current = requestId
    setLoadedRequest(null)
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

      const requestData: Record<string, unknown> = { ...parsed.request.data }
      setData(requestData)
      if (
        isZcashBoundApprovalAction(parsed.request.action) &&
        parsed.request.walletId &&
        parsed.request.accountId
      ) {
        setApprovalBinding({
          walletId: parsed.request.walletId,
          accountId: parsed.request.accountId
        })
        setWalletReady(true)
      }
      setSelectedIds(readPreselectedIds(requestData))
      setSelectedScopes(readScopeSelections(requestData))
      setLoadedRequest(parsed.request)
    })

    return () => {
      cancelled = true
      if (fetchedRequestId.current === requestId) fetchedRequestId.current = null
    }
  }, [requestId, loadAttempt])

  const isSend = action === 'sendTransaction'
  const isShield = action === 'shieldFunds'

  useEffect(() => {
    if ((!isSend && !isShield) || walletReady || approvalBinding) return
    let cancelled = false
    zcashWalletRuntimeClient
      .waitForAccountReady(20000)
      .then(() => !cancelled && setWalletReady(true))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isSend, isShield, walletReady, approvalBinding])

  return {
    requestId,
    request,
    site,
    action,
    viewingKeyReview,
    data,
    setData,
    error,
    setError,
    retryLoad: () => setLoadAttempt(value => value + 1),
    canRetryLoad,
    setCanRetryLoad,
    isLoading,
    setIsLoading,
    walletReady,
    approvalBinding,
    selectedIds,
    setSelectedIds,
    selectedScopes,
    setSelectedScopes,
    fetchedRequestId
  }
}

export type ApprovalRequestState = ReturnType<typeof useRequest>
