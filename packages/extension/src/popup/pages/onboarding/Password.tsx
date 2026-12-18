import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useTranslation } from '@/i18n'

export function Password() {
  const { t } = useTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword } = useOnboardingStore()

  const handleSubmit = async (data: { new: string }) => {
    // Store the password
    setPassword(data.new)
    // Navigate to next step
    navigate('/onboarding/create-word-count')
  }

  const handleBack = () => {
    goBack()
  }

  return (
    <PasswordForm
      mode="create"
      title={t('onboarding.createPassword')}
      description={t('onboarding.createPasswordDescription')}
      submitText={t('onboarding.create')}
      showTerms={true}
      onSubmit={handleSubmit}
      onBack={handleBack}
    />
  )
}
