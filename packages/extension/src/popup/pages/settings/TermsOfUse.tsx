import { useTranslation } from '@/i18n'
import { PageHeader } from '../../components/common/PageHeader'

const sections = [
  'about',
  'selfCustody',
  'walletAccess',
  'privacy',
  'dataCollection',
  'intents',
  'assetRisks',
  'advice',
  'fees',
  'taxes',
  'acceptableUse',
  'compliance',
  'availability',
  'intellectualProperty',
  'disclaimer',
  'liability',
  'indemnity',
  'termination',
  'changes',
  'governingLaw',
  'disputes',
  'contact'
] as const

interface TermsOfUseProps {
  embedded?: boolean
}

export function TermsOfUse({ embedded }: TermsOfUseProps = {}) {
  const { t } = useTranslation()
  const title = t('onboarding.termsOfUse')
  const content = (
    <>
      <p className="text-xs text-muted mb-4">{t('terms.lastUpdated')}</p>

      <p className="text-xs text-muted/80 leading-relaxed mb-4">{t('terms.introduction')}</p>

      <div className="space-y-4">
        {sections.map(section => (
          <div key={section}>
            <h3 className="text-xs font-semibold mb-1.5">{t(`terms.${section}Title`)}</h3>
            <p className="text-xs text-muted/80 leading-relaxed whitespace-pre-line">
              {t(`terms.${section}`)}
              {section === 'contact' && (
                <>
                  {'\n\n'}
                  {t('terms.email')}{' '}
                  <a className="underline" href="mailto:support@zknoir.com">
                    support@zknoir.com
                  </a>
                  {'\n'}
                  {t('terms.website')}{' '}
                  <a
                    className="underline"
                    href="http://zknoir.com"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    zknoir.com
                  </a>
                </>
              )}
            </p>
          </div>
        ))}
      </div>
    </>
  )

  if (embedded) {
    return (
      <div className="max-h-[460px] overflow-y-auto px-1 py-2">
        <h2 className="text-base font-semibold mb-3">{title}</h2>
        {content}
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader title={title} showBack />
      <div className="flex-1 overflow-y-auto px-5 py-4">{content}</div>
    </div>
  )
}
