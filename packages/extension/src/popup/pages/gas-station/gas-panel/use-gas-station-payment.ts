import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { localizeGasStationMessage } from '@/services/gas-station/localize'
import { useSettingsStore } from '@/store/settings-store'
import { currentGasStationChains, gasStationNetworkScope } from '@/store/gas-station-store'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { useChains } from '../hooks/use-chains'
import { confirmWithGasStation } from '@/services/gas-station/confirm'
import {
  defaultGasPayer,
  supportsGasStationAccount,
  type GasStationTransactionSupport
} from '@/services/gas-station/dispatch'
import {
  openEvmGasStationReview,
  openNearGasStationReview,
  type GasStationReview
} from '@/services/gas-station/review'
import {
  startGasStationFunding,
  waitForGasStationFundingTask
} from '@/services/gas-station/funding-client'
import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'

export function useGasStationCatalog(transaction: GasStationTransactionSupport): {
  readonly supported: boolean
  readonly loading: boolean
} {
  const { chains, loading } = useChains(gasStationApi)
  const { activeAccount, catalogLoading } = useGasStationAccountScope()
  return {
    supported:
      !catalogLoading &&
      supportsGasStationAccount(transaction, chains, activeAccount?.walletSource),
    loading: loading || catalogLoading
  }
}

export function useGasStationSupport(transaction: GasStationTransactionSupport): boolean {
  return useGasStationCatalog(transaction).supported
}

