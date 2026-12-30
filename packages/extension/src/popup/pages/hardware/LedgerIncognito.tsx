import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { discoverLedger, type LedgerTransport } from '@/lib/ledger/device'
import { confirmLedgerEvmIncognitoAccounts } from '@/lib/ledger/evm'
import { checkLedgerNearIncognito } from '@/lib/ledger/near'
import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import { PageHeader } from '../../components/common/PageHeader'
import { HardwareWalletLogo } from '../../components/hardware/HardwareWalletLogo'
import { Button } from '../../components/ui/button'

type LedgerIncognitoView =
  | {
      readonly chain: 'evm'
      readonly requestId: string
      readonly publicPath: string
      readonly publicAddress: string
      readonly incognitoPath: string
      readonly expiresAt: number
    }
  | {
      readonly chain: 'near'
      readonly requestId: string
      readonly nonce: string
      readonly chainId: 'near:mainnet' | 'near:testnet'
      readonly publicPath: string
      readonly publicAddress: string
      readonly publicKey: string
      readonly accountIndex: number
      readonly incognitoPath: string
      readonly expiresAt: number
    }

function readRequestId(): string | null {
  const requestId = new URLSearchParams(location.hash.split('?')[1] ?? '').get('requestId')
  return requestId && requestId.length > 0 ? requestId : null
}

async function loadLedgerIncognitoView(requestId: string): Promise<LedgerIncognitoView> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GET_LEDGER_INCOGNITO_REQUEST',
    requestId
  })
  if (!response || typeof response !== 'object') {
    throw new Error('Ledger Incognito request unavailable')
  }
  if (typeof Reflect.get(response, 'error') === 'string') {
    throw new Error(String(Reflect.get(response, 'error')))
  }
  const view = Reflect.get(response, 'result')
  if (
    !view ||
    typeof view !== 'object' ||
    Reflect.get(view, 'kind') !== 'ledger' ||
    typeof Reflect.get(view, 'publicPath') !== 'string' ||
    typeof Reflect.get(view, 'publicAddress') !== 'string' ||
    typeof Reflect.get(view, 'incognitoPath') !== 'string' ||
    typeof Reflect.get(view, 'expiresAt') !== 'number'
  ) {
    throw new Error('Ledger Incognito request unavailable')
  }
  if (Reflect.get(view, 'chain') === 'near') {
    const chainId = Reflect.get(view, 'chainId')
    if (
      typeof Reflect.get(view, 'nonce') !== 'string' ||
      (chainId !== 'near:mainnet' && chainId !== 'near:testnet') ||
      typeof Reflect.get(view, 'publicKey') !== 'string' ||
      typeof Reflect.get(view, 'accountIndex') !== 'number'
    ) {
      throw new Error('Ledger Incognito request unavailable')
    }
    return {
      chain: 'near',
      requestId,
      nonce: String(Reflect.get(view, 'nonce')),
      chainId,
      publicPath: String(Reflect.get(view, 'publicPath')),
      publicAddress: String(Reflect.get(view, 'publicAddress')),
      publicKey: String(Reflect.get(view, 'publicKey')),
      accountIndex: Number(Reflect.get(view, 'accountIndex')),
      incognitoPath: String(Reflect.get(view, 'incognitoPath')),
      expiresAt: Number(Reflect.get(view, 'expiresAt'))
    }
  }
  return {
    chain: 'evm',
    requestId,
    publicPath: String(Reflect.get(view, 'publicPath')),
    publicAddress: String(Reflect.get(view, 'publicAddress')),
    incognitoPath: String(Reflect.get(view, 'incognitoPath')),
    expiresAt: Number(Reflect.get(view, 'expiresAt'))
  }
}

async function submitLedgerIncognitoResponse(requestId: string, response: unknown): Promise<void> {
  const submission: unknown = await chrome.runtime.sendMessage({
    type: 'SUBMIT_LEDGER_INCOGNITO_RESPONSE',
    requestId,
    response
  })
  if (
    !submission ||
    typeof submission !== 'object' ||
    typeof Reflect.get(submission, 'error') === 'string'
  ) {
    throw new Error(
      submission &&
        typeof submission === 'object' &&
        typeof Reflect.get(submission, 'error') === 'string'
        ? String(Reflect.get(submission, 'error'))
        : 'Ledger Incognito confirmation failed'
    )
  }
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
    void chrome.runtime
      .sendMessage({ type: 'CANCEL_LEDGER_INCOGNITO_REQUEST', requestId })
      .catch(() => {})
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
      if (view.chain === 'near') {
        const verified = await checkLedgerNearIncognito(
          {
            kind: 'ledger',
            chain: 'near',
            nonce: view.nonce,
            chainId: view.chainId,
            publicPath: view.publicPath,
            publicAddress: view.publicAddress,
            publicKey: view.publicKey,
            accountIndex: view.accountIndex
          },
          {
            transport,
            device: selected,
            signal,
            onInteraction: () => setInteraction('hardware.confirmAddress')
          },
          stage => {
            setInteraction(
              stage === 'transaction'
                ? 'hardware.verifyNearTransaction'
                : stage === 'message'
                  ? 'hardware.verifyNearMessage'
                  : 'hardware.confirmAddress'
            )
          }
        )
        signal.throwIfAborted()
        await submitLedgerIncognitoResponse(view.requestId, { kind: 'ledger', verified })
      } else {
        const accounts = await confirmLedgerEvmIncognitoAccounts(view, {
          transport,
          device: selected,
          signal,
          onInteraction: () => setInteraction('hardware.confirmAddress')
        })
        signal.throwIfAborted()
        await submitLedgerIncognitoResponse(view.requestId, { kind: 'ledger', ...accounts })
      }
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
