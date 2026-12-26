import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'

export function SaveFooter({
  error,
  saving,
  changed,
  selectedCount,
  guideMode,
  needsAccountSwitch,
  onSave,
  onLeave
}: {
  readonly error: string | null
  readonly saving: boolean
  readonly changed: boolean
  readonly selectedCount: number
  readonly guideMode: boolean
  readonly needsAccountSwitch: boolean
  readonly onSave: () => void
  readonly onLeave: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-footer space-y-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        className="h-[45px] w-full"
        disabled={saving || (changed && selectedCount === 0) || (!guideMode && !changed)}
        isLoading={saving}
        onClick={() => {
          if (changed) onSave()
          else onLeave()
        }}
      >
        {changed || !guideMode
          ? needsAccountSwitch
            ? t('account.switchAndSave')
            : t('common.save')
          : t('common.done')}
      </Button>
    </div>
  )
}
