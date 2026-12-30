import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import WalletIcon from '@/images/wallet-icon.svg'
import { license } from '../../../../package.json'
import { SocialLinks } from '@/popup/components/settings/SocialLinks'

declare const __APP_VERSION__: string
declare const __BUILD_TIME__: string

const rowClassName =
  'flex items-center justify-between gap-3 rounded-xl bg-card px-4 py-3.5 text-sm'
const actionClassName = `${rowClassName} wallet-interactive w-full text-muted hover:bg-white/5`

export function About() {
  const { locale, t } = useTranslation()
  const { navigate } = useNavigate()
  const version = __APP_VERSION__
  const buildTime = new Date(__BUILD_TIME__).toLocaleString(locale === 'en' ? undefined : locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const currentYear = new Date().getFullYear()

  return (
    <div className="page-container">
      <PageHeader title={t('settings.about')} showBack />

      <div className="page-content">
        <div className="flex flex-col items-center py-2">
          <div className="flex items-center justify-center mb-2">
            <img src={WalletIcon} alt={t('onboarding.wallet')} className="w-20 h-20" />
          </div>

          <h2 className="text-xl font-semibold mb-2">Noir Wallet</h2>
          <p className="text-sm text-muted mb-3">{t('settings.version', { version })}</p>

          <p className="text-sm text-center text-muted max-w-xs mb-4">
            {t('settings.walletDescription')}
          </p>

          <div className="mb-4">
            <SocialLinks />
          </div>

          <div className="w-full max-w-xs space-y-2">
            <button className={actionClassName} onClick={() => navigate('/terms-of-use')}>
              {t('onboarding.termsOfUse')}
              <Icon icon="lucide:chevron-right" width={16} height={16} />
            </button>

            <div className={rowClassName}>
              <span className="text-muted">{t('settings.license')}</span>
              <span>{license}</span>
            </div>

            <div className={rowClassName}>
              <span className="text-muted">{t('settings.build')}</span>
              <time dateTime={__BUILD_TIME__} className="text-right">
                {buildTime}
              </time>
            </div>

            {__EXTENSION_UPDATES_ENABLED__ && (
              <button
                className={actionClassName}
                onClick={() => navigate('/update', { state: { checkOnOpen: true } })}
              >
                {t('settings.checkForUpdates')}
                <Icon icon="lucide:chevron-right" width={16} height={16} />
              </button>
            )}
          </div>

          <p className="text-xs text-muted mt-3">
            {t('settings.copyright', { year: currentYear })}
          </p>
        </div>
      </div>
    </div>
  )
}
