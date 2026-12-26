import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from '../../../provider/Router'
import {
  clearHomeActivityAssetFilter,
  clearHomeTransactionFocus
} from '../../../services/home-navigation'
import { readHomeRoute } from '../route'

export function useRouteSync({
  effectiveWalletId,
  effectiveAccountId,
  modeScopeKey
}: {
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly modeScopeKey: string
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const route = readHomeRoute(location.search)
  const [focusTransactionId, setFocusTransactionId] = useState<string | null>(
    () => route.transactionId
  )

  useEffect(() => {
    const shieldPath = readHomeRoute(location.search).legacyShieldPath
    if (shieldPath) navigate.replace(shieldPath)
  }, [location.search, navigate])

  useEffect(() => {
    const nextRoute = readHomeRoute(location.search)
    if (nextRoute.legacyShieldPath) return
    if (nextRoute.transactionId) setFocusTransactionId(nextRoute.transactionId)
    const cleanPath = clearHomeTransactionFocus(location.search)
    if (cleanPath !== null) navigate.replace(cleanPath)
  }, [location.search, navigate])

  const previousActivityScope = useRef<string | null>(null)
  useEffect(() => {
    if (!effectiveWalletId || !effectiveAccountId) return
    const previousScope = previousActivityScope.current
    previousActivityScope.current = modeScopeKey
    if (previousScope && previousScope !== modeScopeKey && route.assetId) {
      navigate.replace(clearHomeActivityAssetFilter(location.search))
    }
  }, [
    route.assetId,
    effectiveWalletId,
    effectiveAccountId,
    modeScopeKey,
    location.search,
    navigate
  ])

  return {
    location,
    navigate,
    activeTab: route.activeTab,
    requestedAssetDomain: route.requestedAssetDomain,
    activityFilterAssetId: route.assetId,
    focusTransactionId,
    setFocusTransactionId
  }
}
