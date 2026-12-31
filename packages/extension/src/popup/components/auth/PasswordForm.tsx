import { useState } from 'react'
import { Button } from '../ui/button'
import { PageHeader } from '../common/PageHeader'
import { PasswordStrength } from './PasswordStrength'
import { PasswordInput } from './PasswordInput'
import { LabeledCheckbox } from '../common/LabeledCheckbox'
import { PASSWORD_POLICY } from '@/config/wallet'
import { getNewPasswordIssue } from '@/core/wallet/password-policy'
import { presentError } from '@/lib/errors'
import { openModal } from '../../provider/ModalManager'
import { TermsOfUse } from '../../pages/settings/terms-of-use'
import { useTranslation } from '@/i18n'

type PasswordFormMode = 'create' | 'import' | 'change'

interface PasswordFormProps {
  mode: PasswordFormMode
  title: string
  description: string
  submitText: string
  showTerms?: boolean
  onSubmit: (data: { current?: string; new: string }) => Promise<void | string>
  onBack?: () => void
}

export function PasswordForm({
  mode,
  title,
  description,
  submitText,
  showTerms = false,
  onSubmit,
  onBack
}: PasswordFormProps) {
  const { t } = useTranslation()
  const [currentPassword, setCurrentPassword] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [agreedToTerms, setAgreedToTerms] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const passwordIssue = getNewPasswordIssue(password)
  const passwordLength = { min: PASSWORD_POLICY.MIN_LENGTH, max: PASSWORD_POLICY.MAX_LENGTH }
  const [termsPrefix, termsSuffix] = t('onboarding.agreeToTerms').split('{terms}')
  const isValid =
    !passwordIssue &&
    password === confirmPassword &&
    (!showTerms || agreedToTerms) &&
    (mode !== 'change' || currentPassword.length > 0)

  const handleSubmit = async () => {
    if (!isValid) return

    setError(null)
    setIsSubmitting(true)

    try {
      const failure = await onSubmit({
        current: mode === 'change' ? currentPassword : undefined,
        new: password
      })
      if (failure) setError(failure)
    } catch (err) {
      setError(presentError(err, t))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={title} showBack={!!onBack} onBack={onBack} backDisabled={isSubmitting} />

      <div className="flex-1 px-5 pt-4 overflow-y-auto">
        <p className="text-base text-muted leading-relaxed mb-6">{description}</p>

        <div className="space-y-4">
          {mode === 'change' && (
            <PasswordInput
              label={t('onboarding.currentPassword')}
              value={currentPassword}
              onChange={setCurrentPassword}
              placeholder={t('onboarding.enterCurrentPassword')}
            />
          )}

          <PasswordInput
            label={t(mode === 'change' ? 'onboarding.newPassword' : 'onboarding.password')}
            value={password}
            onChange={setPassword}
            placeholder={
              mode === 'change'
                ? t('onboarding.enterNewPassword')
                : t('onboarding.passwordLength', passwordLength)
            }
            error={
              password && passwordIssue
                ? t(`onboarding.${passwordIssue}`, passwordLength)
                : undefined
            }
          />

          <PasswordStrength password={password} />

          <PasswordInput
            label={t('onboarding.confirmPassword')}
            value={confirmPassword}
            onChange={setConfirmPassword}
            placeholder={t('onboarding.confirmPasswordPlaceholder')}
            error={
              error ||
              (confirmPassword && password !== confirmPassword
                ? t('onboarding.passwordsMismatch')
                : undefined)
            }
          />
          <div className="text-xs text-muted">{t('onboarding.passwordInstructions')}</div>
        </div>
      </div>

      <div className="px-5 pb-5 space-y-4">
        {showTerms && (
          <div className="flex justify-center">
            <LabeledCheckbox
              checked={agreedToTerms}
              onChange={setAgreedToTerms}
              label={
                <span>
                  {termsPrefix}
                  <button
                    type="button"
                    onClick={() =>
                      openModal({
                        showCloseButton: true,
                        closeLabel: t('common.close'),
                        body: () => <TermsOfUse embedded />
                      })
                    }
                    className="text-muted hover:text-foreground underline cursor-pointer"
                  >
                    {t('onboarding.termsOfUse')}
                  </button>
                  {termsSuffix}
                </span>
              }
            />
          </div>
        )}
        <Button
          onClick={handleSubmit}
          disabled={!isValid || isSubmitting}
          className="w-full h-[45px]"
        >
          {isSubmitting ? t('onboarding.processing') : submitText}
        </Button>
      </div>
    </div>
  )
}
