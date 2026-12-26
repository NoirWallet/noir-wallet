import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { Tooltip } from '@/popup/components/ui/tooltip'

export function PrivateAddressRisk() {
  const { t } = useTranslation()
  return (
    <Tooltip content={t('portfolio.incognitoAddressWarning')} side="bottom">
      <button
        type="button"
        aria-label={t('portfolio.incognitoAddressRisk')}
        className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Icon icon="lucide:info" width={15} height={15} />
      </button>
    </Tooltip>
  )
}
