import { useEffect, useRef, useState } from 'react'
import type { Dayjs } from 'dayjs'
import { getFullZcashRecoveryBirthdayHeight } from '@/core/wallet/birthday-height'
import {
  getAddAccountZcashHistoryDefaults,
  getImportZcashHistoryDefaults,
  getZcashHistoryRecoverySuggestion,
  resolveZcashHistorySelection,
  ZcashHistoryValidationError,
  type ZcashHistorySelection,
  type ZcashHistoryMode,
  type ZcashRestoreMethod
} from '@/core/wallet/zcash-history-selection'
import { LatestAttempt } from '@/lib/async-utils'
import dayjs from '@/lib/dayjs'
import { classifyError } from '@/lib/errors'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { recoverZcashBirthday } from '@/services/birthday-registry/client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

type HistorySource =
  | {
      kind: 'import'
      mnemonic: string
      selection: ZcashHistorySelection | null
    }
  | {
      kind: 'add-account'
      walletId: string
      derivationIndex: number
      priorUsageDetected: boolean
      inferredHeight?: number
    }

type HistoryError =
  | { key: ZcashHistoryValidationError['key']; retryable?: false }
  | { message: string; retryable?: boolean }

type ConfirmHistory = (
  selection: ZcashHistorySelection,
  isCurrent: () => boolean
) => string | undefined | void | Promise<string | undefined | void>

export function useZcashHistorySelection(source: HistorySource, onConfirm: ConfirmHistory) {
  const recoveryFloor = getFullZcashRecoveryBirthdayHeight(DEFAULT_NETWORK)
  const [initial] = useState(() => {
    if (source.kind === 'add-account') {
      return {
        ...getAddAccountZcashHistoryDefaults(
          source.priorUsageDetected,
          source.inferredHeight,
          recoveryFloor
        ),
        savedDateHeight: undefined,
        lookupMnemonic: undefined
      }
    }
    const defaults = getImportZcashHistoryDefaults(source.selection)
    return {
      defaults,
      requireRestore: false,
      suggestedHeight: undefined,
      savedDateHeight: defaults.syncDate ? source.selection?.height : undefined,
      lookupMnemonic: source.selection === null ? source.mnemonic : undefined
    }
  })
  const { defaults, requireRestore, suggestedHeight } = initial
  const [historyOverride, setHistoryOverride] = useState<ZcashHistoryMode | null>(null)
  const [methodOverride, setMethodOverride] = useState<ZcashRestoreMethod | null>(null)
  const [manualDate, setManualDate] = useState(() =>
    defaults.syncDate ? dayjs(defaults.syncDate) : null
  )
  const [manualHeight, setManualHeight] = useState(defaults.syncHeight)
  const [savedDateHeight, setSavedDateHeight] = useState(initial.savedDateHeight)
  const [recovered, setRecovered] =
    useState<ReturnType<typeof getZcashHistoryRecoverySuggestion>>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<HistoryError | null>(null)
  const lookupAttempts = useRef(new LatestAttempt())
  const continueAttempts = useRef(new LatestAttempt())

  const mnemonic =
    source.kind === 'import' && source.mnemonic === initial.lookupMnemonic
      ? initial.lookupMnemonic
      : undefined
  const walletId = source.kind === 'add-account' ? source.walletId : undefined
  const derivationIndex = source.kind === 'add-account' ? source.derivationIndex : undefined

  useEffect(() => {
    const tracker = lookupAttempts.current
    const attempt = tracker.begin()
    const request = mnemonic
      ? { mnemonic }
      : walletId && derivationIndex !== undefined
        ? { walletId, derivationIndex }
        : null
    setRecovered(null)
    if (request) {
      void Promise.resolve()
        .then(() => (tracker.isCurrent(attempt) ? recoverZcashBirthday(request) : null))
        .then(result => {
          if (tracker.isCurrent(attempt) && result) {
            setRecovered(getZcashHistoryRecoverySuggestion(result, suggestedHeight))
          }
        })
        .catch(() => {})
    }
    return () => tracker.invalidate()
  }, [mnemonic, walletId, derivationIndex, suggestedHeight])

  useEffect(() => {
    const attempts = continueAttempts.current
    return () => attempts.invalidate()
  }, [])

  const historyMode: ZcashHistoryMode =
    historyOverride ?? (recovered ? 'restore' : defaults.historyMode)
  const restoreMethod: ZcashRestoreMethod =
    methodOverride ?? (recovered ? (recovered.date ? 'date' : 'height') : defaults.restoreMethod)
  const fields = {
    historyMode,
    restoreMethod,
    syncDate: recovered?.date ?? manualDate,
    syncHeight: recovered ? String(recovered.height) : manualHeight,
    recoveredHeight: recovered?.height,
    requireRestore
  }

  const resetPending = () => {
    lookupAttempts.current.invalidate()
    continueAttempts.current.invalidate()
    setSubmitting(false)
    setError(null)
  }

  const editField = (method: ZcashRestoreMethod) => {
    resetPending()
    setRecovered(null)
    setSavedDateHeight(undefined)
    setHistoryOverride('restore')
    setMethodOverride(method)
  }

  const submit = async () => {
    if (source.kind === 'add-account') lookupAttempts.current.invalidate()
    const attempt = continueAttempts.current.begin()
    const isCurrent = () => continueAttempts.current.isCurrent(attempt)
    setError(null)
    setSubmitting(true)
    try {
      const selection = await resolveZcashHistorySelection(
        { ...fields, exactHeight: recovered?.height ?? savedDateHeight },
        recoveryFloor,
        timestamp => zcashWalletRuntimeClient.getBlockByTime(timestamp)
      )
      if (!isCurrent()) return
      lookupAttempts.current.invalidate()
      const message = await onConfirm(selection, isCurrent)
      if (isCurrent() && message) setError({ message })
    } catch (cause) {
      if (!isCurrent()) return
      if (cause instanceof ZcashHistoryValidationError) {
        setError({ key: cause.key })
      } else {
        const classified = classifyError(cause)
        setError({ message: classified.userMessage, retryable: classified.retryable })
      }
    } finally {
      if (isCurrent()) setSubmitting(false)
    }
  }

  return {
    fields: {
      ...fields,
      onHistoryModeChange: (mode: ZcashHistoryMode) => {
        resetPending()
        setHistoryOverride(requireRestore ? 'restore' : mode)
      },
      onRestoreMethodChange: (method: ZcashRestoreMethod) => {
        resetPending()
        setMethodOverride(method)
      },
      onSyncDateChange: (date: Dayjs | null) => {
        editField('date')
        setManualDate(date)
      },
      onSyncHeightChange: (height: string) => {
        editField('height')
        setManualHeight(height)
      }
    },
    recoveryFloor,
    submitting,
    error,
    submit
  }
}