export function useGasStationPayment(input: {
  readonly active: boolean
  readonly intentKey: string
  readonly chainId: string
  readonly requestedPayer?: 'token' | 'station' | null
  readonly initialPayer?: 'token' | 'station' | null
}) {
  const { t } = useTranslation()
  const [payer, setPayerState] = useState<'token' | 'station'>(
    input.requestedPayer ?? input.initialPayer ?? 'token'
  )
  const [review, setReview] = useState<GasStationReview | null>(null)
  const [fundingPhase, setFundingPhase] = useState<'funding' | 'submitting' | null>(null)
  const [fundingStatus, setFundingStatus] = useState<string | null>(null)
  const [settingsHydrated, setSettingsHydrated] = useState(() =>
    useSettingsStore.persist.hasHydrated()
  )
  const { network, walletId, activeAccount, catalogLoading } = useGasStationAccountScope()
  const priorityScope = walletId ? gasStationNetworkScope(network) : null
  const priorityUse = useSettingsStore(state =>
    Boolean(priorityScope && state.gasStationPriorityUseScopes[priorityScope])
  )
  const fundingTask = useRef<string | null>(null)
  const intentKey = useRef(input.intentKey)
  intentKey.current = input.intentKey
  const reviewRef = useRef(review)
  reviewRef.current = review
  const userPayer = useRef<'token' | 'station' | null>(null)
  const initializedScope = useRef<string | null>(null)
  const incomingPayer = useRef<'token' | 'station' | null>(null)
  const { chains, loading: chainsLoading } = useChains(gasStationApi)
  const walletSource = activeAccount?.walletSource
  const supported =
    !catalogLoading && supportsGasStationAccount({ chainId: input.chainId }, chains, walletSource)
  const frozen = fundingPhase !== null

  const dismiss = () => {
    setReview(null)
    setFundingPhase(null)
    setFundingStatus(null)
  }
  const setPayer = (next: 'token' | 'station') => {
    userPayer.current = next
    setPayerState(next)
  }
  useEffect(() => {
    if (useSettingsStore.persist.hasHydrated()) {
      setSettingsHydrated(true)
      return
    }
    void useSettingsStore.persist.rehydrate()
    return useSettingsStore.persist.onFinishHydration(() => {
      setSettingsHydrated(true)
    })
  }, [])
  useEffect(() => {
    if (input.active) return
    if (!fundingTask.current) dismiss()
  }, [input.active])
  useEffect(() => {
    if (
      review ||
      frozen ||
      !settingsHydrated ||
      !priorityScope ||
      chainsLoading ||
      catalogLoading ||
      !input.chainId
    )
      return
    const scope = `${priorityScope}:${input.chainId}`
    if (initializedScope.current === scope) {
      const incoming = input.requestedPayer ?? input.initialPayer ?? null
      if (incoming && !incomingPayer.current && !userPayer.current) {
        incomingPayer.current = incoming
        setPayerState(incoming)
      }
      return
    }
    // A new account or chain gets a fresh default; never override a user's choice on this scope.
    if (initializedScope.current !== null) userPayer.current = null
    initializedScope.current = scope
    incomingPayer.current = input.requestedPayer ?? input.initialPayer ?? null
    if (userPayer.current) return
    setPayerState(incomingPayer.current ?? defaultGasPayer({ priority: priorityUse, supported }))
  }, [
    priorityScope,
    input.chainId,
    priorityUse,
    settingsHydrated,
    chainsLoading,
    catalogLoading,
    supported,
    input.requestedPayer,
    input.initialPayer,
    review,
    frozen
  ])

  const openReview = async (
    draft:
      | Parameters<typeof openEvmGasStationReview>[0]
      | Parameters<typeof openNearGasStationReview>[0]
  ) => {
    const catalog = chains ?? currentGasStationChains()
    if (
      catalogLoading ||
      !supportsGasStationAccount({ chainId: draft.chainId }, catalog, walletSource)
    ) {
      return { ok: false as const, error: t('gasStation.unavailableOnChain') }
    }
    const opened = draft.chainId.startsWith('near:')
      ? await openNearGasStationReview({
          ...(draft as Parameters<typeof openNearGasStationReview>[0]),
          chains: catalog
        })
      : openEvmGasStationReview({
          ...(draft as Parameters<typeof openEvmGasStationReview>[0]),
          chains: catalog
        })
    if (opened.ok) {
      reviewRef.current = opened.review
      setReview(opened.review)
      return opened
    }
    return { ok: false as const, error: localizeGasStationMessage(opened.error, t) }
  }
  const fund = async (request: {
    readonly review: GasStationReview
    readonly feeKey: string
    readonly continuation: GasStationFundingContinuation
    readonly activity: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
  }) => {
    if (fundingTask.current) {
      const finished = await waitForGasStationFundingTask(fundingTask.current, task => {
        setFundingStatus(task.gasStatus)
        if (task.status === 'submitting' || task.gasStatus === 'SETTLED') {
          setFundingPhase('submitting')
        }
      })
      if (finished.status === 'failed') {
        fundingTask.current = null
        setFundingPhase(null)
        setFundingStatus(null)
        return {
          error: localizeGasStationMessage(
            finished.error ?? t('gasStation.gasRequestIncomplete'),
            t
          )
        }
      }
      await request.continue(finished)
      fundingTask.current = null
      return { error: null, task: finished }
    }
    if (!frozen && request.review.intentKey !== intentKey.current) return
    if (request.review.feeKey !== request.feeKey) {
      return { error: t('gasStation.quoteRefresh') }
    }
    setFundingPhase('funding')
    setFundingStatus('PENDING')
    let succeeded = false
    try {
      const started = await startGasStationFunding({
        chainId: request.review.chainId,
        chain: request.review.chain,
        recipient: request.review.sourceAddress,
        amount: request.review.feeRaw,
        intentKey: request.review.intentKey,
        expiresAt: request.expiresAt,
        continuation: request.continuation,
        activity: request.activity
      })
      fundingTask.current = started.id
      const finished = await waitForGasStationFundingTask(started.id, task => {
        setFundingStatus(task.gasStatus)
        if (task.status === 'submitting' || task.gasStatus === 'SETTLED') {
          setFundingPhase('submitting')
        }
      })
      if (finished.status === 'failed') {
        fundingTask.current = null
        return {
          error: localizeGasStationMessage(
            finished.error ?? t('gasStation.gasRequestIncomplete'),
            t
          )
        }
      }
      await request.continue(finished)
      fundingTask.current = null
      succeeded = true
      return { error: null, task: finished }
    } catch (cause) {
      fundingTask.current = null
      return {
        error: localizeGasStationMessage(request.describeError(cause), t)
      }
    } finally {
      // Success keeps the waiting shell until the parent hands off to the result page.
      if (!succeeded) {
        setFundingPhase(null)
        setFundingStatus(null)
      }
    }
  }
  const confirm = (request: {
    readonly feeKey: string
    readonly draft?:
      | Parameters<typeof openEvmGasStationReview>[0]
      | Parameters<typeof openNearGasStationReview>[0]
    readonly beforeFund?: () => Promise<void>
    readonly continuation: GasStationFundingContinuation
    readonly activity: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task?: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
  }) =>
    confirmWithGasStation({
      payer,
      chainId: input.chainId,
      walletSource,
      review: reviewRef.current,
      openReview,
      draft: request.draft,
      beforeFund: request.beforeFund,
      fund,
      feeKey: request.feeKey,
      continuation: request.continuation,
      activity: request.activity,
      expiresAt: request.expiresAt,
      continue: request.continue,
      describeError: request.describeError,
      t
    })

  return {
    payer,
    setPayer,
    review,
    fundingPhase,
    fundingStatus,
    frozen,
    supported,
    openReview,
    fund,
    confirm,
    dismiss
  }
}
