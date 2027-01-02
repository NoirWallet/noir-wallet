import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from '../../../provider/Router'
import { clearHomeActivityAssetFilter, clearHomeTransactionFocus } from '../utils/home-navigation'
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
  const { transactionId, assetId, activeTab, requestedAssetDomain, legacyShieldPath } =
    readHomeRoute(location.search)
  const [focusTransactionId, setFocusTransactionId] = useState(transactionId)

  useEffect(() => {
    if (legacyShieldPath) {
      navigate.replace(legacyShieldPath)
      return
    }
    if (transactionId) setFocusTransactionId(transactionId)
    const cleanPath = clearHomeTransactionFocus(location.search)
    if (cleanPath !== null) navigate.replace(cleanPath)
  }, [location.search, navigate, legacyShieldPath, transactionId])

  const previousActivityScope = useRef<string | null>(null)
  useEffect(() => {
    if (!effectiveWalletId || !effectiveAccountId) return
    const previousScope = previousActivityScope.current
    previousActivityScope.current = modeScopeKey
    if (previousScope && previousScope !== modeScopeKey && assetId) {
      navigate.replace(clearHomeActivityAssetFilter(location.search))
    }
  }, [assetId, effectiveWalletId, effectiveAccountId, modeScopeKey, location.search, navigate])

  return {
    location,
    navigate,
    activeTab,
    requestedAssetDomain,
    activityFilterAssetId: assetId,
    focusTransactionId,
    setFocusTransactionId
  }
}
