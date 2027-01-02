import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { generateSeedPhrase } from '@/services/wallet/onboarding'
import { BackupWarningBox } from '../../components/seed-phrase/BackupWarningBox'
import { useTranslation } from '@/i18n'

export function SecureWallet() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { mnemonicWordCount, isLoading, error } = useOnboardingStore()

  const handleNext = async () => {
    await generateSeedPhrase(t)
    // Only navigate if no error
    if (!useOnboardingStore.getState().error) {
      navigate('/onboarding/view-phrase')
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('onboarding.secureWallet')} showBack />

      <div className="flex-1 px-5 pt-4">
        <div className="text-base text-muted leading-relaxed space-y-4">
          <p>{t('onboarding.backUpNow')}</p>
          <p>{t('onboarding.backupNextScreen', { count: mnemonicWordCount })}</p>
          <BackupWarningBox title={t('onboarding.protectPhrase')}>
            <ul className="list-disc space-y-2 pl-5 text-foreground/80 marker:text-danger/70">
              <li>
                <strong>{t('onboarding.storeSafely')}</strong> {t('onboarding.writeDown')}
              </li>
              <li>
                <strong>{t('onboarding.neverShare')}</strong> {t('onboarding.phraseAccessWarning')}
              </li>
            </ul>
          </BackupWarningBox>
        </div>

        {error && (
          <p role="alert" className="text-danger text-sm mt-4">
            {error}
          </p>
        )}
      </div>

      <div className="px-5 pb-5">
        <Button
          onClick={handleNext}
          disabled={isLoading}
          className="w-full h-[45px]"
          isLoading={isLoading}
        >
          {t('onboarding.startBackup')}
        </Button>
      </div>
    </div>
  )
}
