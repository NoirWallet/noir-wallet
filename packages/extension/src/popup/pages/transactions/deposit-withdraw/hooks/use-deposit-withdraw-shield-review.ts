import type { DepositWithdrawCatalog } from './use-deposit-withdraw-catalog'
import type { DepositWithdrawQuote } from './use-deposit-withdraw-quote'
import type { DepositWithdrawSelection } from './use-deposit-withdraw-selection'
import type { DepositWithdrawSession } from './use-deposit-withdraw-session'
import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/core/transactions/confidential-funding'
import type { ConfidentialActivityDisplay } from '@/popup/components/transaction/ConfidentialActivitySheet'
import type { ConfidentialFundingPlan } from '@/core/transactions/confidential-funding'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { areEvmFeeSelectionsEqual } from '@/infrastructure/chains/evm'
import {
  buildFixedShieldFundsRequest,
  matchesFixedShieldFundsRecipient
} from '@/popup/pages/shield/model/funds-route'
import {
  buildShieldTransferRequest,
  canOpenShieldActivity,
  hasShieldTransferStarted,
  isUnsignedShieldTerminal,
  matchesShieldReview
} from '@/popup/pages/shield/model/transfer'
import { shieldActionErrorMessage } from '../deposit-withdraw-model'
import { confidentialFundingClient } from '@/popup/pages/shield/client/confidential-funding-client'
import { balanceTransferDomainLabel as domainLabel } from '@/popup/services/private-balance-transfer'
import { findAssetPrice } from '@/core/prices'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { homeActivityPath } from '@/popup/services/home-navigation'
import { openConfidentialActivity } from '@/popup/components/transaction/ConfidentialActivitySheet'
import { useEffect, useLayoutEffect, useRef } from 'react'

