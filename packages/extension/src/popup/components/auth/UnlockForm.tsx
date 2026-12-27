import { useState, useEffect } from 'react'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import WalletIcon from '@/images/wallet-icon.svg'
import { PasswordInput } from './PasswordInput'
import { classifyError } from '@/lib/errors'
import { useNavigate } from '../../provider/Router'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { openModal } from '../../provider/ModalManager'
import { DialogFooter } from '../ui/dialog'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { hasAttestedCredentialSession } from '@/infrastructure/keyring/credential-session-client'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { startUnlockTiming, type UnlockTiming } from '@/services/wallet/unlock-timing'
import {
  getUnlockFailureFeedback,
  type UnlockFeedback
} from '@/services/wallet/unlock-failure-message'
import { useTranslation } from '@/i18n'
import { BlockingWalletFailure } from '../shell/BlockingWalletFailure'

interface UnlockFormProps {
  onUnlockSuccess?: (timing: UnlockTiming) => void | Promise<void>
  onSessionRestored?: () => void
  onCancel?: () => void
  showCancelButton?: boolean
  showForgotPassword?: boolean
  showWalletIcon?: boolean
  title?: string
  description?: string
  headerContent?: React.ReactNode
}

export function UnlockForm({
  onUnlockSuccess,
  onSessionRestored,
  onCancel,
  showCancelButton = false,
  showForgotPassword = true,
  showWalletIcon = true,
  title,
  description,
  headerContent
}: UnlockFormProps) {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const [password, setPassword] = useState('')
  const [feedback, setFeedback] = useState<UnlockFeedback | null>(null)
  const [walletUpgradeFailed, setWalletUpgradeFailed] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [lockRemainingSeconds, setLockRemainingSeconds] = useState(0)
  const [isAccountLocked, setIsAccountLocked] = useState(false)

  useEffect(() => {
    checkLockStatus()
  }, [])

  useEffect(() => {
    if (!onSessionRestored || isLoading) return
    let disposed = false
    let restored = false
    const checkSession = async () => {
      const active = await hasAttestedCredentialSession().catch(() => false)
      if (!active || disposed || restored) return
      restored = true
      onSessionRestored()
    }
    const onSessionChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'session') return
      const descriptor = changes[CREDENTIAL_SESSION_DESCRIPTOR_KEY]
      if (descriptor && descriptor.oldValue === undefined && descriptor.newValue !== undefined) {
        void checkSession()
      }
    }
    chrome.storage.onChanged.addListener(onSessionChange)
    void checkSession()
    return () => {
      disposed = true
      chrome.storage.onChanged.removeListener(onSessionChange)
    }
  }, [isLoading, onSessionRestored])

  useEffect(() => {
    if (lockRemainingSeconds <= 0) {
      setIsAccountLocked(false)
      return
    }

    const timer = setInterval(() => {
      setLockRemainingSeconds(prev => {
        if (prev <= 1) {
          setIsAccountLocked(false)
          checkLockStatus()
          return 0
        }
        return prev - 1
      })
    }, 1000)

    return () => clearInterval(timer)
  }, [lockRemainingSeconds])

  const checkLockStatus = async () => {
    const status = await SecureStorage.getLoginAttempts()
    if (status.isLocked) {
      setIsAccountLocked(true)
      setLockRemainingSeconds(Math.ceil(status.lockRemainingMs / 1000))
    } else {
      setIsAccountLocked(false)
    }
  }

  const handleUnlock = async () => {
    if (isLoading || isAccountLocked) return
    if (!password) {
      setFeedback({ kind: 'password', key: 'onboarding.emptyPassword' })
      return
    }

    const timing = startUnlockTiming()
    setIsLoading(true)
    setFeedback(null)

    try {
      const result = await zcashWalletRuntimeClient.unlock(password, timing?.id)
      timing?.mark(result.success ? 'background-roundtrip' : 'background-rejected')
      if (result.needsHardwareReconnect) {
        window.location.reload()
        return
      }
      if (
        'upgradeFailed' in result &&
        (result as { readonly upgradeFailed?: unknown }).upgradeFailed === true
      ) {
        setWalletUpgradeFailed(true)
        return
      }
      if (result.success) {
        await rehydrateWalletStore()
        timing?.mark('page-store')
        setPassword('')

        if (onUnlockSuccess) {
          await onUnlockSuccess(timing)
        }
      } else if (result.isLocked) {
        setIsAccountLocked(true)
        setLockRemainingSeconds(Math.ceil((result.lockRemainingMs || 0) / 1000))
      } else {
        setFeedback(getUnlockFailureFeedback(result))
      }
    } catch (err) {
      timing?.mark('failed')
      setFeedback({ kind: 'form', message: classifyError(err).userMessage })
    } finally {
      setIsLoading(false)
    }
  }

  const handleForgotPassword = async () => {
    const confirmed = await openModal<boolean>({
      title: t('onboarding.resetWallet'),
      closeLabel: t('common.close'),
      body: resolve => (
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm text-muted">{t('onboarding.resetRemovesWallet')}</p>
            <p className="text-sm text-muted">{t('onboarding.resetRestore')}</p>
          </div>

          <WarningBox>{t('onboarding.resetWarning')}</WarningBox>

          <DialogFooter className="pt-2">
            <Button
              variant="outline"
              onClick={() => {
                resolve(false)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                resolve(true)
              }}
            >
              {t('onboarding.resetWallet')}
            </Button>
          </DialogFooter>
        </div>
      )
    })

    if (confirmed) {
      setIsLoading(true)
      setFeedback(null)
      try {
        await zcashWalletRuntimeClient.reset()
        replace('/onboarding')
      } catch {
        setFeedback({ kind: 'form', key: 'onboarding.resetFailed' })
      } finally {
        setIsLoading(false)
      }
    }
  }

  if (walletUpgradeFailed) {
    return (
      <BlockingWalletFailure
        title={t('onboarding.upgradeFailed')}
        description={t('onboarding.upgradeLocked')}
        assurance={t('onboarding.upgradeAssurance')}
        isRetrying={isLoading}
        retryLabel={t('common.retry')}
        onRetry={handleUnlock}
      />
    )
  }
  const feedbackText =
    feedback && 'key' in feedback ? t(feedback.key, feedback.values) : feedback?.message

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center px-5 py-8">
        {headerContent}

        {showWalletIcon && !headerContent && (
          <div className="mb-6">
            <img src={WalletIcon} alt={t('onboarding.wallet')} />
          </div>
        )}

        <h1 className="text-lg font-semibold text-center mb-2">
          {title ?? t('onboarding.enterPasswordTitle')}
        </h1>
        {description && (
          <p className="text-sm text-muted-foreground text-center mb-6">{description}</p>
        )}

        <div className="w-full max-w-sm space-y-4">
          <div>
            <PasswordInput
              value={password}
              onChange={setPassword}
              placeholder={t('onboarding.enterPassword')}
              error={feedback?.kind === 'password' ? feedbackText : undefined}
              onEnter={handleUnlock}
              disabled={isAccountLocked || isLoading}
            />
            <div role="status">
              {feedback?.kind === 'form' && (
                <p className="mt-2 text-sm text-muted-foreground">{feedbackText}</p>
              )}
            </div>
          </div>

          {isAccountLocked && lockRemainingSeconds > 0 && (
            <div className="p-3 bg-destructive/10 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive text-center">
                <span aria-hidden="true">🔒 </span>
                {t('onboarding.lockCountdown', { seconds: lockRemainingSeconds })}
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="px-5 pb-5 space-y-3">
        <div className="flex gap-3">
          {showCancelButton && onCancel && (
            <Button
              variant="outline"
              onClick={onCancel}
              disabled={isLoading}
              className="flex-1 h-[45px]"
            >
              {t('common.cancel')}
            </Button>
          )}
          <Button
            onClick={handleUnlock}
            disabled={!password || isAccountLocked}
            isLoading={isLoading}
            className={`h-[45px] ${showCancelButton ? 'flex-1' : 'w-full'}`}
          >
            {isAccountLocked
              ? t('onboarding.lockedButton', { seconds: lockRemainingSeconds })
              : t('onboarding.unlock')}
          </Button>
        </div>

        {showForgotPassword && (
          <button
            onClick={handleForgotPassword}
            className="w-full text-center text-sm text-primary hover:text-primary/80 transition-colors py-2 disabled:pointer-events-none disabled:opacity-50"
          >
            {t('onboarding.forgotPassword')}
          </button>
        )}
      </div>
    </div>
  )
}
