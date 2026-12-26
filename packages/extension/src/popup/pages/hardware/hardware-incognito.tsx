import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { createMultiAccountsHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import {
  INCOGNITO_DEVICE_PORT,
  type IncognitoDeviceResponse,
  type IncognitoDeviceView
} from '@/lib/hardware-incognito-device'
import { parseMultiAccounts, type UR } from '@/lib/keystone'
import { PageHeader } from '../../components/common/PageHeader'
import { HardwareWalletLogo } from '../../components/hardware/HardwareWalletLogo'
import { QRScanner } from '../../components/hardware/QRScanner'
import { Button } from '../../components/ui/button'
import { filterKeystoneMultiAccountsPayload } from '@/services/hardware/keystone-chain-selection'

export default function HardwareIncognito() {
  const { t } = useTranslation()
  const [view, setView] = useState<IncognitoDeviceView>()
  const [failure, setFailure] = useState<MessageKey>()
  const [error, setError] = useState('')
  const [scannerKey, setScannerKey] = useState(0)
  const port = useRef<chrome.runtime.Port | undefined>(undefined)

  useEffect(() => {
    let disposed = false
    let expiry: ReturnType<typeof setTimeout> | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      disposed = true
      clearTimeout(expiry)
      clearInterval(heartbeat)
      port.current?.disconnect()
      port.current = undefined
    }
    const fail = (reason: MessageKey) => {
      if (disposed) return
      stop()
      setView(undefined)
      setFailure(reason)
    }
    queueMicrotask(() => {
      if (disposed) return
      const requestId = new URLSearchParams(location.hash.split('?')[1]).get('requestId')
      if (!requestId) return fail('hardware.requestCancelled')
      let connection: chrome.runtime.Port
      try {
        connection = chrome.runtime.connect({ name: INCOGNITO_DEVICE_PORT + requestId })
      } catch {
        return fail('hardware.requestCancelled')
      }
      port.current = connection
      connection.onDisconnect.addListener(() => fail('hardware.requestCancelled'))
      connection.onMessage.addListener((message: IncognitoDeviceView | 'accepted') => {
        if (disposed) return
        if (message === 'accepted') {
          stop()
          window.close()
          return
        }
        if (message.kind !== 'keystone') return fail('hardware.requestCancelled')
        const remaining = message.expiresAt - Date.now()
        if (remaining <= 0) return fail('hardware.requestExpired')
        expiry = setTimeout(() => fail('hardware.requestExpired'), remaining)
        heartbeat = setInterval(() => {
          try {
            connection.postMessage('keep-alive')
          } catch {
            fail('hardware.requestCancelled')
          }
        }, 20_000)
        setView(message)
      })
    })
    return stop
  }, [])

  const close = () => {
    port.current?.disconnect()
    window.close()
  }
  const submit = (response: IncognitoDeviceResponse) => {
    if (!view || !port.current || Date.now() >= view.expiresAt) return
    port.current.postMessage(response)
  }
  const scan = (ur: UR) => {
    try {
      const payload = filterKeystoneMultiAccountsPayload(parseMultiAccounts(ur), ['evm'])
      const { accountExport } = createMultiAccountsHardwareCredential(payload)
      if (accountExport.protocol !== 'crypto-multi-accounts-v1') throw new Error('Invalid export')
      setError('')
      submit({ kind: 'keystone', accountExport })
    } catch {
      setError(t('hardware.incompatibleQr'))
      setScannerKey(previous => previous + 1)
    }
  }

  return (
    <div className="page-container page-container--tab">
      <PageHeader title={t('account.enableIncognito')} />
      <div className="page-content flex flex-col items-center justify-center gap-4 text-center">
        {failure ? (
          <p role="alert" className="text-sm text-danger">
            {t(failure)}
          </p>
        ) : !view ? (
          <>
            <Icon icon="lucide:loader-2" width={32} className="animate-spin text-primary" />
            <p role="status">{t('portfolio.loadingIncognitoSetup')}</p>
          </>
        ) : (
          <>
            <HardwareWalletLogo vendor="keystone" />
            <p className="text-sm">{t('hardware.multiCoinGuide')}</p>
            <QRScanner key={scannerKey} onScan={scan} className="w-full max-w-72" />
            {error && (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
      <div className="page-footer space-y-2">
        <Button className="w-full" variant="outline" onClick={close}>
          {failure ? t('common.close') : t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}
