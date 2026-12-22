import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { createMultiAccountsHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import {
  INCOGNITO_DEVICE_PORT,
  type NearDeviceProof,
  type IncognitoDeviceResponse,
  type IncognitoDeviceView
} from '@/lib/hardware-incognito-device'
import { parseMultiAccounts, type UR } from '@/lib/keystone'
import { discoverLedger, type LedgerTransport } from '@/lib/ledger/device'
import { checkLedgerNearIncognito } from '@/lib/ledger/near'
import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { PageHeader } from '../../components/common/PageHeader'
import { HardwareWalletLogo } from '../../components/hardware/HardwareWalletLogo'
import { QRScanner } from '../../components/hardware/QRScanner'
import { Button } from '../../components/ui/button'
import { filterKeystoneMultiAccountsPayload } from '../../services/keystone-chain-selection'

export default function HardwareIncognito() {
  const { t } = useTranslation()
  const [view, setView] = useState<IncognitoDeviceView>()
  const [failure, setFailure] = useState<MessageKey>()
  const [error, setError] = useState('')
  const [scannerKey, setScannerKey] = useState(0)
  const port = useRef<chrome.runtime.Port | undefined>(undefined)
  const [interaction, setInteraction] = useState<MessageKey>()
  const device = useRef<AbortController | undefined>(undefined)
  const verified = useRef<NearDeviceProof | undefined>(undefined)
  const [complete, setComplete] = useState(false)
  const near = view?.kind === 'ledger'
  const app = 'NEAR'

  useEffect(() => {
    let disposed = false
    let expiry: ReturnType<typeof setTimeout> | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      disposed = true
      device.current?.abort()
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
          if (verified.current) {
            setComplete(true)
            return
          }
          window.close()
          return
        }
        if (message.kind !== 'keystone' && !(message.kind === 'ledger' && message.chain === 'near'))
          return fail('hardware.requestCancelled')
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
    device.current?.abort()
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
  const confirm = async (transport: LedgerTransport) => {
    if (view?.kind !== 'ledger' || device.current || Date.now() >= view.expiresAt) return
    const controller = new AbortController()
    device.current = controller
    const { signal } = controller
    setError('')
    setInteraction('hardware.selectLedgerDialog')
    let step: MessageKey = 'hardware.selectLedgerDialog'
    try {
      const selected = await discoverLedger(transport, signal)
      signal.throwIfAborted()
      step = 'hardware.openLedgerApp'
      setInteraction(step)
      const account = await checkLedgerNearIncognito(
        view,
        { transport, device: selected, signal },
        verified.current,
        stage => {
          step =
            stage === 'address'
              ? 'hardware.confirmAddress'
              : stage === 'transaction'
                ? 'hardware.verifyNearTransaction'
                : 'hardware.verifyNearMessage'
          setInteraction(step)
        }
      )
      signal.throwIfAborted()
      if (verified.current) {
        submit({ kind: 'ledger', verified: account })
      } else {
        verified.current = account
        device.current = undefined
        setInteraction(undefined)
      }
    } catch (cause) {
      if (signal.aborted) return
      device.current = undefined
      setInteraction(undefined)
      const reason = ledgerUserErrorMessage(cause) ?? t('hardware.ledgerAccountUnavailable')
      const status =
        cause instanceof Error &&
        'statusCode' in cause &&
        typeof cause.statusCode === 'string' &&
        /^[0-9a-f]{4}$/i.test(cause.statusCode)
          ? ` (0x${cause.statusCode})`
          : ''
      setError(`${t(step, { app })}: ${reason}${status}`)
    }
  }

  return (
    <div className="page-container page-container--tab">
      <PageHeader title={near ? t('hardware.verifyNear') : t('account.enableIncognito')} />
      <div className="page-content flex flex-col items-center justify-center gap-4 text-center">
        {complete ? (
          <>
            <Icon icon="lucide:circle-check" width={32} className="text-primary" />
            <p role="status">{t('hardware.verifyNearDone')}</p>
          </>
        ) : failure ? (
          <p role="alert" className="text-sm text-danger">
            {t(failure)}
          </p>
        ) : !view || interaction ? (
          <>
            <Icon icon="lucide:loader-2" width={32} className="animate-spin text-primary" />
            <p role="status">
              {interaction ? t(interaction, { app }) : t('portfolio.loadingIncognitoSetup')}
            </p>
          </>
        ) : (
          <>
            <HardwareWalletLogo vendor={view.kind} />
            {view.kind === 'keystone' ? (
              <>
                <p className="text-sm">{t('hardware.multiCoinGuide')}</p>
                <QRScanner key={scannerKey} onScan={scan} className="w-full max-w-72" />
              </>
            ) : (
              <>
                <p>{t('hardware.openLedgerApp', { app })}</p>
                <p className="text-sm text-muted">
                  {t(
                    verified.current ? 'hardware.verifyNearReconnect' : 'hardware.verifyNearOffline'
                  )}
                </p>
                <div className="space-y-1">
                  <p className="text-xs text-muted">{t('account.publicAccount')}</p>
                  <p className="break-all font-mono text-sm">{view.publicAddress}</p>
                </div>
              </>
            )}
            {error && (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
      <div className="page-footer space-y-2">
        {near && !interaction && !complete && (
          <>
            <Button className="w-full" onClick={() => void confirm('usb')}>
              {t('hardware.connectUsb')}
            </Button>
            <Button className="w-full" variant="outline" onClick={() => void confirm('bluetooth')}>
              {t('hardware.connectBluetooth')}
            </Button>
          </>
        )}
        <Button className="w-full" variant="outline" onClick={close}>
          {failure || complete ? t('common.close') : t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}
