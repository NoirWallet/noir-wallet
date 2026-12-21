import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { openShieldHardwareTab } from '@/popup/services/shield-hardware-tab'
import { TransactionNotice } from './TransactionNotice'

export function ShieldHardwareTabNotice({ path }: Readonly<{ path: string }>) {
  const { t } = useTranslation()
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const open = async () => {
    setOpening(true)
    setFailed(false)
    try {
      await openShieldHardwareTab(path)
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }

  return (
    <TransactionNotice
      className="mx-4 mt-6"
      tone={failed ? 'warning' : 'muted'}
      message={t(failed ? 'transaction.walletTabFailed' : 'transaction.continueHardware')}
      retryLabel={t('transaction.openWalletTab')}
      retrying={opening}
      onRetry={() => void open()}
    />
  )
}
