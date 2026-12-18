import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useTranslation } from '@/i18n'

export function ImportPassword() {
  const { t } = useTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword, importWallet } = useOnboardingStore()

  const handleSubmit = async (data: { new: string }) => {
    setPassword(data.new)
    const success = await importWallet()
    if (success) {
      navigate('/onboarding/congratulations')
    } else {
      const error = useOnboardingStore.getState().error
      throw new Error(error || 'Failed to import wallet')
    }
  }

  const handleBack = () => {
    goBack()
  }

  return (
    <PasswordForm
      mode="import"
      title={t('onboarding.createPassword')}
      description={t('onboarding.importPasswordDescription')}
      submitText={t('onboarding.importWalletButton')}
      showTerms={true}
      onSubmit={handleSubmit}
      onBack={handleBack}
    />
  )
}
