import { nearMnemonicImportOpensAccountPage } from '@/core/chains/near/mnemonic-import'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

export function ImportPassword() {
  const { t } = useOnboardingTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword, importWallet, nearImportIntent, selectedNetworkFamilies } =
    useOnboardingStore()
  const opensNearPage = nearMnemonicImportOpensAccountPage({
    nearSelected: selectedNetworkFamilies?.includes('near') ?? false,
    intent: nearImportIntent
  })

  const handleSubmit = async (data: { new: string }) => {
    setPassword(data.new)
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
    const path = await importWallet()
    if (path) {
      navigate(path)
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
      title={t('createPassword')}
      description={t('importPasswordDescription')}
      submitText={t(opensNearPage ? 'continue' : 'importWalletButton')}
      showTerms={true}
      onSubmit={handleSubmit}
      onBack={handleBack}
    />
  )
}
