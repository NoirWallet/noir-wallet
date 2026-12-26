import { useTranslation } from '@/i18n'
import type { NearAccessKeyScope } from '@/popup/pages/near/access-keys/access-key-screen'

export function Unavailable({
  manageKeysScope,
  onManageKeys,
  onBack
}: {
  readonly manageKeysScope: NearAccessKeyScope | null
  readonly onManageKeys: (scope: NearAccessKeyScope) => void
  readonly onBack: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container items-center justify-center">
      <p className="text-sm text-muted">{t('portfolio.shieldAccountUnavailable')}</p>
      {manageKeysScope ? (
        <button
          type="button"
          onClick={() => onManageKeys(manageKeysScope)}
          className="wallet-interactive mt-4 rounded-sm text-sm text-primary hover:bg-primary/10 active:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
        >
          {t('send.manageKeys')}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onBack}
        className="wallet-interactive mt-4 rounded-sm text-sm text-primary hover:bg-primary/10 active:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
      >
        {t('common.back')}
      </button>
    </div>
  )
}
