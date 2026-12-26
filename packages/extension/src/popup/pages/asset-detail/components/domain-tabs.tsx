import { useTranslation } from '@/i18n'
import { PageTabsList, PageTabsTrigger } from '@/popup/components/common/PageTabs'
import type { AssetDomain } from '@/services/portfolio/asset-domains'

export function DomainTabs({
  modes,
  availableDomains,
  confidentialOnly
}: {
  readonly modes: readonly { value: AssetDomain; label: string }[]
  readonly availableDomains: readonly AssetDomain[] | undefined
  readonly confidentialOnly: boolean
}) {
  const { t } = useTranslation()
  return (
    <PageTabsList
      aria-label={t('portfolio.balanceView')}
      className="h-11 w-full shrink-0 border-b border-white/8 px-5"
    >
      {modes.map(({ value, label }) => (
        <PageTabsTrigger
          key={value}
          value={value}
          disabled={!availableDomains?.includes(value) || (confidentialOnly && value === 'public')}
        >
          {value === 'public'
            ? t('portfolio.public')
            : value === 'all'
              ? t('portfolio.total')
              : label}
        </PageTabsTrigger>
      ))}
    </PageTabsList>
  )
}
