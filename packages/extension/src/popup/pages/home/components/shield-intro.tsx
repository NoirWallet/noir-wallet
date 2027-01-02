import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { Button } from '../../../components/ui/button'

export function ShieldIntro({
  showNearConfidentialSetup,
  quickShieldLabel,
  onContinueNearSetup,
  onShieldNow
}: {
  readonly showNearConfidentialSetup: boolean
  readonly quickShieldLabel: string | null | undefined
  readonly onContinueNearSetup: () => void
  readonly onShieldNow: (trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation()

  return (
    <section className="mx-4 mt-12 rounded-lg bg-wallet-surface px-4 py-6 text-center">
      <p className="text-base font-medium">
        {showNearConfidentialSetup
          ? t('portfolio.setupNear')
          : quickShieldLabel
            ? t('portfolio.availableToShield', { amount: quickShieldLabel })
            : t('portfolio.assetsToShield')}
      </p>
      <p className="mt-1 text-sm text-wallet-secondary">
        {showNearConfidentialSetup ? t('portfolio.confirmOnDevice') : t('portfolio.moveToShield')}
      </p>
      <Button
        size="wallet"
        className="mt-4 h-10 gap-1 px-7"
        aria-haspopup={showNearConfidentialSetup ? undefined : 'dialog'}
        onClick={event => {
          if (showNearConfidentialSetup) onContinueNearSetup()
          else onShieldNow(event.currentTarget)
        }}
      >
        {t(showNearConfidentialSetup ? 'common.continue' : 'portfolio.shieldNow')}
        <Icon icon="lucide:arrow-right" width={14} aria-hidden="true" />
      </Button>
    </section>
  )
}
