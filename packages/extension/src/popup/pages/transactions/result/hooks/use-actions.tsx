import { useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isWalletSnapshotIntegrityError } from '@/lib/wallet-snapshot-errors'
import { isWalletSnapshotRecoveryError } from '@/lib/errors'
import { inspectWalletDb, loadTransactions, loadWalletDb } from '@/lib/indexed-db'
import { resolveWalletSnapshotRecoveryTarget } from '@/lib/transaction-replacement'
import { homeActivityPath } from '@/lib/wallet-entry'
import { ResyncZcashContent } from '@/popup/components/account/AccountModals'
import { useSpeedUp } from '@/popup/hooks/useSpeedUp'
import { useLocation, useNavigate } from '@/popup/provider/Router'
import { openModal } from '@/popup/provider/ModalManager'
import {
  needsShieldHardwareTab,
  openShieldHardwareTab
} from '@/services/confidential/shield-hardware-tab'
import { offerSaveRecipient } from '@/popup/components/address-book/save-recipient-prompt'
import { resyncZcashWallet } from '@/services/chains/zcash/zcash-settings-client'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { requiresSigningInteraction } from '@/core/wallet/execution-capability'
import { getConfidentialFundingProgress } from '@/services/confidential'
import {
  confidentialFundingClient,
  getConfidentialFundingResult
} from '@/services/confidential/confidential-funding-client'
import {
  usesWalletSigning,
  runWalletConfirm,
  authorizeWalletOrderStatus
} from '@/services/hardware/wallet-signing'
import { toast } from '@/store/toast-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { useWalletStore } from '@/store/wallet-store'
import type { useScope } from './use-scope'
import type { useSwapSync } from './use-swap-sync'
import { readSendOriginHistory, shouldReturnToPreviousSendEntry } from '../utils/navigation'

