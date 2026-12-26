import { useState } from 'react'
import { PASSWORD_POLICY } from '@/config/wallet'
import { useTranslation, type MessageKey } from '@/i18n'
import { settingsPasswordError } from '@/i18n/messages/settings'
import { english } from '@/i18n/translator'
import { Button } from '../../components/ui/button'
import { PasswordInput } from '../../components/auth/PasswordInput'
import { PageHeader } from '../../components/common/PageHeader'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { useNavigate } from '../../provider/Router'
import { getNewPasswordValidationError } from '@/core/wallet/password-policy'
import { classifyError } from '@/lib/errors'

export function ChangePassword() {
  const { t } = useTranslation()
  const { goBack } = useNavigate()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [currentPasswordError, setCurrentPasswordError] = useState<string | { key: MessageKey }>('')
  const [newPasswordError, setNewPasswordError] = useState('')
  const [confirmPasswordError, setConfirmPasswordError] = useState(false)

  const passwordLimits = { min: PASSWORD_POLICY.MIN_LENGTH, max: PASSWORD_POLICY.MAX_LENGTH }
  const validationKeys = [
    'settings.passwordTooShort',
    'settings.passwordTooLong',
    'settings.passwordWhitespace'
  ] as const
  const newPasswordErrorKey = validationKeys.find(
    key => english(key, passwordLimits) === newPasswordError
  )

  const handleSubmit = async () => {
    setCurrentPasswordError('')
    setNewPasswordError('')
    setConfirmPasswordError(false)

    if (!currentPassword) {
      setCurrentPasswordError({ key: 'settings.currentPasswordRequired' })
      return
    }
    const passwordError = getNewPasswordValidationError(newPassword)
    if (passwordError) {
      setNewPasswordError(passwordError)
      return
    }
    if (newPassword !== confirmPassword) {
      setConfirmPasswordError(true)
      return
    }

    setIsLoading(true)
    try {
      await zcashWalletRuntimeClient.changePassword(currentPassword, newPassword)
      goBack()
    } catch (error: unknown) {
      setCurrentPasswordError(settingsPasswordError(classifyError(error).userMessage))
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('settings.changePassword')} showBack />

      <div className="flex-1 flex flex-col px-5 pt-8">
        <div className="space-y-4">
          <PasswordInput
            value={currentPassword}
            onChange={setCurrentPassword}
            placeholder={t('settings.currentPassword')}
            error={
              typeof currentPasswordError === 'string'
                ? currentPasswordError
                : t(currentPasswordError.key)
            }
          />
          <PasswordInput
            value={newPassword}
            onChange={value => {
              setNewPassword(value)
              setNewPasswordError(value ? (getNewPasswordValidationError(value) ?? '') : '')
            }}
            placeholder={t('settings.newPassword')}
            error={newPasswordErrorKey ? t(newPasswordErrorKey, passwordLimits) : newPasswordError}
          />
          <PasswordInput
            value={confirmPassword}
            onChange={setConfirmPassword}
            placeholder={t('settings.confirmNewPassword')}
            error={confirmPasswordError ? t('settings.passwordsMismatch') : ''}
          />
        </div>
      </div>

      <div className="px-5 pb-5">
        <Button
          onClick={handleSubmit}
          disabled={
            !currentPassword ||
            !newPassword ||
            !confirmPassword ||
            getNewPasswordValidationError(newPassword) !== null
          }
          isLoading={isLoading}
          className="w-full h-[45px]"
        >
          {t('settings.changePassword')}
        </Button>
      </div>
    </div>
  )
}
