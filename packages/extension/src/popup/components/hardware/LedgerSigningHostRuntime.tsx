import { trackHardwareBroadcast } from '@/popup/services/zcash-transaction-completion'
import { zcashSubmissionFailure } from '@/core/zcash/wallet-rpc-errors'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { TimeoutError, withTimeout } from '@/lib/async-utils'
import { waitForHardwareSignResult } from '@/lib/hardware-sign-result'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { LedgerDeviceSheets } from '@/popup/components/hardware/ledger-approval/LedgerDeviceSheets'
import { LedgerSignDrawer } from '@/popup/components/hardware/ledger-approval/LedgerSignDrawer'
import {
  initialLedgerAppAutoOpenEpisode,
  initialLedgerApprovalState,
  ledgerApprovalAppName,
  ledgerApprovalChooserRequested,
  reduceLedgerAppAutoOpen,
  reduceLedgerApproval,
  type LedgerAppAutoOpenEpisode,
  type LedgerApprovalRead,
  type LedgerApprovalState
} from '@/popup/services/ledger-approval-status'
import {
  ledgerSigningEvmPresentation,
  ledgerSigningStepTitle
} from '@/popup/services/ledger-signing-step-title'
import {
  applyLedgerWalletSession,
  cancelLedgerWalletSession,
  completeLedgerWalletWork,
  completeRemoteLedgerWalletWork,
  enqueueCoordinatorLedgerWork,
  enqueueIncognitoLedgerWork,
  failLedgerWalletWork,
  getLedgerWalletSession,
  ledgerClusterSigningLocked,
  ledgerInlineHostMatches,
  listLedgerWalletWork,
  readLedgerWalletWork,
  rememberLedgerInlineRequest,
  retitleLedgerWalletStep,
  subscribeLedgerWalletSession,
  takeLedgerInlineRequests,
  type LedgerHostBinding,
  type LedgerWalletWork
} from '@/popup/services/ledger-wallet-session'
import { confirmLedgerEvmIncognitoAccounts } from '@/lib/ledger/evm'
import { checkLedgerNearIncognito } from '@/lib/ledger/near'
import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { loadLedgerSigningView } from '@/popup/services/ledger-signing-view'
import { resolveLedgerSigningNetworkPresentation } from '@/popup/services/ledger-signing-network'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'

type LedgerApprovalDevice = typeof import('@/popup/services/ledger-approval-device')

const POLL_MS = 3000
const DEVICE_READ_BOUND_MS = 4000
const USB = 'usb' as const

function originHash(submission: {
  readonly graph?: {
    readonly segments: readonly {
      readonly role: string
      readonly evidence?: { readonly transactionHash?: string }
    }[]
  }
}): string | undefined {
  return submission.graph?.segments.find(segment => segment.role === 'origin')?.evidence
    ?.transactionHash
}

