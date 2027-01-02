import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { presentError } from '@/lib/errors'
import { InvalidApprovalReview } from '@/services/dapp/dapp-approval-request'
import { parseEvmPrivateTransferApproval } from '@/services/dapp/dapp-approval-summary'
import type { ApprovalRequestState } from './use-request'

export function usePrivacy(
  input: ApprovalRequestState,
  isEvmTransaction: boolean,
  evmExecutionMode: 'private' | 'main' | undefined
) {
  const { t } = useTranslation()
  const [privacyUpdateError, setPrivacyUpdateError] = useState('')
  const [privacyRetryEnabled, setPrivacyRetryEnabled] = useState<boolean | null>(null)
  const [privacyNow, setPrivacyNow] = useState(Date.now())

  const privacyTransferEligible =
    isEvmTransaction &&
    evmExecutionMode === 'private' &&
    typeof input.data.sendPrivately === 'boolean'
  const privacyTransferAvailable =
    privacyTransferEligible && input.data.privacyTransferAvailable === true
  const sendPrivately = privacyTransferAvailable && input.data.sendPrivately === true
  const selectedPrivateTransfer = sendPrivately
    ? parseEvmPrivateTransferApproval(input.data.privateTransfer)
    : null
  const privacyRevisionReady =
    !privacyTransferEligible ||
    (Number.isSafeInteger(input.data.transferPrivacyRevision) &&
      input.data.transferPrivacyRevision >= 0)
  const privateTransferReady =
    selectedPrivateTransfer?.exactOutput === true &&
    selectedPrivateTransfer.expiresAt > Math.max(Date.now(), privacyNow) &&
    privacyRevisionReady &&
    !input.data.privacyError &&
    !privacyUpdateError

  useEffect(() => {
    if (!sendPrivately || !selectedPrivateTransfer) return
    const timeout = setTimeout(
      () => setPrivacyNow(Date.now()),
      Math.max(0, selectedPrivateTransfer.expiresAt - Date.now())
    )
    return () => clearTimeout(timeout)
  }, [sendPrivately, selectedPrivateTransfer?.expiresAt])

  const handleEvmTransferPrivacyChange = async (enabled: boolean) => {
    if (!input.requestId || input.isLoading) return
    setPrivacyUpdateError('')
    input.setIsLoading(true)
    try {
      await input.updateReview(
        { kind: 'evm-transfer-privacy', enabled },
        'dapp.updateRouteFailed',
        'dapp.invalidTransferReview'
      )
      setPrivacyRetryEnabled(null)
    } catch (cause) {
      setPrivacyRetryEnabled(enabled)
      setPrivacyUpdateError(
        cause instanceof InvalidApprovalReview
          ? t('dapp.invalidTransferReview')
          : presentError(cause, t, t('dapp.updateRouteFailed'))
      )
    } finally {
      input.setIsLoading(false)
    }
  }

  return {
    privacyError: input.data.privacyError
      ? presentError(input.data.privacyError, t, t('dapp.updateRouteFailed'))
      : null,
    privacyUpdateError,
    privacyRetryEnabled,
    privacyNow,
    privacyTransferEligible,
    privacyTransferAvailable,
    sendPrivately,
    selectedPrivateTransfer,
    privacyRevisionReady,
    privateTransferReady,
    handleEvmTransferPrivacyChange
  }
}
