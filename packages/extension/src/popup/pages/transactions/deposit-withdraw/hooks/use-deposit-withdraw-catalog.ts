import type { DepositWithdrawSession } from './use-deposit-withdraw-session'
import type { ConfidentialFundingReview } from '@/core/transactions/confidential-funding'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { IntentsManagedAsset, NearIntentsToken } from '@/services/clients/near-intents/types'
import {
  canAuthorizeNearConfidentialShield,
  nearShieldKeyUnsupported
} from '@/popup/pages/shield/model/login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { getPrivateTransferChainIds } from '@/popup/services/private-balance-transfer'
import { getShieldTransferChainIds } from '@/popup/pages/shield/model/transfer'
import { initialBalanceTransferDraft } from '@/popup/services/balance-transfer-draft'
import { readShieldTransferPreference } from '@/popup/pages/shield/model/transfer-preference'
import { resolveManagedNearIntentsCatalog } from '@/services/clients/near-intents/asset-manager-client'
import { swapTokenCatalogClient } from '@/popup/pages/swap/client/token-catalog-client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'

export function useDepositWithdrawCatalog(session: DepositWithdrawSession) {
  const {
    activeAccount,
    currentNetwork,
    domainPicker,
    receiveEntry,
    fixedDirection,
    pickerAccountId,
    effective,
    usesConfidentialBalances,
    accountLoading,
    endpointRuntimeKey,
    preferenceKey,
    setLoadedPreference,
    userEditedMove,
    explicitAssetSelection,
    routeAssetId,
    userPickedMethod,
    launchHasDraft,
    draftState,
    scopeKey,
    walletMode,
    routeFrom,
    routeTo,
    intent,
    setDraftScope,
    setFrom,
    setTo,
    setSelectedAssetId,
    setDestinationAssetId,
    setAmount,
    setShieldSlippageBps,
    setMethod,
    setEvmMoveFee,
    setMaxSelected,
    setShieldActivity,
    setAssetPickerOpen,
    startsWithPicker,
    setNetworkPickerOpen,
    setDomainPicker,
    setProviderPickerOpen,
    setPickerAccountId,
    setPreferenceAppliedScope,
    location,
    draftScope,
    routerNavigate,
    selectedAssetId,
    destinationAssetId,
    from,
    to,
    amount,
    method,
    maxSelected
  } = session
  const [catalogReady, setCatalogReady] = useState(false)
  const [managedAssets, setManagedAssets] = useState<readonly IntentsManagedAsset[]>([])
  const [catalogTokens, setCatalogTokens] = useState<readonly NearIntentsToken[]>([])
  const shieldChainIds = useMemo(
    () => getShieldTransferChainIds(activeAccount, currentNetwork === 'mainnet'),
    [activeAccount, currentNetwork]
  )
  const privateChainIds = useMemo(
    () => getPrivateTransferChainIds(activeAccount, currentNetwork === 'mainnet'),
    [activeAccount, currentNetwork]
  )
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const blockIntentWithdraw =
    nearShieldKeyUnsupported(activeAccount, nearMessageKey) &&
    (fixedDirection === 'unshield' || intent === 'withdraw')
  const canLoadShield =
    shieldChainIds.length > 0 ||
    privateChainIds.length > 0 ||
    canAuthorizeNearConfidentialShield(activeAccount, currentNetwork === 'mainnet', nearMessageKey)
  const hardwareShield = canLoadShield && activeAccount?.walletSource.kind === 'hardware'
  const shieldPickerOpen =
    domainPicker !== null &&
    !receiveEntry &&
    !fixedDirection &&
    pickerAccountId === effective?.accountId
  const shieldBalanceKey = `${currentNetwork}:${effective?.walletId ?? ''}:${effective?.accountId ?? ''}`
  const {
    balances: shieldBalances,
    loading: loadingShieldBalances,
    connecting: shieldConnecting,
    error: shieldBalanceError,
    errorCode: shieldBalanceErrorCode,
    refreshBalances: loadShieldBalances
  } = useShieldBalances({
    hardware: hardwareShield,
    active: usesConfidentialBalances || shieldPickerOpen,
    enabled: canLoadShield,
    scope: effective
      ? { network: currentNetwork, keyDomainId: effective.walletId, accountId: effective.accountId }
      : null
  })
  const [hardwareReviewNeedsAuthorization, setHardwareReviewNeedsAuthorization] = useState(false)
  const shieldNeedsAuthorization =
    hardwareShield &&
    (shieldBalanceErrorCode === 'authorization_required' || hardwareReviewNeedsAuthorization)
  const shieldConnection = shieldNeedsAuthorization
    ? 'required'
    : shieldBalances
      ? 'connected'
      : accountLoading || loadingShieldBalances
        ? 'checking'
        : 'required'
  const [shieldError, setShieldError] = useState<string | null>(null)
  const [preparingShield, setPreparingShield] = useState(false)
  const [confirmingShield, setConfirmingShield] = useState(false)
  const confirmingShieldRef = useRef(false)
  const preparingShieldRef = useRef(false)
  const [confirmUncertain, setConfirmUncertain] = useState(false)
  const [cancellingShield, setCancellingShield] = useState(false)
  const confirmAttemptedPlanId = useRef<string | null>(null)
  const reviewAttempt = useRef<{ key: string; dedupKey: string } | null>(null)
  const [feeRefresh, setFeeRefresh] = useState<{
    planId: string
    selection: EvmFeeSelection
    cancelled: boolean
  } | null>(null)
  const feeRefreshRef = useRef(feeRefresh)
  const updateFeeRefresh = (next: typeof feeRefresh) => {
    feeRefreshRef.current = next
    setFeeRefresh(next)
  }
  const [preparedShield, setPreparedShield] = useState<{
    key: string
    review: ConfidentialFundingReview
    sourcePriceUsd: string | null
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    setCatalogReady(false)
    void (async () => {
      try {
        const cached = await swapTokenCatalogClient.readCached()
        if (!cancelled && cached.length) {
          setCatalogTokens(cached)
          setManagedAssets(resolveManagedNearIntentsCatalog(cached))
        }
        const tokens = await swapTokenCatalogClient.refresh()
        if (!cancelled) {
          setCatalogTokens(tokens)
          setManagedAssets(resolveManagedNearIntentsCatalog(tokens))
        }
      } catch {
        if (!cancelled) {
          setCatalogTokens([])
          setManagedAssets([])
        }
      } finally {
        if (!cancelled) setCatalogReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [currentNetwork, endpointRuntimeKey])

  useEffect(() => {
    if (!preferenceKey) return
    let cancelled = false
    void chrome.storage.local
      .get(preferenceKey)
      .then(result => {
        if (cancelled) return
        setLoadedPreference({
          key: preferenceKey,
          value: readShieldTransferPreference(result[preferenceKey])
        })
      })
      .catch(() => {
        if (!cancelled) setLoadedPreference({ key: preferenceKey, value: null })
      })
    return () => {
      cancelled = true
    }
  }, [preferenceKey])

  useEffect(() => {
    setHardwareReviewNeedsAuthorization(false)
    setShieldError(null)
  }, [shieldBalanceKey, usesConfidentialBalances])

  useEffect(() => {
    if (!shieldBalances) return
    setHardwareReviewNeedsAuthorization(false)
  }, [shieldBalances])

  useEffect(() => {
    userEditedMove.current = false
    explicitAssetSelection.current = Boolean(routeAssetId)
    userPickedMethod.current = launchHasDraft
    const draft = initialBalanceTransferDraft({
      state: draftState,
      scope: scopeKey,
      mode: walletMode,
      routeFrom,
      routeTo,
      routeAssetId,
      intent
    })
    setDraftScope(scopeKey)
    setFrom(draft.from)
    setTo(draft.to)
    setSelectedAssetId(draft.assetId)
    setDestinationAssetId(draft.destinationAssetId ?? null)
    setAmount(draft.amount)
    setShieldSlippageBps(1)
    setMethod(draft.method)
    setEvmMoveFee({ kind: 'tier', tier: 'standard' })
    setMaxSelected(draft.maxSelected)
    setPreparingShield(false)
    setConfirmingShield(false)
    setCancellingShield(false)
    setShieldActivity(null)
    setShieldError(null)
    setConfirmUncertain(false)
    reviewAttempt.current = null
    updateFeeRefresh(null)
    setAssetPickerOpen(startsWithPicker)
    setNetworkPickerOpen(false)
    setDomainPicker(null)
    setProviderPickerOpen(false)
    setPickerAccountId(null)
    setPreferenceAppliedScope(null)
  }, [scopeKey, location.pathname, location.search])

  useEffect(() => {
    if (fixedDirection || !effective || draftScope !== scopeKey) return
    const previousState =
      location.state && typeof location.state === 'object' && !Array.isArray(location.state)
        ? location.state
        : {}
    routerNavigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: {
        ...previousState,
        moveDraft: {
          scope: scopeKey,
          assetId: selectedAssetId,
          destinationAssetId,
          from,
          to,
          amount,
          method,
          maxSelected
        }
      }
    })
  }, [
    effective?.walletId,
    effective?.accountId,
    draftScope,
    scopeKey,
    selectedAssetId,
    destinationAssetId,
    from,
    to,
    amount,
    method,
    maxSelected,
    fixedDirection,
    location.pathname,
    location.search,
    routerNavigate
  ])
  return {
    catalogReady,
    setCatalogReady,
    managedAssets,
    setManagedAssets,
    catalogTokens,
    setCatalogTokens,
    shieldChainIds,
    privateChainIds,
    canLoadShield,
    blockIntentWithdraw,
    hardwareShield,
    shieldPickerOpen,
    shieldBalanceKey,
    shieldBalances,
    loadingShieldBalances,
    shieldConnecting,
    shieldBalanceError,
    shieldBalanceErrorCode,
    loadShieldBalances,
    hardwareReviewNeedsAuthorization,
    setHardwareReviewNeedsAuthorization,
    shieldNeedsAuthorization,
    shieldConnection,
    shieldError,
    setShieldError,
    preparingShield,
    setPreparingShield,
    confirmingShield,
    setConfirmingShield,
    confirmingShieldRef,
    preparingShieldRef,
    confirmUncertain,
    setConfirmUncertain,
    cancellingShield,
    setCancellingShield,
    confirmAttemptedPlanId,
    reviewAttempt,
    feeRefresh,
    setFeeRefresh,
    feeRefreshRef,
    updateFeeRefresh,
    preparedShield,
    setPreparedShield
  }
}

export type DepositWithdrawCatalog = ReturnType<typeof useDepositWithdrawCatalog>