export function LedgerSigningHostRuntime({ walletId }: { readonly walletId: string }) {
  const { t } = useTranslation()
  const networkMode = useWalletStore(state => state.currentNetwork)
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const [session, setSession] = useState(getLedgerWalletSession)
  const [approval, setApproval] = useState<LedgerApprovalState>(initialLedgerApprovalState)
  const [sheetBusy, setSheetBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openAppRejected, setOpenAppRejected] = useState(false)
  const [host, setHost] = useState<LedgerHostBinding | null>(null)
  const [expectedApp, setExpectedApp] = useState<string | null>(null)
  const [handoffActive, setHandoffActive] = useState(false)
  const approvalRef = useRef(approval)
  const deviceRef =
    useRef<Awaited<ReturnType<LedgerApprovalDevice['probeLedgerApprovalDevice']>>['device']>(
      undefined
    )
  const lifetime = useRef(new AbortController())
  const signingFlight = useRef(false)
  const expectedAppRef = useRef<string | null>(null)
  const autoOpenEpisode = useRef<LedgerAppAutoOpenEpisode>(initialLedgerAppAutoOpenEpisode())
  const openAppFlight = useRef<{
    readonly signal: AbortSignal
    readonly promise: Promise<void>
  } | null>(null)
  const hostRef = useRef<LedgerHostBinding | null>(null)
  const handoffRef = useRef<{ readonly workId: string; readonly tabId?: number } | null>(null)
  const approvalWaiters = useRef<Array<() => void>>([])
  const settleRemoteHandoffRef = useRef<(hash?: string) => void>(() => {})
  const failRemoteHandoffRef = useRef<(reason: string) => void>(() => {})
  approvalRef.current = approval
  hostRef.current = host

  function dispatch(event: Parameters<typeof reduceLedgerApproval>[1]): LedgerApprovalState {
    const next = reduceLedgerApproval(approvalRef.current, event)
    approvalRef.current = next
    setApproval(next)
    if (!(next.phase === 'blocked' && next.block.kind === 'wrong-app')) {
      setOpenAppRejected(false)
    }
    while (approvalWaiters.current.length > 0) approvalWaiters.current.pop()?.()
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
    void openApprovalApp()
  }

  function openApprovalApp(): Promise<void> {
    const signal = lifetime.current.signal
    if (openAppFlight.current?.signal === signal) return openAppFlight.current.promise
    const expected = autoOpenEpisode.current.expectedApp ?? expectedAppRef.current
    if (!expected) return Promise.resolve()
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
          transport: USB,
          device: deviceRef.current,
          expectedApp: expected,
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

  function rememberExpectedApp(app: string): void {
    expectedAppRef.current = app
    setExpectedApp(app)
  }

  function resetApproval(): void {
    const next = initialLedgerApprovalState()
    approvalRef.current = next
    setApproval(next)
    expectedAppRef.current = null
    setExpectedApp(null)
    autoOpenEpisode.current = initialLedgerAppAutoOpenEpisode()
    setError(null)
    setOpenAppRejected(false)
    while (approvalWaiters.current.length > 0) approvalWaiters.current.pop()?.()
  }

  function clearHandoff(): void {
    handoffRef.current = null
    setHandoffActive(false)
  }

  function settleRemoteHandoff(hash?: string): void {
    const current = handoffRef.current
    if (!current) return
    completeRemoteLedgerWalletWork(current.workId, hash)
    clearHandoff()
    resetApproval()
  }

  function failRemoteHandoff(reason: string): void {
    const current = handoffRef.current
    if (!current) return
    const workId = current.workId
    clearHandoff()
    try {
      applyLedgerWalletSession({ type: 'failed', id: workId })
    } catch {}
    failLedgerWalletWork(workId, new Error(reason))
    resetApproval()
  }
  settleRemoteHandoffRef.current = settleRemoteHandoff
  failRemoteHandoffRef.current = failRemoteHandoff

  function waitForApprovalChange(): Promise<void> {
    return new Promise(resolve => {
      approvalWaiters.current.push(resolve)
    })
  }

  useEffect(() => subscribeLedgerWalletSession(() => setSession(getLedgerWalletSession())), [])

  useEffect(() => {
    let cancelled = false
    void chrome.runtime
      .sendMessage({ type: 'REGISTER_LEDGER_WALLET_HOST' })
      .then(response => {
        if (cancelled || !response || typeof response !== 'object') return
        const result = Reflect.get(response, 'result')
        if (!result || typeof result !== 'object') return
        const tabId = Reflect.get(result, 'hostTabId')
        const documentId = Reflect.get(result, 'hostDocumentId')
        if (typeof tabId === 'number') setHost({ kind: 'tab', tabId })
        else if (typeof documentId === 'string') setHost({ kind: 'document', documentId })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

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
    const expected = expectedAppRef.current
    if (!expected) return null
    const signal = lifetime.current.signal
    try {
      const api = await deviceApi()
      if (options?.skipWhenBusy && (await api.ledgerApprovalSessionBusy())) return null
      const result = await api.probeLedgerApprovalDevice({
        transport: USB,
        expectedApp: expected,
        signal,
        requestChooser
      })
      if (signal.aborted || expectedAppRef.current !== expected) return null
      if (result.device) deviceRef.current = result.device
      if (result.read.status !== 'wrong-app') setOpenAppRejected(false)
      return result
    } catch {
      if (signal.aborted || expectedAppRef.current !== expected) return null
      return { read: { status: 'disconnected' } }
    }
  }

  async function readDeviceBounded(requestChooser: boolean): Promise<{
    readonly read: LedgerApprovalRead
    readonly device?: NonNullable<typeof deviceRef.current>
  } | null> {
    try {
      return await withTimeout(
        readDevice(requestChooser),
        DEVICE_READ_BOUND_MS,
        'Ledger device read'
      )
    } catch (cause) {
      if (cause instanceof TimeoutError) return { read: { status: 'busy' } }
      throw cause
    }
  }

  async function confirmLedgerDevice(): Promise<boolean> {
    let phase = approvalRef.current.phase
    if (phase === 'signing') return true
    if (phase === 'idle') {
      const probed = await readDeviceBounded(false)
      if (!probed) return false
      dispatch({ type: 'read', cause: 'poll', read: probed.read })
    }
    phase = approvalRef.current.phase
    if (phase !== 'ready' && phase !== 'signing') {
      return false
    }
    if (phase === 'ready') {
      dispatch({ type: 'press' })
      const probed = await readDeviceBounded(false)
      if (!probed) return false
      dispatch({ type: 'read', cause: 'confirm', read: probed.read })
    }
    return approvalRef.current.phase === 'signing'
  }

  async function signCoordinator(
    work: Extract<LedgerWalletWork, { kind: 'coordinator' }>
  ): Promise<void> {
    const api = await deviceApi()
    const expected = expectedAppRef.current
    if (!expected) throw new Error('Ledger signing did not complete')
    const result = await api.signLedgerApprovalPayload({
      requestId: work.requestId,
      transport: USB,
      device: deviceRef.current,
      expectedApp: expected,
      signal: lifetime.current.signal
    })
    if ('outcome' in result) {
      dispatch({ type: 'sign', outcome: result.outcome })
      throw Object.assign(new Error('Ledger signing did not complete'), {
        ledgerOutcome: true,
        outcome: result.outcome
      })
    }
    const client = await import('@/popup/services/ledger-signing-client')
    const view = await client.loadLedgerSigningView({ requestId: work.requestId })
    await client.submitLedgerSigningView(view, result.response)
    useSettingsStore.getState().setLedgerSigningTransport(walletId, USB)
  }

  async function signDurable(
    work: Extract<LedgerWalletWork, { kind: 'durable' }>
  ): Promise<string | undefined> {
    const client = await import('@/popup/services/ledger-signing-client')
    const view = await client.loadLedgerSigningView({
      transactionId: work.transactionId,
      family: work.family
    })
    const expected = expectedAppRef.current
    const device =
      deviceRef.current ??
      (
        await (
          await deviceApi()
        ).probeLedgerApprovalDevice({
          transport: USB,
          expectedApp: expected ?? ledgerApprovalAppName(`${work.family}.`, networkMode),
          requestChooser: false
        })
      ).device
    if (!device) throw new Error('Ledger device disconnected')
    const response = await client.signLedgerDeviceRequest(view.request, {
      transport: USB,
      device,
      signal: lifetime.current.signal
    })
    const submission = await client.submitLedgerSigningView(view, response)
    useSettingsStore.getState().setLedgerSigningTransport(walletId, USB)
    return submission && originHash(submission)
  }

  function pendingCoordinatorWork():
    | Extract<LedgerWalletWork, { kind: 'coordinator' }>
    | undefined {
    return listLedgerWalletWork().find(
      (work): work is Extract<LedgerWalletWork, { kind: 'coordinator' }> => {
        if (work.kind !== 'coordinator') return false
        const step = getLedgerWalletSession().steps.find(item => item.id === work.id)
        return step?.status === 'waiting' || step?.status === 'signing'
      }
    )
  }

  async function drainCoordinatorWorkDuringBuild(build: Promise<unknown>): Promise<void> {
    let settled = false
    void build.finally(() => {
      settled = true
    })
    while (!settled) {
      const pending = pendingCoordinatorWork()
      if (pending) {
        await processWork(pending, { nested: true })
        const stillPending = pendingCoordinatorWork()
        if (stillPending?.id === pending.id) {
          await Promise.race([
            waitForApprovalChange(),
            new Promise<void>(resolve => {
              const unsubscribe = subscribeLedgerWalletSession(() => {
                unsubscribe()
                resolve()
              })
            })
          ])
        }
        continue
      }
      await Promise.race([
        build.then(
          () => undefined,
          () => undefined
        ),
        new Promise<void>(resolve => {
          const unsubscribe = subscribeLedgerWalletSession(() => {
            unsubscribe()
            resolve()
          })
        })
      ])
    }
  }

  async function signZcash(
    work: Extract<LedgerWalletWork, { kind: 'zcash' }>
  ): Promise<string | undefined> {
    const { readHardwareSignRequest } = await import('@/lib/hardware-tab')
    const request = await readHardwareSignRequest(work.requestId)
    if (!request) throw new Error('Ledger signing was interrupted. Review this action again.')
    const build = chrome.runtime.sendMessage({
      type: 'HW_PCZT_BUILD',
      requestId: work.requestId,
      walletId: request.walletId,
      accountId: request.accountId,
      kind: request.kind,
      amount: request.amount,
      ...(request.maxTransfer === undefined ? {} : { maxTransfer: request.maxTransfer }),
      ...(request.to === undefined ? {} : { to: request.to }),
      ...(request.memo === undefined ? {} : { memo: request.memo }),
      ...(request.fundingSource === undefined ? {} : { fundingSource: request.fundingSource }),
      ...(request.marginalFeeZats === undefined
        ? {}
        : { marginalFeeZats: request.marginalFeeZats }),
      ...(request.feeQuoteId === undefined ? {} : { feeQuoteId: request.feeQuoteId })
    })
    await drainCoordinatorWorkDuringBuild(build)
    const built = await build
    if (!built?.success) throw new Error(built?.error || 'Failed to build transaction')
    if (built.vendor !== 'ledger') throw new Error('This request requires Ledger signing')
    if (typeof built.feeZats !== 'string' || !/^[1-9]\d*$/.test(built.feeZats)) {
      throw new Error('Could not prepare the transaction. Review it again.')
    }
    rememberExpectedApp('Zcash')
    if (!(await confirmLedgerDevice())) {
      throw Object.assign(new Error('Ledger device is not ready'), { ledgerOutcome: true })
    }
    const current = getLedgerWalletSession().steps.find(item => item.id === work.id)
    if (current?.status === 'waiting') {
      applyLedgerWalletSession({ type: 'signing', id: work.id })
    }
    const { parseLedgerSigningPayload, signLedgerPczt } = await import('@/lib/ledger/device')
    const payload = parseLedgerSigningPayload(built.ledgerPayload)
    const device = deviceRef.current
    if (!device) throw new Error('Ledger device disconnected')
    const signatures = await signLedgerPczt({
      transport: USB,
      payload,
      device,
      signal: lifetime.current.signal
    })
    const { buildAccountKey } = await import('@/store/account-data-store')
    const network = useWalletStore.getState().currentNetwork
    const accountKey = buildAccountKey(network, request.walletId, request.accountId)
    const wallet = useWalletStore.getState().getWallet(request.walletId)
    const account = wallet?.accounts.find(item => item.id === request.accountId)
    const addResponse = await chrome.runtime.sendMessage({
      type: 'ADD_TRANSACTION',
      accountKey,
      transaction: {
        txHash: '',
        status: 'pending',
        type: request.kind,
        amount: built.amount ?? request.amount,
        to:
          request.kind === 'shield'
            ? account?.addresses.shielded || ''
            : request.displayTo || request.to,
        from:
          request.kind === 'shield' || request.fundingSource === 'transparent'
            ? account?.addresses.transparent || ''
            : account?.addresses.shielded || '',
        fromType:
          request.kind === 'shield' || request.fundingSource === 'transparent'
            ? 'transparent'
            : 'shielded',
        memo: request.kind === 'shield' ? 'Shielding transparent funds' : request.memo || '',
        fee: formatBaseUnitDecimalAmount(built.feeZats, ZEC_DECIMALS),
        timestamp: Date.now(),
        network,
        notified: false,
        ...(request.quoteBinding ? { quoteBinding: request.quoteBinding } : {})
      }
    })
    const transactionId = addResponse?.transaction?.id
    if (typeof transactionId !== 'string') throw new Error('Failed to create transaction record')
    const submission = await chrome.runtime.sendMessage({
      type: 'SUBMIT_LEDGER_SIGNATURES',
      requestId: work.requestId,
      transactionId,
      signatures
    })
    if (!submission?.success || typeof submission.txHash !== 'string') {
      const error = new Error(submission?.error || 'Hardware transaction failed')
      if (!submission?.completionPending) {
        await chrome.runtime
          .sendMessage({
            type: 'UPDATE_TRANSACTION',
            accountKey,
            transactionId,
            updates: zcashSubmissionFailure(error)
          })
          .catch(() => {})
      }
      throw error
    }
    await trackHardwareBroadcast(
      request,
      accountKey,
      transactionId,
      submission.txHash,
      built.amount ?? request.amount
    )
    return submission.txHash as string
  }

  async function assignExpectedApp(work: LedgerWalletWork): Promise<void> {
    if (work.kind === 'coordinator') {
      const view = await loadLedgerSigningView({ requestId: work.requestId })
      rememberExpectedApp(ledgerApprovalAppName(view.summary.schema, networkMode))
      return
    }
    if (work.kind === 'durable') {
      rememberExpectedApp(
        work.family === 'bitcoin'
          ? ledgerApprovalAppName('bitcoin.psbt.v1', networkMode)
          : 'Ethereum'
      )
      return
    }
    if (work.kind === 'incognito') {
      const view = await loadLedgerIncognitoView(work.requestId)
      rememberExpectedApp(view.chain === 'near' ? 'NEAR' : 'Ethereum')
      return
    }
    rememberExpectedApp('Zcash')
  }

  async function processWork(work: LedgerWalletWork, options?: { readonly nested?: boolean }) {
    if (handoffRef.current?.workId === work.id) return
    if (!options?.nested && signingFlight.current) return
    const step = getLedgerWalletSession().steps.find(item => item.id === work.id)
    if (!step || (step.status !== 'waiting' && step.status !== 'signing')) return
    if (!options?.nested) signingFlight.current = true
    try {
      await assignExpectedApp(work)
      let hash: string | undefined
      if (work.kind === 'zcash') {
        hash = await signZcash(work)
      } else if (work.kind === 'incognito') {
        if (!(await confirmLedgerDevice())) return
        if (step.status === 'waiting') applyLedgerWalletSession({ type: 'signing', id: work.id })
        await confirmIncognito(work)
      } else {
        if (!(await confirmLedgerDevice())) return
        if (step.status === 'waiting') applyLedgerWalletSession({ type: 'signing', id: work.id })
        if (work.kind === 'coordinator') await signCoordinator(work)
        else hash = await signDurable(work)
      }
      applyLedgerWalletSession({
        type: 'confirmed',
        id: work.id,
        ...(hash ? { hash } : {})
      })
      completeLedgerWalletWork(work.id, hash)
      dispatch({ type: 'approve-cancelled' })
    } catch (cause) {
      if (handoffRef.current?.workId === work.id) return
      if (cause && typeof cause === 'object' && Reflect.get(cause, 'ledgerOutcome') === true) {
        const outcome = Reflect.get(cause, 'outcome')
        if (
          outcome &&
          typeof outcome === 'object' &&
          Reflect.get(outcome, 'kind') === 'rejected-on-device'
        ) {
          await cancelActive()
        }
        return
      }
      const api = await deviceApi()
      const outcome = api.ledgerApprovalSignOutcome(cause, {
        reviewedPayload: false,
        expectedApp: expectedAppRef.current ?? ''
      })
      dispatch({ type: 'sign', outcome })
      if (outcome.kind === 'rejected-on-device') {
        await cancelActive()
        return
      }
      if (approvalRef.current.sheet) return
      const message =
        work.kind === 'incognito'
          ? (ledgerUserErrorMessage(cause) ??
            (cause instanceof Error ? cause.message : 'Ledger Incognito confirmation failed'))
          : cause instanceof Error
            ? cause.message
            : 'Ledger signing failed'
      setError(message)
      try {
        applyLedgerWalletSession({ type: 'failed', id: work.id })
      } catch {}
      if (work.kind === 'incognito') {
        try {
          await loadLedgerIncognitoView(work.requestId)
          return
        } catch {
          failLedgerWalletWork(work.id, cause instanceof Error ? cause : new Error(message))
          return
        }
      }
      failLedgerWalletWork(work.id, cause instanceof Error ? cause : new Error(message))
    } finally {
      if (!options?.nested) signingFlight.current = false
    }
  }

  useEffect(() => {
    const pending = listLedgerWalletWork().find(work => {
      const step = getLedgerWalletSession().steps.find(item => item.id === work.id)
      return step?.status === 'waiting' || step?.status === 'signing'
    })
    if (!pending || handoffRef.current?.workId === pending.id) return
    if (approval.phase === 'ready' || approval.phase === 'signing' || approval.phase === 'idle') {
      void processWork(pending)
    }
  }, [approval.phase, session])

  async function loadLedgerIncognitoView(requestId: string) {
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
        chain: 'near' as const,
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
      chain: 'evm' as const,
      requestId,
      publicPath: String(Reflect.get(view, 'publicPath')),
      publicAddress: String(Reflect.get(view, 'publicAddress')),
      incognitoPath: String(Reflect.get(view, 'incognitoPath')),
      expiresAt: Number(Reflect.get(view, 'expiresAt'))
    }
  }

  async function submitIncognitoResponse(requestId: string, response: unknown): Promise<void> {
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

  async function confirmIncognito(
    work: Extract<LedgerWalletWork, { kind: 'incognito' }>
  ): Promise<void> {
    const view = await loadLedgerIncognitoView(work.requestId)
    const device = deviceRef.current
    if (!device) throw new Error('Ledger device disconnected')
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
          transport: USB,
          device,
          signal: lifetime.current.signal,
          onInteraction: () => {}
        },
        () => {}
      )
      await submitIncognitoResponse(work.requestId, { kind: 'ledger', verified })
      return
    }
    const accounts = await confirmLedgerEvmIncognitoAccounts(view, {
      transport: USB,
      device,
      signal: lifetime.current.signal,
      onInteraction: () => {}
    })
    await submitIncognitoResponse(work.requestId, { kind: 'ledger', ...accounts })
  }

  async function acceptIncognitoRequest(requestId: string): Promise<void> {
    if (readLedgerWalletWork(requestId)) return
    try {
      const view = await loadLedgerIncognitoView(requestId)
      const near = view.chain === 'near'
      await enqueueIncognitoLedgerWork({
        requestId,
        title: near ? t('hardware.verifyNear') : t('hardware.confirmAddress'),
        network: near ? 'NEAR' : 'Ethereum'
      })
    } catch (cause) {
      if (cause instanceof Error && /cancelled|interrupted/i.test(cause.message)) return
      await chrome.runtime
        .sendMessage({ type: 'CANCEL_LEDGER_INCOGNITO_REQUEST', requestId })
        .catch(() => {})
      setError(cause instanceof Error ? cause.message : t('hardware.confirmAddress'))
    }
  }

  async function acceptCoordinatorRequest(requestId: string): Promise<void> {
    if (readLedgerWalletWork(requestId)) return
    try {
      const view = await loadLedgerSigningView({ requestId })
      rememberExpectedApp(ledgerApprovalAppName(view.summary.schema, networkMode))
      const network = resolveLedgerSigningNetworkPresentation(view.scope.chainId, {
        networkMode,
        chainEndpointSettings
      }).networkName
      const title = ledgerSigningStepTitle(view.summary, {
        purpose: view.purpose,
        clusterTransfer: view.clusterTransfer,
        evmPresentation: ledgerSigningEvmPresentation(
          view.summary.chainId,
          networkMode,
          view.displayTokenMetadata
        ),
        t
      })
      const pending = enqueueCoordinatorLedgerWork({
        requestId,
        title,
        network,
        clusterTransfer: view.clusterTransfer
      })
      if (view.clusterTransfer) {
        for (const step of getLedgerWalletSession().steps) {
          if (step.status !== 'waiting' || !step.clusterTransfer) continue
          if (readLedgerWalletWork(step.id)) continue
          retitleLedgerWalletStep(
            step.id,
            t('hardware.clusterTransfer', {
              current: step.clusterTransfer.sequence,
              total: step.clusterTransfer.total
            })
          )
        }
      }
      await pending
    } catch (cause) {
      if (cause instanceof Error && cause.message === 'Ledger signing was cancelled') return
      setError(cause instanceof Error ? cause.message : t('ledgerApproval.signingCouldNotStart'))
    }
  }

  useEffect(() => {
    if (!host) return
    for (const pending of takeLedgerInlineRequests(host)) {
      if (pending.kind === 'incognito') void acceptIncognitoRequest(pending.requestId)
      else void acceptCoordinatorRequest(pending.requestId)
    }
  }, [chainEndpointSettings, host, networkMode, session, t])

  useEffect(() => {
    lifetime.current = new AbortController()
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object') return
      const type = Reflect.get(message, 'type')
      if (type === 'LEDGER_INLINE_SIGNING' || type === 'LEDGER_INLINE_INCOGNITO') {
        if (!ledgerInlineHostMatches(message, hostRef.current)) {
          rememberLedgerInlineRequest(message)
          return
        }
        const requestId = Reflect.get(message, 'requestId')
        if (typeof requestId !== 'string' || requestId.length === 0) return
        if (type === 'LEDGER_INLINE_INCOGNITO') void acceptIncognitoRequest(requestId)
        else void acceptCoordinatorRequest(requestId)
        return
      }
      if (type === 'INLINE_SIGNING_FAILED') {
        const text = Reflect.get(message, 'message')
        setError(
          typeof text === 'string' && text.trim() ? text : t('ledgerApproval.signingCouldNotStart')
        )
        return
      }
      if (type === 'LEDGER_SIGNING_COMPLETED') {
        const requestId = Reflect.get(message, 'requestId')
        const handoff = handoffRef.current
        if (!handoff || typeof requestId !== 'string') return
        const work = readLedgerWalletWork(handoff.workId)
        if (!work || work.kind !== 'coordinator' || work.requestId !== requestId) return
        settleRemoteHandoffRef.current()
        return
      }
      if (type === 'LEDGER_DURABLE_SIGNING_COMPLETED') {
        const family = Reflect.get(message, 'family')
        const transactionId = Reflect.get(message, 'transactionId')
        const handoff = handoffRef.current
        if (
          !handoff ||
          (family !== 'evm' && family !== 'bitcoin') ||
          typeof transactionId !== 'string'
        ) {
          return
        }
        const work = readLedgerWalletWork(handoff.workId)
        if (
          !work ||
          work.kind !== 'durable' ||
          work.family !== family ||
          work.transactionId !== transactionId
        ) {
          return
        }
        settleRemoteHandoffRef.current()
        return
      }
      if (type === 'LEDGER_INCOGNITO_COMPLETED') {
        const requestId = Reflect.get(message, 'requestId')
        const handoff = handoffRef.current
        if (!handoff || typeof requestId !== 'string') return
        const work = readLedgerWalletWork(handoff.workId)
        if (!work || work.kind !== 'incognito' || work.requestId !== requestId) return
        settleRemoteHandoffRef.current()
        return
      }
      if (type === 'LEDGER_INCOGNITO_CANCELLED') {
        const requestId = Reflect.get(message, 'requestId')
        const handoff = handoffRef.current
        if (!handoff || typeof requestId !== 'string') return
        const work = readLedgerWalletWork(handoff.workId)
        if (!work || work.kind !== 'incognito' || work.requestId !== requestId) return
        failRemoteHandoffRef.current('Ledger Incognito confirmation was cancelled')
        cancelLedgerWalletSession()
        return
      }
      if (type === 'LEDGER_SIGNING_CANCELLED') {
        cancelLedgerWalletSession()
        handoffRef.current = null
        setHandoffActive(false)
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    const onHandoffTabRemoved = (tabId: number) => {
      const handoff = handoffRef.current
      if (handoff?.tabId !== tabId) return
      // Zcash waits on waitForHardwareSignResult, which already treats tab close as cancel
      // after checking for a published success result.
      if (readLedgerWalletWork(handoff.workId)?.kind === 'zcash') return
      failRemoteHandoffRef.current('Ledger signing tab was closed')
    }
    chrome.tabs.onRemoved.addListener(onHandoffTabRemoved)
    const followUsbRead = (cause: 'mount' | 'poll' | 'post-plug') => {
      if (handoffRef.current) return
      if (!expectedAppRef.current) return
      if (approvalRef.current.phase === 'signing' || approvalRef.current.phase === 'rechecking') {
        return
      }
      if (cause === 'poll' && openAppFlight.current) return
      if (cause === 'post-plug') {
        autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
          type: 'usb-replug'
        }).episode
      }
      void readDevice(false, cause === 'poll' ? { skipWhenBusy: true } : undefined).then(result => {
        if (!result || lifetime.current.signal.aborted) return
        dispatch({ type: 'read', cause, read: result.read })
      })
    }
    followUsbRead('mount')
    const poll = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      followUsbRead('poll')
    }, POLL_MS)
    const hid = (navigator as Navigator & { hid?: EventTarget }).hid
    const onConnect = () => followUsbRead('post-plug')
    const onDisconnect = () => {
      lifetime.current.abort()
      lifetime.current = new AbortController()
      if (handoffRef.current) return
      if (approvalRef.current.phase === 'signing') {
        dispatch({ type: 'hid-disconnect' })
        return
      }
      followUsbRead('post-plug')
    }
    hid?.addEventListener('connect', onConnect)
    hid?.addEventListener('disconnect', onDisconnect)
    return () => {
      window.clearInterval(poll)
      chrome.runtime.onMessage.removeListener(listener)
      chrome.tabs.onRemoved.removeListener(onHandoffTabRemoved)
      hid?.removeEventListener('connect', onConnect)
      hid?.removeEventListener('disconnect', onDisconnect)
      lifetime.current.abort()
    }
  }, [chainEndpointSettings, networkMode, t])

  async function cancelActive(): Promise<void> {
    if (ledgerClusterSigningLocked(getLedgerWalletSession())) return
    const active = getLedgerWalletSession().steps.find(
      step => step.status === 'waiting' || step.status === 'signing' || step.status === 'failed'
    )
    const work = (active ? readLedgerWalletWork(active.id) : undefined) ?? listLedgerWalletWork()[0]
    lifetime.current.abort()
    lifetime.current = new AbortController()
    if (work?.kind === 'coordinator') {
      await chrome.runtime
        .sendMessage({ type: 'CANCEL_LEDGER_SIGNING_REQUEST', requestId: work.requestId })
        .catch(() => {})
    } else if (work?.kind === 'incognito') {
      await chrome.runtime
        .sendMessage({ type: 'CANCEL_LEDGER_INCOGNITO_REQUEST', requestId: work.requestId })
        .catch(() => {})
    } else if (work?.kind === 'durable') {
      const client = await import('@/popup/services/ledger-signing-client')
      const view = await loadLedgerSigningView({
        transactionId: work.transactionId,
        family: work.family
      }).catch(() => null)
      if (view) await client.cancelLedgerSigningView(view).catch(() => {})
    } else if (work?.kind === 'zcash') {
      const { clearHardwareSignRequest } = await import('@/lib/hardware-tab')
      await clearHardwareSignRequest(work.requestId).catch(() => {})
    }
    cancelLedgerWalletSession()
    clearHandoff()
    resetApproval()
  }

  async function handoff(): Promise<void> {
    const active = getLedgerWalletSession().steps.find(
      step => step.status === 'waiting' || step.status === 'signing'
    )
    const work = (active ? readLedgerWalletWork(active.id) : undefined) ?? listLedgerWalletWork()[0]
    if (!work || handoffRef.current) return
    handoffRef.current = { workId: work.id }
    setHandoffActive(true)
    lifetime.current.abort()
    lifetime.current = new AbortController()
    resetApproval()
    try {
      if (work.kind === 'incognito') {
        const response: unknown = await chrome.runtime.sendMessage({
          type: 'OPEN_LEDGER_INCOGNITO_TAB',
          requestId: work.requestId
        })
        const reported =
          response && typeof response === 'object' ? Reflect.get(response, 'error') : undefined
        if (typeof reported === 'string' && reported.trim()) throw new Error(reported)
        return
      }
      if (work.kind === 'coordinator') {
        const response: unknown = await chrome.runtime.sendMessage({
          type: 'OPEN_LEDGER_SIGNING_TAB',
          requestId: work.requestId
        })
        const reported =
          response && typeof response === 'object' ? Reflect.get(response, 'error') : undefined
        if (typeof reported === 'string' && reported.trim()) throw new Error(reported)
        return
      }
      if (work.kind === 'durable') {
        const { openMultichainHardwareSignTab } = await import('@/lib/hardware-tab')
        const { parseTransactionId } = await import('@/core/transactions/domain')
        const tab = await openMultichainHardwareSignTab(
          parseTransactionId(work.transactionId),
          work.family
        )
        if (handoffRef.current?.workId === work.id) {
          handoffRef.current = { workId: work.id, tabId: tab.id }
        }
        return
      }
      const tab = await chrome.tabs.create({
        url: chrome.runtime.getURL(
          `index.html#/hardware/sign?req=${encodeURIComponent(work.requestId)}`
        )
      })
      if (typeof tab.id !== 'number') throw new Error('Unable to open Ledger signing tab')
      if (handoffRef.current?.workId === work.id) {
        handoffRef.current = { workId: work.id, tabId: tab.id }
      }
      const result = await waitForHardwareSignResult({
        requestId: work.requestId,
        tabId: tab.id
      })
      if (handoffRef.current?.workId !== work.id) return
      if (result.status === 'success') {
        settleRemoteHandoff(result.txHash)
        return
      }
      failRemoteHandoff(result.error)
    } catch (cause) {
      if (handoffRef.current?.workId !== work.id) return
      clearHandoff()
      setError(cause instanceof Error ? cause.message : 'Ledger signing could not start')
      void processWork(work)
    }
  }

  const incognitoWork = listLedgerWalletWork().find(work => work.kind === 'incognito')
  const incognitoDrawerCopy = incognitoWork
    ? incognitoWork.network === 'NEAR'
      ? t('hardware.verifyNear')
      : t('hardware.confirmAddress')
    : undefined

  return (
    <>
      <LedgerSignDrawer
        open={session.open && approval.sheet === null && !handoffActive}
        steps={session.steps}
        error={approval.sheet === null ? error : null}
        title={incognitoDrawerCopy}
        description={incognitoDrawerCopy}
        onRetry={
          error && listLedgerWalletWork().some(work => work.kind === 'incognito')
            ? () => {
                const pending = listLedgerWalletWork().find(work => work.kind === 'incognito')
                if (!pending) return
                setError(null)
                try {
                  applyLedgerWalletSession({ type: 'retry', id: pending.id })
                } catch {}
                void processWork(pending)
              }
            : undefined
        }
        onClose={() => void cancelActive()}
        rejectDisabled={ledgerClusterSigningLocked(session)}
      />
      <LedgerDeviceSheets
        state={handoffActive ? initialLedgerApprovalState() : approval}
        expectedApp={expectedApp ?? ''}
        busy={sheetBusy}
        onContinue={() => {
          setSheetBusy(true)
          void readDevice(
            ledgerApprovalChooserRequested({
              phase: approvalRef.current.phase,
              needsPermission:
                approvalRef.current.phase === 'connect' &&
                approvalRef.current.read.status === 'needs-permission'
            })
          )
            .then(result => {
              if (result) dispatch({ type: 'read', cause: 'continue', read: result.read })
            })
            .finally(() => setSheetBusy(false))
        }}
        onRetry={() => {
          setSheetBusy(true)
          void readDevice(false)
            .then(result => {
              if (result) dispatch({ type: 'read', cause: 'retry', read: result.read })
            })
            .finally(() => setSheetBusy(false))
        }}
        onSignAgain={() => {
          const pending = listLedgerWalletWork()[0]
          if (!pending) return
          if (pending.kind === 'incognito') {
            setError(null)
            try {
              applyLedgerWalletSession({ type: 'retry', id: pending.id })
            } catch {}
          }
          void processWork(pending)
        }}
        onOpenApp={() => {
          autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
            type: 'retry'
          }).episode
          autoOpenEpisode.current = reduceLedgerAppAutoOpen(autoOpenEpisode.current, {
            type: 'attempted'
          }).episode
          void openApprovalApp()
        }}
        onHandoff={() => void handoff()}
        onReject={() => void cancelActive()}
        error={error}
        openAppRejected={openAppRejected}
      />
    </>
  )
}
