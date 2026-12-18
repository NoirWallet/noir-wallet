import { useEffect, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import { Icon } from '@iconify/react'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { Button } from '../../components/ui/button'
import { SigningSummaryReview } from '../../components/signing/SigningSummaryReview'
import { Skeleton } from '../../components/ui/skeleton'
import {
  loadLedgerSigningView,
  signLedgerDeviceRequest,
  submitLedgerSigningView,
  cancelLedgerSigningView,
  ledgerRequestDeviceApp,
  ledgerRequestAddress,
  type LedgerSigningView
} from '../../services/ledger-signing-client'
import { resolveLedgerSigningNetworkPresentation } from '../../services/ledger-signing-network'
import { buildSigningSummaryReviewModel } from '../../services/signing-review'
import {
  isLedgerTransportUnavailable,
  ledgerSignConfirmPresentation,
  selectSilentLedgerDevice
} from '../../services/ledger-sign-link'
import { swapApprovalContinuationClient } from '../../services/swap-approval-continuation-client'
import {
  discoverLedger,
  listPermittedLedgerDevices,
  probeLedgerDevice,
  type DiscoveredDevice,
  type LedgerTransport
} from '@/lib/ledger/device'
import {
  formatHardwareSigningError,
  isHardwareDeviceSelectionCancelled
} from '@/lib/hardware-signing-error'
import { findBuiltinEvmNetworkConfig } from '@/config/networks'
import { bundledTrustedErc20Metadata } from '@/popup/services/signing-review/evm-review-metadata'
import { LEDGER_DEVICE_BUSY_MESSAGE, ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { logger } from '@/lib/logger'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'

type LedgerSignLink =
  | { readonly status: 'checking' }
  | {
      readonly status: 'ready'
      readonly transport: LedgerTransport
      readonly device: DiscoveredDevice
    }
  | { readonly status: 'manual' }

export function LedgerSign() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const networkMode = useWalletStore(state => state.currentNetwork)
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const [view, setView] = useState<LedgerSigningView | null>(null)
  const [link, setLink] = useState<LedgerSignLink>({ status: 'checking' })
  const [step, setStep] = useState<
    'loading' | 'review' | 'device' | 'signing' | 'success' | 'error'
  >('loading')
  const [error, setError] = useState<string | { key: MessageKey }>('')
  const deviceBusy = error === LEDGER_DEVICE_BUSY_MESSAGE
  const errorText = deviceBusy
    ? t('hardware.ledgerBusy')
    : typeof error === 'string'
      ? error
      : t(error.key)
  const [interaction, setInteraction] = useState<MessageKey>('hardware.openLedgerApp')
  const [swapApprovalId, setSwapApprovalId] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const terminal = useRef(false)
  const signing = useRef(false)
  const lastTransport = useRef<LedgerTransport>('usb')
  const purposeTitle =
    view?.purpose === 'confidential-session'
      ? t('hardware.authorizeConfidential')
      : view?.purpose === 'confidential-order-status'
        ? t('hardware.authorizeTracking')
        : undefined
  useEffect(() => {
    let disposed = false
    const query = new URLSearchParams(location.hash.split('?')[1] ?? '')
    void loadLedgerSigningView({
      requestId: query.get('requestId') ?? undefined,
      transactionId: query.get('tx') ?? undefined,
      family: query.get('family') ?? undefined
    })
      .then(result => {
        if (!disposed) {
          setView(result)
          setStep('review')
        }
      })
      .catch(cause => {
        if (!disposed) {
          const diagnostic = formatHardwareSigningError(cause)
          logger.error(`[Hardware signing] Ledger request loading failed: ${diagnostic}`)
          setError(ledgerUserErrorMessage(cause) ?? diagnostic)
          setStep('error')
        }
      })
    return () => {
      disposed = true
      abort.current?.abort()
    }
  }, [])
  useEffect(() => {
    if (!view) return
    const cancel = () => {
      abort.current?.abort()
      if (!terminal.current) {
        void cancelLedgerSigningView(view).catch(() => {})
        if (view.family === 'evm' && view.transactionId)
          void swapApprovalContinuationClient.clear(view.transactionId).catch(() => {})
      }
    }
    const timer = setTimeout(
      () => {
        if (terminal.current) return
        cancel()
        setError({ key: 'hardware.requestExpired' })
        setStep('error')
      },
      Math.max(0, view.expiresAt - Date.now())
    )
    const onMessage = (message: { type?: string; requestId?: string }) => {
      if (
        !terminal.current &&
        message.type === 'LEDGER_SIGNING_CANCELLED' &&
        (message.requestId === undefined || message.requestId === view.requestId)
      ) {
        cancel()
        setError({ key: 'hardware.requestCancelled' })
        setStep('error')
      }
    }
    window.addEventListener('pagehide', cancel)
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', cancel)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [view])
  useEffect(() => {
    if (!view) return
    if (buildSigningSummaryReviewModel(view.summary).level === 'blocked') return
    const controller = new AbortController()
    abort.current = controller
    let disposed = false
    const walletId = view.scope.keyDomainId
    void (async () => {
      try {
        if (!useSettingsStore.persist.hasHydrated()) await useSettingsStore.persist.rehydrate()
        if (disposed || controller.signal.aborted) return
        const saved = useSettingsStore.getState().ledgerSigningTransportByWallet[walletId]
        if (saved !== 'usb' && saved !== 'bluetooth') {
          setLink({ status: 'manual' })
          return
        }
        const devices = await listPermittedLedgerDevices(saved, controller.signal)
        if (disposed || controller.signal.aborted) return
        const device = selectSilentLedgerDevice(devices)
        if (!device) {
          setLink({ status: 'manual' })
          return
        }
        await probeLedgerDevice(saved, device, controller.signal)
        if (disposed || controller.signal.aborted) return
        setLink({ status: 'ready', transport: saved, device })
      } catch (cause) {
        if (disposed || controller.signal.aborted) return
        logger.error(
          `[Hardware signing] Ledger link probe failed: ${formatHardwareSigningError(cause)}`
        )
        setLink({ status: 'manual' })
      }
    })()
    return () => {
      disposed = true
      controller.abort()
    }
  }, [view])
  const close = async () => {
    abort.current?.abort()
    if (view && !terminal.current) await cancelLedgerSigningView(view).catch(() => {})
    if (view?.family === 'evm' && view.transactionId && !terminal.current)
      await swapApprovalContinuationClient.clear(view.transactionId).catch(() => {})
    terminal.current = true
    window.close()
  }
  const sign = async (transport: LedgerTransport, knownDevice?: DiscoveredDevice) => {
    if (!view || signing.current || terminal.current || Date.now() >= view.expiresAt) return
    lastTransport.current = transport
    signing.current = true
    const controller = new AbortController()
    abort.current = controller
    setError('')
    setInteraction('hardware.openLedgerApp')
    setStep('signing')
    let stage = 'device signing'
    try {
      const device = knownDevice ?? (await discoverLedger(transport, controller.signal))
      controller.signal.throwIfAborted()
      useSettingsStore.getState().setLedgerSigningTransport(view.scope.keyDomainId, transport)
      const response = await signLedgerDeviceRequest(view.request, {
        transport,
        device,
        signal: controller.signal,
        onInteraction: () => setInteraction('hardware.confirmLedger')
      })
      controller.signal.throwIfAborted()
      stage = 'submission'
      await submitLedgerSigningView(view, response)
      terminal.current = true
      if (view.purpose) {
        window.close()
        return
      }
      if (view.family === 'evm' && view.transactionId) {
        const continuation = await swapApprovalContinuationClient
          .get(view.transactionId)
          .catch(() => null)
        if (continuation) setSwapApprovalId(view.transactionId)
      }
      setStep('success')
    } catch (cause) {
      if (terminal.current || controller.signal.aborted) return
      const diagnostic = formatHardwareSigningError(cause)
      if (isHardwareDeviceSelectionCancelled(cause)) {
        logger.info(`[Hardware signing] Ledger device selection cancelled: ${diagnostic}`)
        setLink({ status: 'manual' })
        setError({ key: 'hardware.noLedgerSelected' })
        setStep('device')
        return
      }
      logger.error(`[Hardware signing] Ledger ${stage} failed: ${diagnostic}`)
      if (stage === 'device signing' && isLedgerTransportUnavailable(cause)) {
        setLink({ status: 'manual' })
        setError({ key: 'hardware.reconnectLedger' })
        setStep('device')
        return
      }
      if (view.purpose && stage === 'device signing' && Date.now() < view.expiresAt) {
        setError(ledgerUserErrorMessage(cause) ?? { key: 'hardware.ledgerSignFailed' })
        setStep('device')
        return
      }
      setError(ledgerUserErrorMessage(cause) ?? diagnostic)
      setStep('error')
    } finally {
      signing.current = false
    }
  }
  const continueSwap = async () => {
    if (!swapApprovalId) return
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'CONTINUE_LEDGER_SWAP_IN_PANEL',
        transactionId: swapApprovalId
      })
      if (response?.result === true) {
        window.close()
        return
      }
    } catch {
      // The side panel may have been closed while the Ledger tab was active.
    }
    navigate(`/swap?resumeApproval=${encodeURIComponent(swapApprovalId)}`)
  }
  if (step === 'review' && view) {
    const network = resolveLedgerSigningNetworkPresentation(view.scope.chainId, {
      networkMode,
      chainEndpointSettings
    })
    const blocked = buildSigningSummaryReviewModel(view.summary).level === 'blocked'
    const presentation = ledgerSignConfirmPresentation(link.status, blocked)
    const evmReview = view.summary.schema.startsWith('evm.') === true
    const evmNetwork = evmReview
      ? (findBuiltinEvmNetworkConfig(networkMode, view.scope.chainId) ??
        findBuiltinEvmNetworkConfig(
          networkMode === 'mainnet' ? 'testnet' : 'mainnet',
          view.scope.chainId
        ))
      : undefined
    return (
      <SigningSummaryReview
        summary={view.summary}
        chainName={ledgerRequestDeviceApp(view.request)}
        iconChain={network.iconChain}
        networkName={network.networkName}
        accountName="Ledger"
        accountAddress={ledgerRequestAddress(view.request)}
        source={
          view.origin
            ? { kind: 'dapp', domain: new URL(view.origin).hostname, pageUrl: view.origin }
            : { kind: 'wallet' }
        }
        evmPresentation={
          evmReview
            ? {
                tokenMetadata: bundledTrustedErc20Metadata(
                  evmNetwork?.networkMode ?? networkMode,
                  view.summary.chainId
                ),
                ...(view.displayTokenMetadata
                  ? { displayTokenMetadata: view.displayTokenMetadata }
                  : {}),
                ...(evmNetwork
                  ? {
                      nativeCurrency: {
                        symbol: evmNetwork.nativeCurrency.symbol,
                        decimals: evmNetwork.nativeCurrency.decimals
                      }
                    }
                  : {})
              }
            : undefined
        }
        typedDataJson={
          view.request.kind === 'typed-data' ? JSON.stringify(view.request.typedData) : undefined
        }
        walletTitle={purposeTitle}
        confirmLabel={presentation.label ? t('hardware.connectLedger') : undefined}
        confirmLoading={presentation.loading}
        onReject={() => void close()}
        onConfirm={() => {
          if (presentation.action === 'sign' && link.status === 'ready') {
            void sign(link.transport, link.device)
            return
          }
          if (presentation.action === 'manual') {
            setError('')
            setStep('device')
          }
        }}
      />
    )
  }
  return (
    <div className="page-container page-container--tab">
      <PageHeader title={purposeTitle ?? t('hardware.signWith', { device: 'Ledger' })} />
      {step === 'loading' ? (
        <div
          role="status"
          aria-label={t('hardware.loadingRequest')}
          className="page-content space-y-5 pt-5"
        >
          <div className="flex flex-col items-center gap-3">
            <Skeleton className="size-12 rounded-full" />
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-3 w-24" />
          </div>
          <div className="space-y-4 rounded-lg bg-card p-4">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
          <div className="space-y-4 rounded-lg bg-card p-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
      ) : (
        <div className="page-content flex flex-col items-center justify-center gap-4 text-center">
          {step === 'signing' && (
            <Icon icon="lucide:loader-2" width={32} className="animate-spin text-primary" />
          )}
          {step === 'device' && view && (
            <>
              <Icon icon="lucide:usb" width={32} />
              <p>{t('hardware.openApp', { app: ledgerRequestDeviceApp(view.request) })}</p>
              {error && (
                <p role="alert" className="text-sm text-danger">
                  {errorText}
                </p>
              )}
              {view.request.kind === 'bip322-simple' && (
                <p className="text-sm text-muted">{t('hardware.zeroAmount')}</p>
              )}
            </>
          )}
          {step === 'signing' && view && (
            <p>{t(interaction, { app: ledgerRequestDeviceApp(view.request) })}</p>
          )}
          {step === 'success' && (
            <>
              <Icon icon="lucide:check-circle-2" width={32} className="text-primary" />
              <p>{t('hardware.signatureSubmitted')}</p>
            </>
          )}
          {step === 'error' && (
            <>
              <Icon icon="lucide:alert-triangle" width={32} className="text-warning" />
              <p role="alert" className="text-sm">
                {errorText}
              </p>
            </>
          )}
        </div>
      )}
      <div className="page-footer space-y-2">
        {step === 'success' && swapApprovalId && (
          <Button className="w-full" onClick={() => void continueSwap()}>
            {t('activity.continueSwap')}
          </Button>
        )}
        {step === 'error' && deviceBusy && (
          <Button className="w-full" onClick={() => void sign(lastTransport.current)}>
            {t('common.retry')}
          </Button>
        )}
        {step === 'device' && (
          <>
            <Button className="w-full" onClick={() => void sign('usb')}>
              {t('hardware.connectUsb')}
            </Button>
            <Button className="w-full" variant="outline" onClick={() => void sign('bluetooth')}>
              {t('hardware.connectBluetooth')}
            </Button>
          </>
        )}
        <Button
          className="w-full"
          variant={step === 'success' ? 'default' : 'outline'}
          onClick={() => void close()}
        >
          {step === 'success' || step === 'error' ? t('common.close') : t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}
