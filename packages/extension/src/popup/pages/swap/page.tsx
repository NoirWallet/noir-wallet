import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { SwapPage } from '@/popup/pages/swap/swap-page'
import { PublicPrivacySendPage } from '@/popup/pages/send/public-privacy-send-page'
import { IncognitoTransferPage } from '@/popup/pages/transactions/locked-page/page'
import {
  isIncognitoSwapRoute,
  isOrdinarySwapRoute,
  isPublicPrivacySendRoute,
  resolveSwapBalanceDomain,
  swapSearchWithDomain
} from '@/popup/pages/swap/swap-route'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'

export function SwapRoute() {
  const [params] = useSearchParams()
  const resumeApprovalId = params.get('resumeApproval')
  const [resumePurpose, setResumePurpose] = useState<string | null | undefined>(
    resumeApprovalId ? undefined : null
  )

  useEffect(() => {
    if (!resumeApprovalId) {
      setResumePurpose(null)
      return
    }
    let cancelled = false
    void swapApprovalContinuationClient
      .get(resumeApprovalId)
      .then(record => {
        if (!cancelled) setResumePurpose(record?.purpose ?? null)
      })
      .catch(() => {
        if (!cancelled) setResumePurpose(null)
      })
    return () => {
      cancelled = true
    }
  }, [resumeApprovalId])

  if (isPublicPrivacySendRoute(params) || resumePurpose === 'public-private-send') {
    return <PublicPrivacySendPage />
  }
  if (resumeApprovalId && resumePurpose === undefined) return null
  if (isIncognitoSwapRoute(params)) return <IncognitoTransferPage />
  if (!isOrdinarySwapRoute(params)) return <IncognitoTransferPage />
  return <OrdinarySwapRoute params={params} />
}

function OrdinarySwapRoute({ params }: { readonly params: URLSearchParams }) {
  const domain = resolveSwapBalanceDomain(params)
  const canonical = swapSearchWithDomain(params, domain)
  const needsCanonical = params.get('balanceDomain') !== domain

  if (needsCanonical) {
    const search = canonical.toString()
    return <Navigate to={search ? `/swap?${search}` : '/swap'} replace />
  }
  return <SwapPage />
}
