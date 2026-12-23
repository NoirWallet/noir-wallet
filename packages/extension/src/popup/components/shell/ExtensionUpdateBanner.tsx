import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { useExtensionUpdate } from '../../hooks/useExtensionUpdate'
import { useNavigate } from '../../provider/Router'

export function ExtensionUpdateBanner({ inert }: { inert: boolean }) {
  const { t } = useTranslation()
  const { state, isLoading } = useExtensionUpdate()
  const { navigate } = useNavigate()

  if (isLoading || state?.status !== 'available') return null

  return (
    <div inert={inert} className="home-wallet-header shrink-0 px-4 pt-2">
      <button
        type="button"
        onClick={() => navigate('/update')}
        className="flex min-h-10 w-full items-center gap-2 rounded-lg bg-primary/10 px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-primary/15"
      >
        <Icon icon="lucide:circle-arrow-up" width={18} className="shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          {t('settings.versionReady', { version: state.version })}
        </span>
        <Icon icon="lucide:chevron-right" width={16} className="shrink-0 text-primary" />
      </button>
    </div>
  )
}
