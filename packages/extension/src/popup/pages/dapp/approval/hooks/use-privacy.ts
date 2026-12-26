import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { parseEvmPrivateTransferApproval } from '@/popup/services/dapp-approval-summary'

export function usePrivacy(input: {
  readonly requestId: string | null
  readonly data: any
  readonly setData: (value: any) => void
  readonly isLoading: boolean
  readonly setIsLoading: (value: boolean) => void
  readonly isEvmTransaction: boolean
  readonly evmExecutionMode: 'private' | 'main' | undefined
}) {
  const { t } = useTranslation()
  const [privacyUpdateError, setPrivacyUpdateError] = useState('')
  const [privacyRetryEnabled, setPrivacyRetryEnabled] = useState<boolean | null>(null)
  const [privacyNow, setPrivacyNow] = useState(Date.now())

  const privacyTransferEligible =
    input.isEvmTransaction &&
    input.evmExecutionMode === 'private' &&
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
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE',
        requestId: input.requestId,
        enabled
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('dapp.updateRouteFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidTransferReview'))
      }
      input.setData(updatedData)
      setPrivacyRetryEnabled(null)
    } catch (cause) {
      setPrivacyRetryEnabled(enabled)
      setPrivacyUpdateError(cause instanceof Error ? cause.message : t('dapp.updateRouteFailed'))
    } finally {
      input.setIsLoading(false)
    }
  }

  return {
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
