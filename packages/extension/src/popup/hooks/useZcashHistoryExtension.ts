import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { MessageKey } from '@/i18n'
import { isSyncBusyError } from '@/core/zcash/wallet-rpc-errors'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { ZcashHistoryStatus } from '@/lib/zcash-history-extension'
import type { Network } from '@/types'
import { zcashHistoryClient } from '@/popup/services/zcash-settings-client'

const PROGRESS_REFRESH_MS = 1_500

type HistoryAction = { kind: 'start'; day: string } | { kind: 'resume' }
type ReadFailure = 'busy' | 'error'

export type ZcashHistoryScope = {
  walletId: string
  accountId: string
  network: Network
  isActive: () => boolean
}

function readFailure(error: unknown): ReadFailure {
  return error instanceof Error && isSyncBusyError(error.message) ? 'busy' : 'error'
}

function useRetryAfterSync(
  { walletId, accountId, network, isActive }: ZcashHistoryScope,
  enabled: boolean,
  retry: () => void
) {
  const retryRead = useEffectEvent(retry)
  useEffect(() => {
    if (!enabled) return
    function onSyncProgress(
      message: {
        type?: string
        network?: string
        walletId?: string
        accountId?: string
        isSyncing?: boolean
      },
      sender: chrome.runtime.MessageSender
    ) {
      if (
        isActive() &&
        getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'service-worker' &&
        message.type === 'SYNC_PROGRESS' &&
        message.network === network &&
        message.walletId === walletId &&
        (message.accountId === undefined || message.accountId === accountId) &&
        message.isSyncing === false
      ) {
        retryRead()
      }
    }
    chrome.runtime.onMessage.addListener(onSyncProgress)
    return () => chrome.runtime.onMessage.removeListener(onSyncProgress)
  }, [walletId, accountId, network, isActive, enabled])
}

export function useZcashHistoryStatus(scope: ZcashHistoryScope) {
  const { walletId, accountId, isActive } = scope
  const [status, setStatus] = useState<ZcashHistoryStatus | null>(null)
  const [statusError, setStatusError] = useState<ReadFailure | null>(null)
  const [actionError, setActionError] = useState<MessageKey | null>(null)
  const [pending, setPending] = useState<HistoryAction['kind'] | null>(null)
  const [requestId, setRequestId] = useState(0)
  const [retryingStatus, setRetryingStatus] = useState(false)
  const actionInFlight = useRef(false)
  const readGeneration = useRef(0)

  useEffect(() => {
    if (pending) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const generation = readGeneration.current
    const canRead = () => !disposed && generation === readGeneration.current && isActive()

    async function refresh() {
      if (!canRead()) return
      try {
        const next = await zcashHistoryClient.getStatus({ walletId, accountId })
        if (!canRead()) return
        setStatus(next)
        setStatusError(null)
        if (next.job?.state === 'running') {
          timer = setTimeout(() => void refresh(), PROGRESS_REFRESH_MS)
        }
      } catch (error) {
        if (canRead()) setStatusError(readFailure(error))
      } finally {
        if (canRead()) setRetryingStatus(false)
      }
    }

    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [walletId, accountId, isActive, pending, requestId])

  function retryStatus() {
    setRetryingStatus(true)
    setRequestId(current => current + 1)
  }

  useRetryAfterSync(
    scope,
    !pending && (statusError === 'busy' || status?.compatibilityReason === 'needsSync'),
    retryStatus
  )

  async function run(action: HistoryAction) {
    if (!isActive() || actionInFlight.current) return false
    actionInFlight.current = true
    readGeneration.current += 1
    setPending(action.kind)
    setActionError(null)
    try {
      const account = { walletId, accountId }
      const next = await (action.kind === 'start'
        ? zcashHistoryClient.start(account, action.day)
        : zcashHistoryClient.resume(account))
      if (!isActive()) return false
      setStatus(next)
      return true
    } catch {
      if (isActive()) {
        setActionError(
          action.kind === 'start' ? 'account.startScanFailed' : 'account.resumeScanFailed'
        )
      }
      return false
    } finally {
      actionInFlight.current = false
      if (isActive()) {
        setPending(null)
        setRequestId(current => current + 1)
      }
    }
  }

  return {
    status,
    statusError,
    actionError,
    pending,
    run,
    retryingStatus,
    retryStatus
  }
}

type HistoryMonth = {
  month: string
  origin: string
  requestId: number
  result: { kind: 'ready'; scannedDays: ReadonlySet<string> } | { kind: ReadFailure }
}

export function useZcashHistoryMonth(
  scope: ZcashHistoryScope,
  month: string | null,
  origin: string
) {
  const { walletId, accountId, isActive } = scope
  const [coverage, setCoverage] = useState<HistoryMonth | null>(null)
  const [requestId, setRequestId] = useState(0)

  useEffect(() => {
    if (!month || !isActive()) return
    let disposed = false
    void zcashHistoryClient.getMonth({ walletId, accountId }, month).then(
      scannedDays => {
        if (!disposed && isActive()) {
          setCoverage({ month, origin, requestId, result: { kind: 'ready', scannedDays } })
        }
      },
      error => {
        if (!disposed && isActive()) {
          setCoverage({ month, origin, requestId, result: { kind: readFailure(error) } })
        }
      }
    )
    return () => {
      disposed = true
    }
  }, [walletId, accountId, isActive, month, origin, requestId])

  const current = coverage?.month === month && coverage.origin === origin ? coverage : null
  const retryCoverage = () => setRequestId(current => current + 1)
  useRetryAfterSync(scope, current?.result.kind === 'busy', retryCoverage)
  return {
    coverage: current?.result ?? null,
    retryingCoverage: !!current && current.requestId !== requestId,
    retryCoverage
  }
}
