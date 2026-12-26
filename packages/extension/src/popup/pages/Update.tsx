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
import { useLocation, useNavigate } from '../provider/Router'

const checkTitles = {
  checking: 'settings.checkingForUpdates',
  current: 'settings.upToDate',
  waiting: 'settings.updateWaiting',
  preparing: 'settings.updatePreparing',
  throttled: 'settings.updateCheckThrottled',
  failed: 'settings.updateCheckFailed',
  ready: 'settings.updatePreparing'
} as const

export function Update() {
  const { t } = useTranslation()
  const { goBack } = useNavigate()
  const { state: navigationState } = useLocation()
  const {
    state,
    isLoading,
    checkStatus,
    canRetry,
    isSubmitting,
    applyError,
    checkUpdate,
    applyUpdate
  } = useExtensionUpdate(navigationState?.checkOnOpen === true ? 'manual' : 'notice')
  const isChecking = checkStatus === 'checking'
  const errorTitle =
    applyError === 'failed' ? 'settings.updateFailed' : 'settings.updateUnavailable'
  const checkTitle = isSubmitting
    ? 'settings.restartingForUpdate'
    : applyError || !checkStatus
      ? errorTitle
      : checkTitles[checkStatus]

  return (
    <div className="page-container bg-background">
      {isLoading ? (
        <div
          role="status"
          aria-label={t('settings.loadingUpdate')}
          className="flex h-full items-center justify-center px-5"
        >
          <div className="w-full max-w-[335px] space-y-5 rounded-2xl border border-border bg-popover p-5">
            <div className="flex items-center gap-2">
              <Skeleton className="size-6 rounded-full" />
              <Skeleton className="h-5 w-36" />
              <Skeleton className="ml-auto h-4 w-12" />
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
            scroll="body"
            showCloseButton={false}
            onOpenAutoFocus={event => event.preventDefault()}
            className="max-w-[335px] gap-0 rounded-2xl border border-border bg-popover p-5"
          >
            {state ? (
              <>
                <DialogHeader className="shrink-0 flex-row items-center text-left">
                  <Icon icon="lucide:circle-arrow-up" className="size-6 shrink-0 text-primary" />
                  <DialogTitle className="leading-6">{t('settings.updateAvailable')}</DialogTitle>
                  <DialogDescription className="ml-auto text-sm font-medium text-primary">
                    v{state.version}
                  </DialogDescription>
                </DialogHeader>

                {state.releaseNotes && (
                  <div
                    key={state.version}
                    role="region"
                    aria-label={t('settings.whatsNew')}
                    tabIndex={0}
                    className="mt-5 -mb-4 min-h-0 mask-b-from-[calc(100%-1rem)] space-y-4 overflow-y-auto overscroll-contain pb-4 text-sm leading-5 wrap-anywhere"
                  >
                    {state.releaseNotes.map(({ version, changes }) => (
                      <section key={version} lang="en">
                        {version !== state.version && (
                          <h3 className="mb-2 text-xs font-medium text-wallet-secondary">
                            v{version}
                          </h3>
                        )}
                        <ul className="list-disc space-y-2 pl-4 text-foreground/85 marker:text-muted">
                          {changes.map((change, index) => (
                            <li key={index}>{change}</li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                )}

                <div className="mt-5 flex shrink-0 items-start gap-2 border-t border-border pt-4 text-xs leading-relaxed text-wallet-secondary">
                  <Icon icon="lucide:info" width={14} className="mt-0.5 shrink-0" />
                  <p>{t('settings.finishBeforeRestart')}</p>
                </div>

                {applyError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-lg bg-danger/10 p-3 text-xs text-danger"
                  >
                    {t(errorTitle)}
                  </div>
                )}

                <DialogFooter className="mt-4">
                  <Button variant="ghost" className="bg-foreground/[0.06]" onClick={goBack}>
                    {t('transport.later')}
                  </Button>
                  <Button isLoading={isSubmitting} onClick={applyUpdate}>
                    {t('settings.restart')}
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader className="items-center text-center">
                  <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                    <Icon
                      icon={
                        isChecking || isSubmitting
                          ? 'lucide:loader-circle'
                          : checkStatus === 'current' && !applyError
                            ? 'lucide:check'
                            : 'lucide:circle-arrow-up'
                      }
                      width={20}
                      className={isChecking || isSubmitting ? 'animate-spin' : undefined}
                    />
                  </div>
                  <DialogTitle aria-live="polite">{t(checkTitle)}</DialogTitle>
                  <DialogDescription className="text-muted">
                    {t('settings.currentVersion', { version: __APP_VERSION__ })}
                  </DialogDescription>
                </DialogHeader>

                <DialogFooter className="mt-5">
                  <Button
                    variant={canRetry ? 'ghost' : 'default'}
                    className={canRetry ? 'bg-foreground/[0.06]' : undefined}
                    onClick={goBack}
                  >
                    {t('common.close')}
                  </Button>
                  {canRetry && <Button onClick={checkUpdate}>{t('settings.checkAgain')}</Button>}
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
