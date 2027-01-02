import { nearMnemonicImportOpensAccountPage } from '@/core/chains/near/mnemonic-import'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { importOnboardingWallet } from '@/services/wallet/onboarding'
import { useTranslation } from '@/i18n'

export function ImportPassword() {
  const { t } = useTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword, nearImportIntent, selectedNetworkFamilies } = useOnboardingStore()
  const opensNearPage = nearMnemonicImportOpensAccountPage({
    nearSelected: selectedNetworkFamilies?.includes('near') ?? false,
    intent: nearImportIntent
  })

  const handleSubmit = async (password: string) => {
    setPassword(password)
    const state = useOnboardingStore.getState()
    if (
      nearMnemonicImportOpensAccountPage({
        nearSelected: state.selectedNetworkFamilies?.includes('near') ?? false,
        intent: state.nearImportIntent
      })
    ) {
      navigate(NEAR_NAMED_ACCOUNT_PATH)
      return
    }
    const path = await importOnboardingWallet('onboarding', t)
    if (path) {
      navigate(path)
    } else {
      return useOnboardingStore.getState().error ?? t('errors.unknown')
    }
  }

  return (
    <PasswordForm
      description={t('onboarding.importPasswordDescription')}
      submitText={t(opensNearPage ? 'onboarding.continue' : 'onboarding.importWalletButton')}
      onSubmit={handleSubmit}
      onBack={goBack}
    />
  )
}
