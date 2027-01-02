import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { useWalletBackupVerification } from '@/popup/hooks/useWalletBackupVerification'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { BackupWordInputs } from '../seed-phrase/BackupWordInputs'

type NearRemovalAck = 'pending' | 'not-required' | 'required' | 'unavailable'

export function RemoveWalletContent({
  walletId,
  accountId,
  removesLastWallet,
  onRemove,
  onCancel,
  onViewBackup,
  onBusyChange
}: {
  walletId: string
  accountId: string
  removesLastWallet: boolean
  onRemove: (verification: WalletBackupVerification) => Promise<void>
  onCancel: () => void
  onViewBackup: () => void
  onBusyChange?: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  const verification = useWalletBackupVerification(walletId)
  const { prepare, isSubmitting } = verification
  const [nearAck, setNearAck] = useState<NearRemovalAck>('pending')
  const [nearChecked, setNearChecked] = useState(false)
  const nearGeneration = useRef(0)

  useEffect(() => {
    void prepare()
  }, [prepare])

  useEffect(() => {
    onBusyChange?.(isSubmitting)
  }, [isSubmitting, onBusyChange])

  useEffect(() => {
    const generation = nearGeneration.current + 1
    nearGeneration.current = generation
    setNearAck('pending')
    setNearChecked(false)
    void zcashWalletRuntimeClient.getWalletRemovalNearAck(walletId, accountId).then(status => {
      if (nearGeneration.current !== generation) return
      if (status === 'required') setNearChecked(false)
      setNearAck(status)
    })
    return () => {
      nearGeneration.current += 1
    }
  }, [accountId, walletId])

  const removeDisabled =
    !verification.canSubmit ||
    nearAck === 'pending' ||
    nearAck === 'unavailable' ||
    (nearAck === 'required' && !nearChecked)

  return (
    <form
      autoComplete="off"
      className="space-y-4"
      onSubmit={event => {
        event.preventDefault()
        void verification.submit(onRemove)
      }}
    >
      <p className="text-sm text-muted">
        {t('account.verifyToRemove')}
        {removesLastWallet ? ` ${t('account.removeLastWalletNotice')}` : null}{' '}
        <button type="button" className="text-primary underline" onClick={onViewBackup}>
          {t('account.viewSecretPhrase')}
        </button>
      </p>
      {nearAck === 'required' ? (
        <label className="flex items-start gap-2 text-left">
          <Checkbox
            checked={nearChecked}
            onCheckedChange={value => setNearChecked(value === true)}
          />
          <span className="min-w-0 text-sm text-warning">
            {t('recovery.removeWalletNearPhraseAck')}
          </span>
        </label>
      ) : null}
      {nearAck === 'unavailable' ? (
        <p className="text-sm text-warning">{t('recovery.removeWalletNearCheckFailed')}</p>
      ) : null}
      <BackupWordInputs verification={verification} />
      <div className="flex gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isSubmitting}
          className="flex-1"
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={removeDisabled}
          isLoading={nearAck === 'pending' || isSubmitting}
          className="flex-1"
        >
          {t('common.remove')}
        </Button>
      </div>
    </form>
  )
}
