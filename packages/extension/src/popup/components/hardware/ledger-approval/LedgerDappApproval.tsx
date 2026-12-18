import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation, type Translator } from '@/i18n'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import {
  SigningSummaryReview,
  type SigningSummaryReviewProps
} from '@/popup/components/signing/SigningSummaryReview'
import { useSettingsStore } from '@/store/settings-store'
import {
  initialLedgerApprovalState,
  ledgerApprovalAppName,
  ledgerApprovalChooserRequested,
  ledgerApprovalHandoff,
  ledgerApprovalView,
  ledgerConnectSheetCopy,
  reduceLedgerApproval,
  type LedgerApprovalBlock,
  type LedgerApprovalRead,
  type LedgerApprovalState
} from '@/popup/services/ledger-approval-status'

type LedgerApprovalDevice = typeof import('@/popup/services/ledger-approval-device')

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
  tRef.current = t
  onApproveRef.current = onApprove
  onApproveExternalRef.current = onApproveExternal
  onRejectRef.current = onReject
  onSigningChangeRef.current = onSigningChange

  function dispatch(event: Parameters<typeof reduceLedgerApproval>[1]): LedgerApprovalState {
    const next = reduceLedgerApproval(stateRef.current, event)
    stateRef.current = next
    setState(next)
    return next
  }

  const presentation = ledgerApprovalView(state, 'Confirm')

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
      if (type === 'LEDGER_INLINE_FAILED') {
        const text = Reflect.get(message, 'message')
        setInlineError(
          typeof text === 'string' && text.trim()
            ? text
            : tRef.current('ledgerApproval.signingCouldNotStart')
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
      void readDevice(false).then(result => {
        if (!result || lifetime.current.signal.aborted) return
        if (stateRef.current.phase === 'signing' || stateRef.current.phase === 'rechecking') return
        dispatch({ type: 'read', cause: 'post-plug', read: result.read })
      })
    }
    const hid = (navigator as Navigator & { hid?: EventTarget }).hid
    const onConnect = () => {
      // The read selects the sheet. hid-connect would clear it before the probe returns.
      followUsbRead()
    }
    const onDisconnect = () => {
      lifetime.current.abort()
      lifetime.current = new AbortController()
      if (stateRef.current.phase === 'signing') {
        // Aborting the sign returns no outcome. This event opens the connect sheet
        // in place of the review footer.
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
    // The listener is registered once, before Confirm sends the approval result.
  }, [approvalRequestId, expectedApp])

  async function deviceApi(): Promise<LedgerApprovalDevice> {
    return import('@/popup/services/ledger-approval-device')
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
      const client = await import('@/popup/services/ledger-signing-client')
      const view = await client.loadLedgerSigningView({ requestId: signingRequest })
      await client.submitLedgerSigningView(view, result.response)
      useSettingsStore.getState().setLedgerSigningTransport(walletId, APPROVAL_TRANSPORT)
      window.close()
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
    // The dApp approval is already accepted. A later Confirm, after the device
    // rejected the payload or the transport dropped, signs that same request again.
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

  async function openExpectedApp(): Promise<void> {
    setSheetBusy(true)
    try {
      const api = await deviceApi()
      const read = await api.openLedgerApprovalApp({
        transport: APPROVAL_TRANSPORT,
        device: deviceRef.current,
        expectedApp,
        signal: lifetime.current.signal
      })
      dispatch({ type: 'read', cause: 'retry', read })
    } finally {
      setSheetBusy(false)
    }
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
        // handleDecision closes the window when the external approval succeeds.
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
          // Later probes need a live signal after the failed handoff stays on this sheet.
          lifetime.current = new AbortController()
          setInlineError(
            typeof reported === 'string' && reported.trim()
              ? reported
              : tRef.current('ledgerApproval.signingCouldNotStart')
          )
          return
        }
        window.close()
      } catch (error) {
        lifetime.current = new AbortController()
        setInlineError(
          error instanceof Error && error.message.trim()
            ? error.message
            : tRef.current('ledgerApproval.signingCouldNotStart')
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
    inlineError && state.sheet === null ? (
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
      <LedgerApprovalSheet
        state={state}
        expectedApp={expectedApp}
        busy={sheetBusy}
        onContinue={() => void continueConnect()}
        onRetry={() => void retryConnection()}
        onSignAgain={() => void signAgain()}
        onOpenApp={() => void openExpectedApp()}
        onHandoff={() => void handoffToSignTab()}
        onReject={() => void reject()}
        error={inlineError}
      />
    </>
  )
}

function LedgerApprovalSheet({
  state,
  expectedApp,
  busy,
  onContinue,
  onRetry,
  onSignAgain,
  onOpenApp,
  onHandoff,
  onReject,
  error
}: {
  readonly state: LedgerApprovalState
  readonly expectedApp: string
  readonly busy: boolean
  readonly onContinue: () => void
  readonly onRetry: () => void
  readonly onSignAgain: () => void
  readonly onOpenApp: () => void
  readonly onHandoff: () => void
  readonly onReject: () => void
  readonly error: string | null
}) {
  const { t } = useTranslation()
  const sheet = state.sheet
  if (!sheet) return null
  const primary =
    sheet === 'connect'
      ? { label: t('ledgerApproval.continue'), action: onContinue }
      : sheet === 'blind-signing'
        ? { label: t('ledgerApproval.reconnect'), action: onSignAgain }
        : sheet === 'locked'
          ? { label: t('ledgerApproval.reconnect'), action: onRetry }
          : blockedPrimary(state.phase === 'blocked' ? state.block : null, expectedApp, t, {
              onOpenApp,
              onHandoff,
              onRetry
            })
  let title: string
  let description: ReactNode
  if (sheet === 'connect') {
    const connectCopy = ledgerConnectSheetCopy()
    title = t(connectCopy.title)
    description = (
      <DialogDescription asChild>
        <div className="flex flex-col gap-2">
          <p>{t(connectCopy.intro)}</p>
          <ul className="list-disc space-y-2 pl-5">
            {connectCopy.tips.map(tip => (
              <li key={tip}>{t(tip)}</li>
            ))}
            <li>
              <Button
                type="button"
                variant="link"
                className="h-auto px-0"
                onClick={onHandoff}
                disabled={busy}
              >
                {t(connectCopy.handoff)}
              </Button>
            </li>
          </ul>
        </div>
      </DialogDescription>
    )
  } else {
    const copy = sheetCopy(state, expectedApp, t)
    title = copy.title
    description = <DialogDescription>{copy.body}</DialogDescription>
  }
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        position="bottom"
        showCloseButton={false}
        onEscapeKeyDown={event => event.preventDefault()}
        onPointerDownOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
      >
        <DialogTitle>{title}</DialogTitle>
        {description}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-col gap-2">
          <Button onClick={primary.action} isLoading={busy}>
            {primary.label}
          </Button>
          <Button variant="ghost" onClick={onReject}>
            {t('ledgerApproval.reject')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function sheetCopy(
  state: LedgerApprovalState,
  expectedApp: string,
  t: Translator
): { readonly title: string; readonly body: string } {
  if (state.sheet === 'locked') {
    return {
      title: t('ledgerApproval.unlockTitle'),
      body: t('ledgerApproval.unlockBody')
    }
  }
  if (state.sheet === 'blind-signing') {
    return {
      title: t('ledgerApproval.blindTitle'),
      body: t('ledgerApproval.blindBody', { app: expectedApp })
    }
  }
  return blockedCopy(state.phase === 'blocked' ? state.block : null, expectedApp, t)
}

function blockedCopy(
  block: LedgerApprovalBlock | null,
  expectedApp: string,
  t: Translator
): { readonly title: string; readonly body: string } {
  switch (block?.kind) {
    case 'wrong-app':
      return {
        title: t('ledgerApproval.openAppTitle', { app: block.expectedApp }),
        body: t('ledgerApproval.openAppBody', { app: block.expectedApp })
      }
    case 'app-missing':
      return {
        title: t('ledgerApproval.installTitle', { app: block.expectedApp }),
        body: t('ledgerApproval.installBody', { app: block.expectedApp })
      }
    case 'busy':
      return {
        title: t('ledgerApproval.busyTitle'),
        body: t('ledgerApproval.busyBody')
      }
    case 'multiple-devices':
      return {
        title: t('ledgerApproval.multipleTitle'),
        body: t('ledgerApproval.multipleBody')
      }
    case 'account-mismatch':
      return {
        title: t('ledgerApproval.mismatchTitle'),
        body: t('ledgerApproval.mismatchBody')
      }
    case 'invalid-data':
      return {
        title: t('ledgerApproval.invalidDataTitle'),
        body: t('ledgerApproval.invalidDataBody')
      }
    case 'failed':
      return { title: t('ledgerApproval.failedTitle'), body: block.message }
    default:
      return {
        title: t('ledgerApproval.attentionTitle'),
        body: t('ledgerApproval.attentionBody', { app: expectedApp })
      }
  }
}

function blockedPrimary(
  block: LedgerApprovalBlock | null,
  expectedApp: string,
  t: Translator,
  actions: {
    readonly onOpenApp: () => void
    readonly onHandoff: () => void
    readonly onRetry: () => void
  }
): { readonly label: string; readonly action: () => void } {
  if (block?.kind === 'wrong-app') {
    return {
      label: t('ledgerApproval.openAppAction', { app: block.expectedApp || expectedApp }),
      action: actions.onOpenApp
    }
  }
  if (block?.kind === 'app-missing' || block?.kind === 'account-mismatch') {
    return { label: t('ledgerApproval.signWithLedger'), action: actions.onHandoff }
  }
  return { label: t('ledgerApproval.reconnect'), action: actions.onRetry }
}
