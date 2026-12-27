import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { discoverLedger, type LedgerTransport } from '@/lib/ledger/device'
import {
  cancelLedgerIncognito,
  confirmLedgerIncognito,
  loadLedgerIncognitoView,
  submitLedgerIncognitoResponse,
  type LedgerIncognitoView
} from '@/services/hardware/ledger-incognito-client'
import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import { PageHeader } from '../../components/common/PageHeader'
import { HardwareWalletLogo } from '../../components/hardware/HardwareWalletLogo'
import { Button } from '../../components/ui/button'

function readRequestId(): string | null {
  const requestId = new URLSearchParams(location.hash.split('?')[1] ?? '').get('requestId')
  return requestId && requestId.length > 0 ? requestId : null
}

export function LedgerIncognito() {
  const { t } = useTranslation()
  const [view, setView] = useState<LedgerIncognitoView>()
  const [failure, setFailure] = useState<MessageKey>()
  const [error, setError] = useState('')
  const [interaction, setInteraction] = useState<MessageKey>()
  const device = useRef<AbortController | undefined>(undefined)
  const submitted = useRef(false)
  const requestIdRef = useRef<string | null>(null)

  const cancelRequest = () => {
    const requestId = requestIdRef.current
    if (!requestId || submitted.current) return
    void cancelLedgerIncognito(requestId)
  }

  useEffect(() => {
    let disposed = false
    let expiry: ReturnType<typeof setTimeout> | undefined
    const requestId = readRequestId()
    requestIdRef.current = requestId
    if (!requestId) {
      setFailure('hardware.requestCancelled')
      return
    }
    void loadLedgerIncognitoView(requestId)
      .then(result => {
        if (disposed) return
        const remaining = result.expiresAt - Date.now()
        if (remaining <= 0) {
          setFailure('hardware.requestExpired')
          return
        }
        expiry = setTimeout(() => {
          if (disposed || submitted.current) return
          cancelRequest()
          setView(undefined)
          setFailure('hardware.requestExpired')
        }, remaining)
        setView(result)
      })
      .catch(cause => {
        if (disposed) return
        const message = cause instanceof Error ? cause.message : ''
        setFailure(
          /expired/i.test(message) ? 'hardware.requestExpired' : 'hardware.requestCancelled'
        )
      })
    const onMessage = (message: { type?: string; requestId?: string }) => {
      if (
        disposed ||
        submitted.current ||
        message.type !== 'LEDGER_INCOGNITO_CANCELLED' ||
        message.requestId !== requestId
      ) {
        return
      }
      setView(undefined)
      setFailure('hardware.requestCancelled')
    }
    const onPageHide = () => {
      device.current?.abort()
      cancelRequest()
    }
    window.addEventListener('pagehide', onPageHide)
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      disposed = true
      clearTimeout(expiry)
      device.current?.abort()
      window.removeEventListener('pagehide', onPageHide)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [])

  const close = () => {
    device.current?.abort()
    cancelRequest()
    submitted.current = true
    window.close()
  }

  const confirm = async (transport: LedgerTransport) => {
    if (!view || device.current || submitted.current || Date.now() >= view.expiresAt) return
    const controller = new AbortController()
    device.current = controller
    const { signal } = controller
    setError('')
    setInteraction('hardware.selectLedgerDialog')
    try {
      const selected = await discoverLedger(transport, signal)
      signal.throwIfAborted()
      setInteraction('hardware.openLedgerApp')
      const response = await confirmLedgerIncognito(
        view,
        {
          transport,
          device: selected,
          signal,
          onInteraction: () => setInteraction('hardware.confirmAddress')
        },
        stage =>
          setInteraction(
            stage === 'transaction'
              ? 'hardware.verifyNearTransaction'
              : stage === 'message'
                ? 'hardware.verifyNearMessage'
                : 'hardware.confirmAddress'
          )
      )
      signal.throwIfAborted()
      await submitLedgerIncognitoResponse(view.requestId, response)
      submitted.current = true
      window.close()
    } catch (cause) {
      if (signal.aborted || submitted.current) return
      device.current = undefined
      setInteraction(undefined)
      if (isHardwareDeviceSelectionCancelled(cause)) {
        setError(t('hardware.ledgerAccountUnavailable'))
        return
      }
      setError(ledgerUserErrorMessage(cause) ?? t('hardware.ledgerAccountUnavailable'))
    }
  }

  const app = view?.chain === 'near' ? 'NEAR' : 'Ethereum'
  const title = view?.chain === 'near' ? t('hardware.verifyNear') : t('account.enableIncognito')

  return (
    <div className="page-container page-container--tab">
      <PageHeader title={title} />
      <div className="page-content flex flex-col items-center justify-center gap-4 text-center">
        {failure ? (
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
            <HardwareWalletLogo vendor="ledger" />
            <p>{t('hardware.openLedgerApp', { app })}</p>
            {view.chain === 'near' && <p className="text-sm">{t('hardware.verifyNearOffline')}</p>}
            <div className="space-y-1">
              <p className="text-xs text-muted">{t('account.publicAccount')}</p>
              <p className="break-all font-mono text-sm">{view.publicAddress}</p>
            </div>
            {error && (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
      <div className="page-footer space-y-2">
        {view && !interaction && !failure && (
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
          {failure ? t('common.close') : t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}
