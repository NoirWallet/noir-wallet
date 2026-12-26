import { useTranslation } from '@/i18n'
import { IncognitoSetupButton } from '@/popup/components/account/IncognitoSetupButton'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { AddressMode } from '../utils/scope'
import { PrivateAddressRisk } from './private-address-risk'

export function OtherChainsBar({
  showAddresses,
  addressMode,
  canSetup,
  canStartSetup,
  setupStatus,
  resumeSetup,
  requiresBinding,
  onModeChange,
  onRetrySetup,
  completeSetup,
  onSetupCompleted
}: {
  readonly showAddresses: boolean
  readonly addressMode: AddressMode
  readonly canSetup: boolean
  readonly canStartSetup: boolean
  readonly setupStatus: string
  readonly resumeSetup: boolean
  readonly requiresBinding: boolean
  readonly onModeChange: (mode: AddressMode) => void
  readonly onRetrySetup: () => void
  readonly completeSetup: () => Promise<boolean>
  readonly onSetupCompleted: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="mt-3 flex min-h-10 min-w-0 items-center justify-between gap-2 border-t border-border/40 pt-2">
      <h2 className="min-w-0 text-sm text-wallet-secondary">{t('portfolio.otherChains')}</h2>
      <div className="flex shrink-0 items-center gap-1">
        {showAddresses ? (
          <>
            <div
              role="group"
              aria-label={t('portfolio.otherChainsAddressMode')}
              className="flex h-8 shrink-0 gap-0.5 rounded-md bg-card p-0.5"
            >
              <button
                type="button"
                aria-pressed={addressMode === 'public'}
                onClick={() => onModeChange('public')}
                className={cn(
                  'wallet-interactive min-w-[55px] rounded px-1.5 text-xs font-medium hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2',
                  addressMode === 'public' ? 'bg-foreground/15 text-foreground' : 'text-muted'
                )}
              >
                {t('portfolio.public')}
              </button>
              <button
                type="button"
                aria-pressed={addressMode === 'private'}
                onClick={() => onModeChange('private')}
                className={cn(
                  'wallet-interactive min-w-[55px] whitespace-nowrap rounded px-1.5 text-xs font-medium enabled:hover:bg-white/10 enabled:active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-40',
                  addressMode === 'private' ? 'bg-wallet-mode text-white' : 'text-muted'
                )}
              >
                Incognito
              </button>
            </div>
            {addressMode === 'private' && <PrivateAddressRisk />}
          </>
        ) : canSetup ? (
          setupStatus === 'error' ? (
            <Button type="button" variant="outline" onClick={onRetrySetup}>
              {t('common.retry')}
            </Button>
          ) : setupStatus === 'loading' ? (
            <div role="status" aria-label={t('portfolio.loadingIncognitoSetup')}>
              <Skeleton className="h-8 w-28" />
            </div>
          ) : canStartSetup ? (
            <IncognitoSetupButton
              complete={completeSetup}
              autoOpen={resumeSetup && canStartSetup}
              onCompleted={requiresBinding ? onSetupCompleted : undefined}
            />
          ) : null
        ) : null}
      </div>
    </div>
  )
}
