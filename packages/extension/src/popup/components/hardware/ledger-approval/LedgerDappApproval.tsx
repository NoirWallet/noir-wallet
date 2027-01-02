import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { presentHardwareError } from '@/services/hardware/signing-error'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import {
  SigningSummaryReview,
  type SigningSummaryReviewProps
} from '@/popup/components/signing/SigningSummaryReview'
import { LedgerDeviceSheets } from '@/popup/components/hardware/ledger-approval/LedgerDeviceSheets'
import { LedgerSignDrawer } from '@/popup/components/hardware/ledger-approval/LedgerSignDrawer'
import { useSettingsStore } from '@/store/settings-store'
import {
  initialLedgerAppAutoOpenEpisode,
  initialLedgerApprovalState,
  ledgerApprovalAppName,
  ledgerApprovalChooserRequested,
  ledgerApprovalHandoff,
  ledgerApprovalView,
  reduceLedgerAppAutoOpen,
  reduceLedgerApproval,
  type LedgerAppAutoOpenEpisode,
  type LedgerApprovalRead,
  type LedgerApprovalState
} from '@/services/hardware/ledger-approval-status'
import { ledgerSigningStepTitle } from '@/services/hardware/ledger-signing-step-title'

type LedgerApprovalDevice = typeof import('@/services/hardware/ledger-approval-device')

const POLL_MS = 3000

const APPROVAL_TRANSPORT = 'usb'