export function useActions(
  scope: ReturnType<typeof useScope>,
  swapSync: ReturnType<typeof useSwapSync>
) {
  const { navigate, goBack, goBackIfPrevious, goBackSteps } = useNavigate()
  const location = useLocation()
  const { requestSpeedUp, speedUpSheet } = useSpeedUp()
  const { t } = useTranslation()
  const leavingResultRef = useRef(false)
  const [resumingConfidentialFunding, setResumingConfidentialFunding] = useState(false)
  const {
    data,
    returnPath,
    retry,
    clear,
    updateConfidentialFunding,
    currentNetwork,
    currentWalletId,
    currentAccountId,
    activeAccount,
    resultAccountKey,
    resultTransactionId,
    resultTransaction,
    resultStep,
    swapStatus,
    recoveryAction,
    snapshotRecoveryTarget,
    confidentialFundingPlanId
  } = scope
  const {
    pendingOrder,
    orderToAuthorize,
    authorizingOrder,
    setOrderToAuthorize,
    setAuthorizingOrder,
    setConfidentialPlan
  } = swapSync

  const handleDone = () => {
    if (!data) return
    const path =
      data.type === 'swap' && swapStatus?.status === 'SUCCESS' && data.approvalRequestIdAfterFunding
        ? `/approval?requestId=${encodeURIComponent(data.approvalRequestIdAfterFunding)}&fundingComplete=1`
        : returnPath
    leavingResultRef.current = true
    const saveRecipient =
      data.type === 'zcash' &&
      (resultStep === 'submitted' || resultStep === 'confirming' || resultStep === 'success')
        ? data.saveRecipient
        : null
    const sendOriginHistory = readSendOriginHistory(location.state)
    const returnToPreviousEntry = shouldReturnToPreviousSendEntry({
      dataType: data.type,
      path,
      returnPath,
      sendOriginHistory,
      currentNetwork,
      currentWalletId,
      currentAccountId
    })
    const returnedToAssetDetail =
      data.type === 'swap' && path.startsWith('/asset-detail?') && goBackIfPrevious(path)
    if (returnToPreviousEntry) goBackSteps(2)
    else if (!returnedToAssetDetail) navigate(path, { replace: true })
    clear()
    if (saveRecipient) void offerSaveRecipient(saveRecipient)
  }

  const handleAuthorizeOrder = async () => {
    if (!pendingOrder || pendingOrder !== orderToAuthorize || authorizingOrder) return
    setAuthorizingOrder(true)
    try {
      if (data?.type !== 'swap') return
      const authorized = await authorizeWalletOrderStatus(
        usesWalletSigning(activeAccount?.walletSource),
        homeActivityPath(data.activityDomain, pendingOrder),
        () => rheaSwapClient.authorizeOrderStatus(pendingOrder)
      )
      if (authorized === 'handed-off') return
      if (authorized !== false) {
        throw new Error('1Click authorization unavailable')
      }
      setOrderToAuthorize(null)
    } catch {
      toast.error(t('activity.unavailable'))
    } finally {
      setAuthorizingOrder(false)
    }
  }

  const handleViewActivity = () => {
    if (data?.type !== 'swap') return
    const transactionId = data.activityTransactionId ?? data.zcashTransactionId
    leavingResultRef.current = true
    navigate(homeActivityPath(data.activityDomain, transactionId), { replace: true })
    clear()
  }

  const handleRetry = () => {
    const retrySend =
      data?.type === 'zcash' &&
      retry &&
      retry.draft.network === currentNetwork &&
      retry.draft.walletId === currentWalletId &&
      retry.draft.accountId === currentAccountId
        ? retry
        : null
    leavingResultRef.current = true
    clear()
    if (retrySend)
      navigate(retrySend.path, { replace: true, state: { retryDraft: retrySend.draft } })
    else if (data?.type === 'zcash' && retry)
      navigate(retry.draft.fundingSource === 'shielded' ? '/?domain=shield' : '/?domain=public', {
        replace: true
      })
    else goBack()
  }

  const handleSpeedUp = () => {
    if (recoveryAction === 'speed_up' && resultTransaction) {
      requestSpeedUp(resultTransaction)
    }
  }

  const handleSnapshotRecovery = () => {
    const target = snapshotRecoveryTarget
    if (!target || target.walletId !== currentWalletId) return
    void openModal<void>({
      title: 'Resync Zcash',
      body: resolve => (
        <ResyncZcashContent
          walletId={target.walletId}
          accountId={target.accountId}
          birthdayHeight={target.birthdayHeight}
          onConfirm={async height => {
            const key = `${target.network}_${target.walletId}`
            const inspection = await inspectWalletDb(key)
            let stillNeedsRecovery =
              inspection.status === 'incompatible' || inspection.status === 'quarantined'
            if (!stillNeedsRecovery) {
              try {
                await loadWalletDb(key)
              } catch (error) {
                if (!isWalletSnapshotIntegrityError(error)) throw error
                stillNeedsRecovery = true
              }
            }
            if (!stillNeedsRecovery) {
              throw new Error('Wallet data has changed. Close this page and try sending again.')
            }
            const currentResult = useTransactionResultStore.getState().data
            const active = useWalletStore.getState()
            const transactions = resultAccountKey ? await loadTransactions(resultAccountKey) : []
            const transaction = transactions.find(record => record.id === resultTransactionId)
            const verifiedTarget = resolveWalletSnapshotRecoveryTarget(
              currentResult?.type === 'zcash' &&
                currentResult.accountKey === resultAccountKey &&
                currentResult.transactionId === resultTransactionId &&
                currentResult.step === 'failed' &&
                isWalletSnapshotRecoveryError(currentResult.error)
                ? resultAccountKey
                : undefined,
              resultTransactionId,
              transaction,
              active.wallets,
              active.currentNetwork
            )
            if (
              !verifiedTarget ||
              verifiedTarget.walletId !== target.walletId ||
              verifiedTarget.accountId !== target.accountId ||
              verifiedTarget.network !== target.network ||
              active.currentWalletId !== target.walletId
            ) {
              throw new Error(
                'Transaction account could not be verified. Resync it from Account details.'
              )
            }
            await resyncZcashWallet({
              walletId: target.walletId,
              accountId: target.accountId,
              birthdayHeight: height
            })
            resolve()
            leavingResultRef.current = true
            clear()
            navigate('/', { replace: true })
          }}
          close={() => resolve()}
        />
      )
    })
  }

  const handleCancel = () => {
    leavingResultRef.current = true
    clear()
    goBack()
  }

  const handleResumeConfidentialFunding = async () => {
    if (!confidentialFundingPlanId || resumingConfidentialFunding) return
    setResumingConfidentialFunding(true)
    try {
      const current = await confidentialFundingClient.get(confidentialFundingPlanId)
      if (
        current.phase !== 'needs-auth' ||
        current.network !== currentNetwork ||
        current.keyDomainId !== activeAccount?.walletId ||
        current.accountId !== activeAccount.accountId
      )
        return
      if (needsShieldHardwareTab(requiresSigningInteraction(activeAccount.walletSource))) {
        await openShieldHardwareTab(homeActivityPath('shield', current.transactionId))
        return
      }
      const plan = await runWalletConfirm(usesWalletSigning(activeAccount?.walletSource), () =>
        confidentialFundingClient.confirm(current.planId, current.approvalFingerprint)
      )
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
    } catch {
      toast.error('Could not resume the transfer. Check its status before trying again.')
    } finally {
      setResumingConfidentialFunding(false)
    }
  }

  return {
    leavingResultRef,
    speedUpSheet,
    resumingConfidentialFunding,
    handleDone,
    handleAuthorizeOrder,
    handleViewActivity,
    handleRetry,
    handleSpeedUp,
    handleSnapshotRecovery,
    handleCancel,
    handleResumeConfidentialFunding
  }
}