export function useDepositWithdrawShieldReview(
  session: DepositWithdrawSession,
  catalogState: DepositWithdrawCatalog,
  selection: DepositWithdrawSelection,
  quote: DepositWithdrawQuote
) {
  const {
    routeKey,
    method,
    fixedProvider,
    managedAsset,
    from,
    privateAddress,
    mainAddress,
    targetAddress,
    shieldAmountState,
    maxSelected,
    slippageBps,
    preparedShield,
    confirmAttemptedPlanId,
    evmMoveFee,
    fixedDirection,
    scopeKey,
    fixedShield,
    shieldActivity,
    nativeReceiveState,
    preparingShield,
    confirmingShield,
    cancellingShield,
    setPreparedShield,
    reviewAttempt,
    updateFeeRefresh,
    shieldNeedsAuthorization,
    maximumShield,
    confirmUncertain,
    confirmingShieldRef,
    setShieldError,
    scopeStillCurrent,
    setHardwareReviewNeedsAuthorization,
    loadShieldBalances,
    preparingShieldRef,
    canReviewShield,
    selected,
    effective,
    setPreparingShield,
    currentNetwork,
    to,
    fixedNearZecWithdraw,
    zcashPublicAddress,
    clusterSelected,
    destination,
    addressFor,
    setConfirmUncertain,
    setEvmMoveFee,
    assetPrices,
    hardwareShield,
    nativeFeeAsset,
    setAmount,
    setMaxSelected,
    accountName,
    setShieldActivity,
    navigate,
    setCancellingShield,
    feeRefreshRef,
    setConfirmingShield,
    goBack
  } = { ...session, ...catalogState, ...selection, ...quote }
  const shieldReviewKeyForFee = (feeSelection: EvmFeeSelection) =>
    JSON.stringify([
      routeKey,
      method,
      fixedProvider,
      managedAsset?.protocolAssetId,
      from === 'private' ? privateAddress : mainAddress,
      targetAddress,
      shieldAmountState?.amountRaw,
      maxSelected,
      slippageBps,
      feeSelection
    ])
  const submittedShieldReview =
    preparedShield && confirmAttemptedPlanId.current === preparedShield.review.planId
  const shieldReviewKey = submittedShieldReview
    ? preparedShield.key
    : shieldReviewKeyForFee(evmMoveFee)
  const latestShieldReviewKey = useRef(shieldReviewKey)
  latestShieldReviewKey.current = shieldReviewKey
  const activeShieldReview = preparedShield?.key === shieldReviewKey ? preparedShield.review : null
  const discardPreparedOnExit = useRef<string | null>(null)
  discardPreparedOnExit.current = preparedShield?.review.planId ?? null
  useEffect(() => {
    if (!fixedDirection) return
    return () => {
      const id = discardPreparedOnExit.current
      if (id && id !== confirmAttemptedPlanId.current)
        void confidentialFundingClient.cancel(id).catch(() => {})
    }
  }, [fixedDirection, scopeKey])
  const stateChange = useRef(fixedShield?.onStateChange)
  stateChange.current = fixedShield?.onStateChange
  const reviewing = Boolean(activeShieldReview || shieldActivity || nativeReceiveState.reviewing)
  const busy = preparingShield || confirmingShield || cancellingShield || nativeReceiveState.busy
  const submittingShield =
    confirmingShield && confirmAttemptedPlanId.current === activeShieldReview?.planId
  const fullHeight = Boolean(shieldActivity || submittingShield)
  useLayoutEffect(() => {
    stateChange.current?.({ reviewing, busy, fullHeight })
  }, [reviewing, busy, fullHeight])
  useLayoutEffect(
    () => () => stateChange.current?.({ reviewing: false, busy: false, fullHeight: false }),
    []
  )
  useEffect(() => {
    if (!preparedShield || preparedShield.key === shieldReviewKey) return
    if (confirmAttemptedPlanId.current !== preparedShield.review.planId)
      void confidentialFundingClient.cancel(preparedShield.review.planId).catch(() => {})
    setPreparedShield(null)
    reviewAttempt.current = null
    updateFeeRefresh(null)
  }, [shieldReviewKey, preparedShield])
  const connectShieldRequired = from === 'shield' && shieldNeedsAuthorization
  useEffect(() => {
    if (!maximumShield || !activeShieldReview || confirmingShield || confirmUncertain) return
    const timer = window.setTimeout(
      () => {
        if (
          confirmingShieldRef.current ||
          confirmAttemptedPlanId.current === activeShieldReview.planId
        )
          return
        void confidentialFundingClient.cancel(activeShieldReview.planId).catch(() => {})
        setPreparedShield(null)
        setShieldError('Shield review expired. Try again.')
      },
      Math.max(0, activeShieldReview.expiresAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [maximumShield, activeShieldReview, confirmingShield, confirmUncertain])
  const connectShield = async () => {
    if (!scopeStillCurrent()) return
    setHardwareReviewNeedsAuthorization(true)
    if ((await loadShieldBalances(true)) && scopeStillCurrent()) {
      setHardwareReviewNeedsAuthorization(false)
    }
  }
  const prepareShield = async (
    feeSelection: EvmFeeSelection = evmMoveFee,
    replacingReview = false
  ): Promise<boolean> => {
    if (
      preparingShieldRef.current ||
      (!replacingReview && !canReviewShield) ||
      !selected ||
      !managedAsset ||
      !effective ||
      !shieldAmountState?.amountRaw ||
      !scopeStillCurrent()
    )
      return false
    const key = shieldReviewKeyForFee(feeSelection)
    const expectedKey = shieldReviewKey
    if (reviewAttempt.current?.key !== key)
      reviewAttempt.current = { key, dedupKey: `move:${crypto.randomUUID()}` }
    const dedupKey = reviewAttempt.current.dedupKey
    preparingShieldRef.current = true
    setPreparingShield(true)
    setShieldError(null)
    try {
      const commonRequest = {
        network: currentNetwork,
        keyDomainId: effective.walletId,
        accountId: effective.accountId,
        amountRaw: shieldAmountState.amountRaw,
        asset: selected.asset,
        chain: selected.chain,
        managed: managedAsset,
        slippageBps,
        ...(from === 'shield' ? {} : { feeSelection }),
        dedupKey
      }
      const request = fixedDirection
        ? buildFixedShieldFundsRequest({
            ...commonRequest,
            direction: fixedDirection,
            accountDomain:
              (fixedDirection === 'shield' ? from : to) === 'private' ? 'private' : 'public',
            ownTransparentAddress: fixedNearZecWithdraw ? zcashPublicAddress : undefined
          })
        : buildShieldTransferRequest({
            ...commonRequest,
            from,
            to,
            method: clusterSelected ? 'cluster' : 'directly',
            ...(from === 'shield' && destination ? { destination } : {})
          })
      const result = await confidentialFundingClient.prepare(request)
      if (!scopeStillCurrent() || latestShieldReviewKey.current !== expectedKey) {
        if (result.phase === 'prepared')
          void confidentialFundingClient.cancel(result.planId).catch(() => {})
        return false
      }
      if (result.phase !== 'prepared') {
        const status = await checkShieldPlan(result.planId, expectedKey)
        if (
          replacingReview &&
          scopeStillCurrent() &&
          latestShieldReviewKey.current === expectedKey
        ) {
          if (status !== 'started')
            throw new Error('Transfer review could not be prepared. Try again.')
        }
        if (status === 'started') reviewAttempt.current = null
        return false
      }
      if (result.expiresAt <= Date.now()) {
        void confidentialFundingClient.cancel(result.planId).catch(() => {})
        reviewAttempt.current = null
        throw new Error('Shield review expired. Try again.')
      }
      if (
        !matchesShieldReview(result, request) ||
        (fixedDirection &&
          !matchesFixedShieldFundsRecipient(
            result,
            request,
            fixedDirection === 'unshield' ? targetAddress : addressFor(from)
          ))
      ) {
        void confidentialFundingClient.cancel(result.planId).catch(() => {})
        throw new Error('Shield review changed. Try again.')
      }
      confirmAttemptedPlanId.current = null
      setConfirmUncertain(false)
      reviewAttempt.current = null
      if (replacingReview) setEvmMoveFee(feeSelection)
      setPreparedShield({
        key,
        review: result,
        sourcePriceUsd: findAssetPrice(assetPrices, selected.asset.asset.id)?.priceUsd ?? null
      })
      return true
    } catch (error) {
      if (scopeStillCurrent() && latestShieldReviewKey.current === expectedKey) {
        const message = error instanceof Error ? error.message : ''
        if (hardwareShield && message === CONFIDENTIAL_SESSION_REQUIRED_ERROR) {
          setHardwareReviewNeedsAuthorization(true)
          return false
        }
        const userMessage =
          message === 'Gas limit is below the estimated gas required'
            ? 'Gas limit is below the estimated gas required. Edit the network fee and try again.'
            : shieldActionErrorMessage(error, {
                source: selected.asset.metadata.symbol,
                fee: nativeFeeAsset?.metadata.symbol
              })
        setShieldError(userMessage)
        if (replacingReview) throw new Error(userMessage)
      }
      return false
    } finally {
      preparingShieldRef.current = false
      if (scopeStillCurrent()) setPreparingShield(false)
    }
  }
  const openShieldActivity = (plan: ConfidentialFundingPlan) => {
    if (
      scopeStillCurrent() &&
      plan.network === currentNetwork &&
      plan.keyDomainId === effective?.walletId &&
      plan.accountId === effective.accountId
    ) {
      setPreparedShield(null)
      setAmount('')
      setMaxSelected(false)
      setShieldError(null)
      setConfirmUncertain(false)
      reviewAttempt.current = null
      updateFeeRefresh(null)
      const domain = fixedDirection ? 'shield' : (plan.sourceDomain ?? from)
      const display: ConfidentialActivityDisplay | undefined = selected
        ? {
            operation: 'move',
            perspective: { viewedDomain: domain },
            amount: formatBaseUnitDecimalAmount(
              plan.source.amountRaw,
              selected.asset.metadata.decimals
            ),
            symbol: formatSymbol(selected.asset.metadata.symbol),
            from: `${accountName} · ${domainLabel(from)}`,
            recipient: `${accountName} · ${domainLabel(to)}`,
            network: selected.chain.chain.displayName
          }
        : undefined
      if (fixedDirection) setShieldActivity({ plan, display })
      else
        void openConfidentialActivity(
          plan,
          () => navigate(homeActivityPath(domain, plan.transactionId)),
          display
        )
    }
  }
  const checkShieldPlan = async (
    planId: string,
    expectedReviewKey?: string
  ): Promise<'prepared' | 'started' | 'pending' | 'failed' | null> => {
    const stillCurrent = () =>
      scopeStillCurrent() &&
      (expectedReviewKey === undefined || latestShieldReviewKey.current === expectedReviewKey)
    try {
      const plan = await confidentialFundingClient.get(planId)
      if (!stillCurrent()) return null
      if (canOpenShieldActivity(plan)) {
        openShieldActivity(plan)
        return 'started'
      }
      if (isUnsignedShieldTerminal(plan)) {
        if (maximumShield) confirmAttemptedPlanId.current = null
        setPreparedShield(null)
        setConfirmUncertain(false)
        setShieldError('Transfer was not started. Try again.')
        return 'failed'
      }
      if (plan.phase !== 'prepared') {
        setConfirmUncertain(true)
        setShieldError('Approval did not complete. Check status before trying again.')
        return 'pending'
      }
      if (maximumShield && plan.phase === 'prepared') confirmAttemptedPlanId.current = null
      setConfirmUncertain(false)
      return 'prepared'
    } catch {
      if (!scopeStillCurrent()) return null
      setConfirmUncertain(true)
      setShieldError('Transfer status unavailable. Check status before trying again.')
      return null
    }
  }
  const cancelShieldReview = async () => {
    const pending = activeShieldReview
    if (!pending || cancellingShield) return
    setCancellingShield(true)
    try {
      if (confirmAttemptedPlanId.current === pending.planId) {
        const status = await checkShieldPlan(pending.planId)
        if (status !== 'prepared') return
      }
      if (feeRefreshRef.current?.planId !== pending.planId || !feeRefreshRef.current.cancelled)
        await confidentialFundingClient.cancel(pending.planId)
      if (!scopeStillCurrent()) return
      setPreparedShield(null)
    } catch {
      if (scopeStillCurrent()) setPreparedShield(null)
    } finally {
      reviewAttempt.current = null
      updateFeeRefresh(null)
      if (scopeStillCurrent()) setCancellingShield(false)
    }
  }
  const confirmShield = async () => {
    const pending = activeShieldReview
    if (
      !pending ||
      confirmingShieldRef.current ||
      cancellingShield ||
      feeRefreshRef.current ||
      preparingShieldRef.current ||
      !scopeStillCurrent()
    )
      return
    if (!confirmUncertain && pending.expiresAt <= Date.now()) {
      setShieldError('Shield review expired. Try again.')
      return
    }
    confirmingShieldRef.current = true
    setConfirmingShield(true)
    setShieldError(null)
    try {
      if (confirmUncertain) {
        const status = await checkShieldPlan(pending.planId)
        if (status === 'prepared' && scopeStillCurrent())
          setShieldError('Transfer not started. Review and try again.')
        return
      }
      confirmAttemptedPlanId.current = pending.planId
      const plan = await confidentialFundingClient.confirm(
        pending.planId,
        pending.payloadFingerprint
      )
      if (hasShieldTransferStarted(plan)) openShieldActivity(plan)
      else await checkShieldPlan(plan.planId)
    } catch (error) {
      const status = await checkShieldPlan(pending.planId)
      if (status === 'prepared' && scopeStillCurrent())
        setShieldError(shieldActionErrorMessage(error))
    } finally {
      confirmingShieldRef.current = false
      if (scopeStillCurrent()) setConfirmingShield(false)
    }
  }
  const changeShieldFee = async (next: EvmFeeSelection) => {
    const review = activeShieldReview
    if (
      !review?.sourceEvmFee ||
      (areEvmFeeSelectionsEqual(next, evmMoveFee) && !feeRefreshRef.current)
    )
      return
    if (cancellingShield || confirmingShield || preparingShield || !scopeStillCurrent()) return
    if (confirmAttemptedPlanId.current === review.planId)
      throw new Error('Check transfer status before changing network fee.')
    const previous = feeRefreshRef.current
    const refresh = {
      planId: review.planId,
      selection: next,
      cancelled: previous?.planId === review.planId && previous.cancelled
    }
    updateFeeRefresh(refresh)
    setCancellingShield(true)
    try {
      if (!refresh.cancelled) {
        await confidentialFundingClient.cancel(review.planId)
        if (!scopeStillCurrent() || latestShieldReviewKey.current !== shieldReviewKey) return
        updateFeeRefresh({ ...refresh, cancelled: true })
      }
      if (!scopeStillCurrent() || latestShieldReviewKey.current !== shieldReviewKey) return
      if (await prepareShield(next, true)) updateFeeRefresh(null)
    } catch (error) {
      if (scopeStillCurrent()) setShieldError(shieldActionErrorMessage(error))
      throw error
    } finally {
      if (scopeStillCurrent()) setCancellingShield(false)
    }
  }

  const exitForm = fixedShield?.onBack ?? goBack
  const openShieldReview = () => {
    void prepareShield()
  }
  return {
    shieldReviewKeyForFee,
    submittedShieldReview,
    shieldReviewKey,
    latestShieldReviewKey,
    activeShieldReview,
    discardPreparedOnExit,
    stateChange,
    reviewing,
    busy,
    submittingShield,
    fullHeight,
    connectShieldRequired,
    connectShield,
    prepareShield,
    openShieldActivity,
    checkShieldPlan,
    cancelShieldReview,
    confirmShield,
    changeShieldFee,
    exitForm,
    openShieldReview
  }
}

export type DepositWithdrawShieldReview = ReturnType<typeof useDepositWithdrawShieldReview>
