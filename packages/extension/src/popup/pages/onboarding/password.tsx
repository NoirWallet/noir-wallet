import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useTranslation } from '@/i18n'

export function Password() {
  const { t } = useTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword } = useOnboardingStore()

  const handleSubmit = async (password: string) => {
    setPassword(password)
    navigate('/onboarding/create-word-count')
  }

  return (
    <PasswordForm
      description={t('onboarding.createPasswordDescription')}
      submitText={t('onboarding.create')}
      onSubmit={handleSubmit}
      onBack={goBack}
    />
  )
}
