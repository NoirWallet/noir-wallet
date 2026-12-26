import { useState } from 'react'
import { useTranslation } from '@/i18n'
import {
  openHardwareWalletTab,
  openShieldHardwareTab
} from '@/services/confidential/shield-hardware-tab'
import { TransactionNotice } from './TransactionNotice'

export function ShieldHardwareTabNotice({
  path,
  surface = 'hardware-shield'
}: Readonly<{ path: string; surface?: 'hardware-shield' | 'hardware-wallet' }>) {
  const { t } = useTranslation()
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const open = async () => {
    setOpening(true)
    setFailed(false)
    try {
      await (surface === 'hardware-wallet'
        ? openHardwareWalletTab(path)
        : openShieldHardwareTab(path))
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