export function LedgerDappApproval({
  review,
  walletId,
  network,
  requestId: approvalRequestId,
  onSigningChange,
  onApprove,
  onApproveExternal,
  onReject
}: {
  readonly review: SigningSummaryReviewProps
  readonly walletId: string
  readonly network: 'mainnet' | 'testnet'
  readonly requestId: string
  readonly onSigningChange?: (signing: boolean) => void
  readonly onApprove: () => Promise<boolean>
  readonly onApproveExternal: (onFailure: (message: string) => void) => Promise<boolean>
  readonly onReject: () => Promise<boolean>
}) {
  const expectedApp = ledgerApprovalAppName(review.summary.schema, network)
  const [state, setState] = useState<LedgerApprovalState>(initialLedgerApprovalState)
  const [sheetBusy, setSheetBusy] = useState(false)
  const [inlineError, setInlineError] = useState<string | null>(null)
  const [openAppRejected, setOpenAppRejected] = useState(false)
  const stateRef = useRef(state)
  const deviceRef =
    useRef<Awaited<ReturnType<LedgerApprovalDevice['probeLedgerApprovalDevice']>>['device']>(
      undefined
    )
  const approvalSent = useRef(false)
  const signingRequestId = useRef<string | null>(null)
  const signingStarted = useRef(false)
  const signingFlight = useRef(false)
  const handoffFlight = useRef(false)
  const closing = useRef(false)
  const onApproveRef = useRef(onApprove)
  const onApproveExternalRef = useRef(onApproveExternal)
  const onRejectRef = useRef(onReject)
  const onSigningChangeRef = useRef(onSigningChange)
  const { t } = useTranslation()
  const tRef = useRef(t)
  const lifetime = useRef<AbortController>(new AbortController())
  const autoOpenEpisode = useRef<LedgerAppAutoOpenEpisode>(initialLedgerAppAutoOpenEpisode())
  const openAppFlight = useRef<{
    readonly signal: AbortSignal
    readonly promise: Promise<void>
  } | null>(null)
  tRef.current = t
  onApproveRef.current = onApprove
  onApproveExternalRef.current = onApproveExternal
  onRejectRef.current = onReject
  onSigningChangeRef.current = onSigningChange

  function dispatch(event: Parameters<typeof reduceLedgerApproval>[1]): LedgerApprovalState {
    const next = reduceLedgerApproval(stateRef.current, event)
    stateRef.current = next
    setState(next)
    if (event.type === 'sign' && event.outcome.kind === 'rejected-on-device') {
      setInlineError(tRef.current('signing.rejected'))
    }
    if (!(next.phase === 'blocked' && next.block.kind === 'wrong-app')) {
      setOpenAppRejected(false)
    }
    considerAutoOpenApp(next)
    return next
  }

  function considerAutoOpenApp(state: LedgerApprovalState): void {
    const reduced = reduceLedgerAppAutoOpen(autoOpenEpisode.current, { type: 'state', state })
    autoOpenEpisode.current = reduced.episode
    if (!reduced.shouldOpen || !reduced.episode.expectedApp) return
    autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
      type: 'attempted'
    }).episode
    void openExpectedApp()
  }

  const presentation = ledgerApprovalView(state, t('common.confirm'))

  useEffect(() => {
    onSigningChangeRef.current?.(state.phase === 'signing')
  }, [state.phase])

  useEffect(() => {
    lifetime.current = new AbortController()
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object') return
      const type = Reflect.get(message, 'type')
      if (type === 'LEDGER_INLINE_SIGNING') {
        const signingRequest = Reflect.get(message, 'requestId')
        if (typeof signingRequest !== 'string' || signingRequest.length === 0) return
        signingRequestId.current = signingRequest
        signingStarted.current = true
        void signRequest(signingRequest)
        return
      }
      if (type === 'INLINE_SIGNING_FAILED') {
        const text = Reflect.get(message, 'message')
        setInlineError(
          presentHardwareError(text, tRef.current, 'ledgerApproval.signingCouldNotStart')
        )
        dispatch({ type: 'approve-cancelled' })
        return
      }
      if (type === 'LEDGER_SIGNING_CANCELLED') {
        const cancelledId = Reflect.get(message, 'requestId')
        if (
          typeof cancelledId === 'string' &&
          signingRequestId.current &&
          cancelledId !== signingRequestId.current
        ) {
          return
        }
        if (closing.current || signingStarted.current) {
          window.close()
          return
        }
        setInlineError(tRef.current('ledgerApproval.signingCancelled'))
        dispatch({ type: 'approve-cancelled' })
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    void (async () => {
      const result = await readDevice(false)
      if (!result || lifetime.current.signal.aborted) return
      dispatch({ type: 'read', cause: 'mount', read: result.read })
    })()
    const poll = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (openAppFlight.current) return
      const phase = stateRef.current.phase
      if (phase === 'signing' || phase === 'rechecking') return
      void readDevice(false, { skipWhenBusy: true }).then(result => {
        if (!result || lifetime.current.signal.aborted) return
        if (stateRef.current.phase === 'signing' || stateRef.current.phase === 'rechecking') return
        dispatch({ type: 'read', cause: 'poll', read: result.read })
      })
    }, POLL_MS)
    const followUsbRead = () => {
      if (stateRef.current.phase === 'signing' || stateRef.current.phase === 'rechecking') return
      autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
        type: 'usb-replug'
      }).episode
      void readDevice(false).then(result => {
        if (!result || lifetime.current.signal.aborted) return
        if (stateRef.current.phase === 'signing' || stateRef.current.phase === 'rechecking') return
        dispatch({ type: 'read', cause: 'post-plug', read: result.read })
      })
    }
    const hid = (navigator as Navigator & { hid?: EventTarget }).hid
    const onConnect = () => {
      followUsbRead()
    }
    const onDisconnect = () => {
      lifetime.current.abort()
      lifetime.current = new AbortController()
      if (stateRef.current.phase === 'signing') {
        dispatch({ type: 'hid-disconnect' })
        return
      }
      followUsbRead()
    }
    hid?.addEventListener('connect', onConnect)
    hid?.addEventListener('disconnect', onDisconnect)
    return () => {
      window.clearInterval(poll)
      chrome.runtime.onMessage.removeListener(listener)
      hid?.removeEventListener('connect', onConnect)
      hid?.removeEventListener('disconnect', onDisconnect)
      lifetime.current.abort()
    }
  }, [approvalRequestId, expectedApp])

  async function deviceApi(): Promise<LedgerApprovalDevice> {
    return import('@/services/hardware/ledger-approval-device')
  }

  async function readDevice(
    requestChooser: boolean,
    options?: { readonly skipWhenBusy?: boolean }
  ): Promise<{
    readonly read: LedgerApprovalRead
    readonly device?: NonNullable<typeof deviceRef.current>
  } | null> {
    const signal = lifetime.current.signal
    try {
      const api = await deviceApi()
      if (options?.skipWhenBusy && (await api.ledgerApprovalSessionBusy())) return null
      const result = await api.probeLedgerApprovalDevice({
        transport: APPROVAL_TRANSPORT,
        expectedApp,
        signal,
        requestChooser
      })
      if (signal.aborted) return null
      if (result.device) deviceRef.current = result.device
      if (result.read.status !== 'wrong-app') setOpenAppRejected(false)
      return result
    } catch {
      return signal.aborted ? null : { read: { status: 'disconnected' } }
    }
  }

  async function signRequest(signingRequest: string): Promise<void> {
    if (signingFlight.current) return
    signingFlight.current = true
    const signal = lifetime.current.signal
    const api = await deviceApi()
    try {
      const result = await api.signLedgerApprovalPayload({
        requestId: signingRequest,
        transport: APPROVAL_TRANSPORT,
        device: deviceRef.current,
        expectedApp,
        signal
      })
      if (signal.aborted) return
      if ('outcome' in result) {
        dispatch({ type: 'sign', outcome: result.outcome })
        return
      }
      const client = await import('@/services/hardware/ledger-signing-client')
      const view = await client.loadLedgerSigningView({ requestId: signingRequest })
      await client.submitLedgerSigningView(view, result.response)
      signingFlight.current = false
      useSettingsStore.getState().setLedgerSigningTransport(walletId, APPROVAL_TRANSPORT)
    } catch (error) {
      if (signal.aborted) return
      dispatch({
        type: 'sign',
        outcome: api.ledgerApprovalSignOutcome(error, { reviewedPayload: false, expectedApp })
      })
    } finally {
      signingFlight.current = false
    }
  }

  async function approveAndWait(): Promise<void> {
    dispatch({ type: 'press' })
    const result = await readDevice(false)
    if (!result) {
      dispatch({ type: 'approve-cancelled' })
      return
    }
    const next = dispatch({ type: 'read', cause: 'confirm', read: result.read })
    if (next.phase !== 'signing') return
    if (approvalSent.current) {
      const signingRequest = signingRequestId.current
      if (!signingRequest) {
        dispatch({ type: 'approve-cancelled' })
        return
      }
      await signRequest(signingRequest)
      return
    }
    const accepted = await onApproveRef.current()
    if (!accepted) {
      dispatch({ type: 'approve-cancelled' })
      return
    }
    approvalSent.current = true
  }

  async function onPrimary(): Promise<void> {
    if (stateRef.current.phase === 'signing' || stateRef.current.phase === 'rechecking') return
    setInlineError(null)
    if (stateRef.current.phase === 'ready') {
      await approveAndWait()
      return
    }
    dispatch({ type: 'press' })
  }

  async function continueConnect(): Promise<void> {
    const current = stateRef.current
    const needsPermission =
      current.phase === 'connect' && current.read.status === 'needs-permission'
    setSheetBusy(true)
    try {
      const result = await readDevice(
        ledgerApprovalChooserRequested({
          phase: current.phase,
          needsPermission
        })
      )
      if (!result) return
      dispatch({ type: 'read', cause: 'continue', read: result.read })
    } finally {
      setSheetBusy(false)
    }
  }

  async function retryConnection(): Promise<void> {
    setSheetBusy(true)
    try {
      const result = await readDevice(false)
      if (!result) return
      dispatch({ type: 'read', cause: 'retry', read: result.read })
    } finally {
      setSheetBusy(false)
    }
  }

  async function signAgain(): Promise<void> {
    const signingRequest = signingRequestId.current
    if (!signingRequest) return
    dispatch({ type: 'sign-again' })
    await signRequest(signingRequest)
  }

  function openExpectedApp(): Promise<void> {
    const signal = lifetime.current.signal
    if (openAppFlight.current?.signal === signal) return openAppFlight.current.promise
    const flight = {
      signal,
      promise: Promise.resolve()
    }
    openAppFlight.current = flight
    setOpenAppRejected(false)
    flight.promise = (async () => {
      setSheetBusy(true)
      try {
        const api = await deviceApi()
        const attempt = await api.openLedgerApprovalApp({
          transport: APPROVAL_TRANSPORT,
          device: deviceRef.current,
          expectedApp,
          signal
        })
        if (signal.aborted || lifetime.current.signal !== signal) return
        setOpenAppRejected(attempt.refused)
        if (attempt.read.status !== 'wrong-app') setOpenAppRejected(false)
        dispatch({ type: 'read', cause: 'retry', read: attempt.read })
      } catch {
        if (signal.aborted || lifetime.current.signal !== signal) return
        setOpenAppRejected(false)
        dispatch({ type: 'read', cause: 'retry', read: { status: 'disconnected' } })
      } finally {
        if (openAppFlight.current === flight) openAppFlight.current = null
        if (!openAppFlight.current) setSheetBusy(false)
      }
    })()
    return flight.promise
  }

  async function handoffToSignTab(): Promise<void> {
    if (handoffFlight.current) return
    handoffFlight.current = true
    setSheetBusy(true)
    try {
      const decision = ledgerApprovalHandoff({
        approved: approvalSent.current,
        requestId: signingRequestId.current
      })
      if (decision.kind === 'pending') {
        setInlineError(tRef.current('ledgerApproval.signingCouldNotStart'))
        return
      }
      if (decision.kind === 'external') {
        let failure: string | null = null
        const accepted = await onApproveExternalRef.current(message => {
          failure = message
        })
        if (!accepted && failure) setInlineError(failure)
        else if (!accepted) setInlineError(tRef.current('ledgerApproval.signingCouldNotStart'))
        return
      }
      lifetime.current.abort()
      try {
        const response: unknown = await chrome.runtime.sendMessage({
          type: 'OPEN_LEDGER_SIGNING_TAB',
          requestId: decision.requestId
        })
        const reported =
          response && typeof response === 'object' ? Reflect.get(response, 'error') : undefined
        const accepted =
          !!response &&
          typeof response === 'object' &&
          !reported &&
          Reflect.get(response, 'result') != null
        if (!accepted) {
          lifetime.current = new AbortController()
          setInlineError(
            presentHardwareError(reported, tRef.current, 'ledgerApproval.signingCouldNotStart')
          )
          return
        }
        window.close()
      } catch (error) {
        lifetime.current = new AbortController()
        setInlineError(
          presentHardwareError(error, tRef.current, 'ledgerApproval.signingCouldNotStart')
        )
      }
    } finally {
      handoffFlight.current = false
      setSheetBusy(false)
    }
  }

  async function reject(): Promise<void> {
    const signingRequest = signingRequestId.current
    if (approvalSent.current && signingRequest) {
      closing.current = true
      await chrome.runtime
        .sendMessage({ type: 'CANCEL_LEDGER_SIGNING_REQUEST', requestId: signingRequest })
        .catch(() => {})
      window.close()
      return
    }
    await onRejectRef.current()
  }

  const notice =
    inlineError && state.sheet === null && state.phase !== 'signing' ? (
      <>
        {review.notice}
        <p className="text-sm text-destructive" role="alert">
          {inlineError}
        </p>
      </>
    ) : (
      review.notice
    )

  return (
    <>
      <SigningSummaryReview
        {...review}
        notice={notice}
        isSubmitting={false}
        confirmLabel={
          presentation.primary === 'connect' ? t('ledgerApproval.connectLedger') : undefined
        }
        confirmLoading={presentation.loading}
        footerNote={presentation.signing ? t('ledgerApproval.reviewOnDevice') : undefined}
        onConfirm={() => void onPrimary()}
        onReject={() => void reject()}
      />
      <LedgerSignDrawer
        open={state.phase === 'signing'}
        steps={[
          {
            id: approvalRequestId,
            title: ledgerSigningStepTitle(review.summary, {
              evmPresentation: review.evmPresentation,
              t
            }),
            network: expectedApp,
            status: state.phase === 'signing' ? 'signing' : 'waiting'
          }
        ]}
        error={state.sheet === null ? inlineError : null}
        onClose={() => void reject()}
      />
      <LedgerDeviceSheets
        state={state}
        expectedApp={expectedApp}
        busy={sheetBusy}
        onContinue={() => void continueConnect()}
        onRetry={() => void retryConnection()}
        onSignAgain={() => void signAgain()}
        onOpenApp={() => {
          autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
            type: 'retry'
          }).episode
          autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
            type: 'attempted'
          }).episode
          void openExpectedApp()
        }}
        onHandoff={() => void handoffToSignTab()}
        onReject={() => void reject()}
        error={inlineError}
        openAppRejected={openAppRejected}
      />
    </>
  )
}
