import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { Button } from '../components/ui/button'
import { Skeleton } from '../components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog'
import { useExtensionUpdate } from '../hooks/useExtensionUpdate'
import { useNavigate } from '../provider/Router'

export function Update() {
  const { t } = useTranslation()
  const { state, isLoading, applyUpdate } = useExtensionUpdate()
  const { goBack } = useNavigate()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleUpdate = async () => {
    if (state?.status !== 'available') return
    setIsSubmitting(true)
    setError(null)
    try {
      await applyUpdate(state.version)
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : t('settings.updateFailed'))
      setIsSubmitting(false)
    }
  }

  return (
    <div className="page-container bg-background">
      {isLoading ? (
        <div
          role="status"
          aria-label={t('settings.loadingUpdate')}
          className="flex h-full items-center justify-center px-5"
        >
          <div className="w-full max-w-[335px] space-y-4 rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-col items-center gap-3">
              <Skeleton className="size-10 rounded-full" />
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-12 rounded-lg" />
            <div className="grid grid-cols-2 gap-2">
              <Skeleton className="h-10 rounded-lg" />
              <Skeleton className="h-10 rounded-lg" />
            </div>
          </div>
        </div>
      ) : (
        <Dialog open>
          <DialogContent
            showCloseButton={false}
            onOpenAutoFocus={event => event.preventDefault()}
            className="max-w-[335px] gap-0 rounded-2xl border border-border bg-card p-5"
          >
            {state?.status === 'available' ? (
              <>
                <DialogHeader className="items-center text-center">
                  <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                    <Icon icon="lucide:download" width={20} />
                  </div>
                  <DialogTitle>{t('settings.updateAvailable')}</DialogTitle>
                  <DialogDescription className="leading-relaxed text-muted">
                    {t('settings.versionReady', { version: state.version })}
                  </DialogDescription>
                </DialogHeader>

                <div className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-warning">
                  <Icon icon="lucide:info" width={14} className="mt-0.5 shrink-0 text-warning" />
                  <p>{t('settings.finishBeforeRestart')}</p>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="mt-3 rounded-lg bg-danger/10 p-3 text-xs text-danger"
                  >
                    {error}
                  </div>
                )}

                <DialogFooter className="mt-5">
                  <Button variant="outline" onClick={goBack}>
                    {t('transport.later')}
                  </Button>
                  <Button isLoading={isSubmitting} onClick={handleUpdate}>
                    {t('settings.restart')}
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader className="items-center text-center">
                  <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                    <Icon icon="lucide:check" width={20} />
                  </div>
                  <DialogTitle>{t('settings.upToDate')}</DialogTitle>
                  <DialogDescription className="text-muted">
                    {t('settings.currentVersion', { version: __APP_VERSION__ })}
                  </DialogDescription>
                </DialogHeader>

                <DialogFooter className="mt-5">
                  <Button onClick={goBack}>{t('onboarding.gotIt')}</Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
