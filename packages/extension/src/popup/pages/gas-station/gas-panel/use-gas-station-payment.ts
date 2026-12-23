import { useEffect, useRef, useState } from 'react'
import { useSettingsStore } from '@/store/settings-store'
import { currentGasStationChains, gasStationBalanceScope } from '@/store/gas-station-store'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import { gasStationApi } from '../api/popup-client'
import { useChains } from '../hooks/use-chains'
import { confirmWithGasStation } from './confirm'
import { defaultGasPayer, supportsGasStation, type GasStationTransactionSupport } from './dispatch'
import { openEvmGasStationReview, type GasStationReview } from './evm'
import { startGasStationFunding, waitForGasStationFundingTask } from './funding-client'
import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/background/gas-station-funding-task'

export function useGasStationCatalog(transaction: GasStationTransactionSupport): {
  readonly supported: boolean
  readonly loading: boolean
} {
  const { chains, loading } = useChains(gasStationApi)
  return { supported: supportsGasStation(transaction, chains), loading }
}

export function useGasStationSupport(transaction: GasStationTransactionSupport): boolean {
  return useGasStationCatalog(transaction).supported
}

export function useGasStationPayment(input: {
  readonly active: boolean
  readonly intentKey: string
  readonly chainId: string
  readonly preferStation?: boolean
  readonly requestedPayer?: 'token' | 'station' | null
  readonly initialPayer?: 'token' | 'station' | null
}) {
  const [payer, setPayerState] = useState<'token' | 'station'>(input.requestedPayer ?? 'token')
  const [review, setReview] = useState<GasStationReview | null>(null)
  const [fundingPhase, setFundingPhase] = useState<'funding' | 'submitting' | null>(null)
  const [fundingStatus, setFundingStatus] = useState<string | null>(null)
  const [settingsHydrated, setSettingsHydrated] = useState(() =>
    useSettingsStore.persist.hasHydrated()
  )
  const { network, walletId, accountId } = useGasStationAccountScope()
  const priorityScope =
    walletId && accountId ? gasStationBalanceScope(network, walletId, accountId) : null
  const priorityUse = useSettingsStore(state =>
    Boolean(priorityScope && state.gasStationPriorityUseScopes[priorityScope])
  )
  const fundingTask = useRef<string | null>(null)
  const intentKey = useRef(input.intentKey)
  intentKey.current = input.intentKey
  const reviewRef = useRef(review)
  reviewRef.current = review
  const userPayer = useRef<'token' | 'station' | null>(null)
  const { chains } = useChains(gasStationApi)
  const supported = supportsGasStation({ chainId: input.chainId }, chains)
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
    if (!input.requestedPayer) userPayer.current = null
    if (!fundingTask.current) dismiss()
  }, [input.active, input.requestedPayer])
  useEffect(() => {
    if (review || frozen) return
    if (!supported) {
      setPayerState('token')
      return
    }
    if (input.requestedPayer) {
      userPayer.current = input.requestedPayer
      setPayerState(input.requestedPayer)
      return
    }
    if (input.initialPayer && !userPayer.current) {
      userPayer.current = input.initialPayer
      setPayerState(input.initialPayer)
      return
    }
    if (userPayer.current) {
      setPayerState(userPayer.current)
      return
    }
    if (!settingsHydrated) {
      setPayerState('token')
      return
    }
    setPayerState(
      defaultGasPayer({
        priority: priorityUse || input.preferStation === true,
        supported: true
      })
    )
  }, [
    priorityUse,
    settingsHydrated,
    supported,
    input.active,
    input.preferStation,
    input.requestedPayer,
    input.initialPayer,
    review,
    frozen
  ])

  const openReview = (draft: Parameters<typeof openEvmGasStationReview>[0]) => {
    const catalog = chains ?? currentGasStationChains()
    if (!supportsGasStation({ chainId: draft.chainId }, catalog)) {
      return { ok: false as const, error: 'Gas Station is unavailable on this chain' }
    }
    const opened = openEvmGasStationReview({ ...draft, chains: catalog })
    if (opened.ok) {
      reviewRef.current = opened.review
      setReview(opened.review)
    }
    return opened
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
        return { error: finished.error ?? 'The gas request was not completed.' }
      }
      await request.continue(finished)
      fundingTask.current = null
      return { error: null, task: finished }
    }
    if (!frozen && request.review.intentKey !== intentKey.current) return
    if (request.review.feeKey !== request.feeKey) {
      return { error: 'The transaction changed. Refresh the Gas Station quote.' }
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
        return { error: finished.error ?? 'The gas request was not completed.' }
      }
      await request.continue(finished)
      fundingTask.current = null
      succeeded = true
      return { error: null, task: finished }
    } catch (cause) {
      fundingTask.current = null
      return {
        error: request.describeError(cause)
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
    readonly draft?: Parameters<typeof openEvmGasStationReview>[0]
    readonly continuation: GasStationFundingContinuation
    readonly activity: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task?: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
  }) =>
    confirmWithGasStation({
      payer,
      chainId: input.chainId,
      review: reviewRef.current,
      openReview,
      draft: request.draft,
      fund,
      feeKey: request.feeKey,
      continuation: request.continuation,
      activity: request.activity,
      expiresAt: request.expiresAt,
      continue: request.continue,
      describeError: request.describeError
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
