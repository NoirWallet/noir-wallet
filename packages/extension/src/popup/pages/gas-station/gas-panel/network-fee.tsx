import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { useTranslation } from '@/i18n'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import type { EvmFeeDefaults, NetworkFeePreviews } from '@/services/send/network-fee-presentation'
import { useSettingsStore } from '@/store/settings-store'
import { currentGasStationChains, gasStationNetworkScope } from '@/store/gas-station-store'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import { gasStationFeedback } from '@/services/gas-station/errors'
import { resolveContinueGasPayer, resolveGasPayerBalanceNotice } from './balance-notice'
import { confirmWithGasStation } from '@/services/gas-station/confirm'
import { defaultGasPayer, supportsGasStationAccount } from '@/services/gas-station/dispatch'
import {
  openNearGasStationReview,
  openEvmGasStationReview,
  type GasStationReview
} from '@/services/gas-station/review'
import { GasStationNetworkFee } from './fee-control'
import { runGasStationFunding } from '@/services/gas-station/funding-session'
import type { NearGasStationFundingAction } from '@/services/gas-station/near-funding-client'
import {
  bindNetworkFeeFunding,
  dismissNetworkFeeSession,
  forgetNetworkFeePayer,
  initializeNetworkFeePayer,
  networkFeeReviewKey,
  networkFeeSessionFrozen,
  networkFeeSessionKey,
  readNetworkFeeSession,
  setNetworkFeeFunding,
  setNetworkFeePayer,
  setNetworkFeeReview,
  subscribeNetworkFeeSession
} from '@/services/gas-station/network-fee-session'
import { createGasStationPreview } from './preview-dispatch'
import {
  remainingNativeRaw,
  resolveNativePrincipalRaw,
  resolveStationQuoteFees
} from '@/services/gas-station/requirement'
import { gasStationSubmission, type GasStationSubmission } from './submission'
import { useGasStationFormFeeBalance } from './use-form-fee-balance'
import { useGasStationCatalog } from './use-gas-station-payment'
import { useNearGasStationFunding } from './use-near-gas-station-funding'
import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'

const DEFAULT_FEE_SELECTION: EvmFeeSelection = { kind: 'tier', tier: 'standard' }

type NetworkFeeDetails = EvmFeeDefaults & {
  readonly transactionType?: 'legacy' | 'eip1559'
}

export interface NetworkFeeQuote {
  readonly raw: string
  readonly symbol: string
  readonly decimals: number
  readonly l1FeeWei?: string | null
  readonly details?: NetworkFeeDetails | null
  readonly standardFeeAmountRaw?: string | null
}

export interface NetworkFeeTransaction {
  readonly intentKey: string
  readonly chainId: string
  readonly family?: string | null
  readonly sourceDomain?: string | null
  readonly assetKind?: string | null
  readonly amountRaw?: string | null
  readonly action?: NearGasStationFundingAction | null
  readonly sourceAddress?: string | null
  /** Full native balance. Principal is deducted by this component. */
  readonly nativeAvailableRaw?: string | null
  /** Overrides the native principal when it differs from a native `amountRaw`. */
  readonly nativePrincipalRaw?: string | null
  readonly nativeSymbol?: string | null
  readonly nativeDecimals?: number | null
  readonly requestedPayer?: 'token' | 'station' | null
}

export interface NetworkFeeState {
  readonly blocked: boolean
  readonly notice: string | null
  readonly submission?: GasStationSubmission
  readonly reserveGas: boolean
}

export interface NetworkFeeConfirmInput {
  readonly payWithWallet: () => Promise<void>
  readonly station?: {
    readonly continuation: GasStationFundingContinuation
    /** Omitted by dApp transactions, which keep their Activity visible. */
    readonly activity?: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly beforeFund?: () => Promise<void>
    readonly onFundFailed?: () => void
    readonly onComplete?: (task?: GasStationFundingTask) => Promise<void>
    readonly describeError?: (cause: unknown) => string
    readonly describeCompletedError?: (cause: unknown) => string
  }
}

export interface NetworkFeeHandle {
  confirm: (input: NetworkFeeConfirmInput) => Promise<{ error: string | null }>
  dismiss: () => void
}

export type NetworkFeeProps = {
  readonly transaction?: NetworkFeeTransaction
  readonly fee?: NetworkFeeQuote | null
  readonly feeSelection?: EvmFeeSelection
  readonly onFeeSelectionChange?: (selection: EvmFeeSelection) => void | Promise<void>
  readonly loading?: boolean
  /** Disable fee edits during submission without hiding the last reviewed quote. */
  readonly interactionDisabled?: boolean
  readonly onStateChange?: (state: NetworkFeeState) => void
  readonly loadTierPreviews?: () => Promise<NetworkFeePreviews>
  /** Replaces the in-window Deposit navigation; approval pages open a wallet tab instead. */
  readonly onDeposit?: () => void
  readonly appearance?: 'wallet' | 'approval'
  readonly tierAmounts?: Partial<Record<'low' | 'standard' | 'fast', string>>
  readonly fallback?: ReactNode
}

function preferredSourceAddress(
  account: ReturnType<typeof useGasStationAccountScope>['activeAccount'],
  chainId: string
): string {
  return (
    account?.networks
      .find(item => item.chain.id === chainId)
      ?.addresses.find(address => address.preferredForReceive)?.value ?? ''
  )
}

const ManagedNetworkFee = forwardRef<
  NetworkFeeHandle,
  NetworkFeeProps & { transaction: NetworkFeeTransaction }
>(function ManagedNetworkFee(
  {
    transaction,
    fee = null,
    feeSelection = DEFAULT_FEE_SELECTION,
    onFeeSelectionChange,
    loading = false,
    interactionDisabled = false,
    onStateChange,
    loadTierPreviews,
    onDeposit,
    appearance,
    tierAmounts,
    fallback
  },
  ref
) {
  const { t } = useTranslation()
  const { network, walletId, accountId, activeAccount, catalogLoading } =
    useGasStationAccountScope()
  const catalog = useGasStationCatalog({
    chainId: transaction.chainId,
    family: transaction.family,
    sourceDomain: transaction.sourceDomain
  })
  const sessionKey = networkFeeSessionKey({
    network,
    walletId,
    accountId,
    chainId: transaction.chainId,
    intentKey: transaction.intentKey
  })
  const session = useSyncExternalStore(
    listener => subscribeNetworkFeeSession(sessionKey, listener),
    () => readNetworkFeeSession(sessionKey),
    () => readNetworkFeeSession(sessionKey)
  )
  const sourceAddress =
    transaction.sourceAddress || preferredSourceAddress(activeAccount, transaction.chainId)
  const nativeAvailableRaw = remainingNativeRaw(
    transaction.nativeAvailableRaw,
    resolveNativePrincipalRaw(transaction)
  )
  const nativeSymbol = formatSymbol(transaction.nativeSymbol ?? fee?.symbol ?? '')
  const nativeDecimals = transaction.nativeDecimals ?? fee?.decimals ?? 18
  const nearChain = transaction.chainId.startsWith('near:')
  const nearFunding = useNearGasStationFunding(
    nearChain ? (transaction.action ?? null) : null,
    nearChain &&
      Boolean(transaction.action) &&
      (catalog.supported || activeAccount?.walletSource?.kind === 'software')
  )
  // An inactive account holds no NEAR, so the user's payer choice cannot apply to it.
  const stationOnly = nearFunding.accountActive === false
  const payer = stationOnly ? 'station' : session.payer
  const walletFeeRaw = fee?.raw ?? null
  const stationFeeRaw = nearChain ? (nearFunding.amountRaw ?? walletFeeRaw) : walletFeeRaw
  const tokenFeeRaw = nearChain ? (nearFunding.gasAmountRaw ?? walletFeeRaw) : undefined
  const stationFee = useGasStationFormFeeBalance({
    enabled: catalog.supported && Boolean(stationFeeRaw) && !loading,
    walletId,
    networkMode: network,
    chainId: transaction.chainId,
    tokenFeeAmountRaw: tokenFeeRaw,
    ...resolveStationQuoteFees({
      chainId: transaction.chainId,
      walletFeeRaw,
      standardFeeAmountRaw: fee?.standardFeeAmountRaw,
      nearFundingRaw: nearFunding.amountRaw
    }),
    nativeDecimals,
    feeLoading: loading || nearFunding.loading,
    l1FeeWei: fee?.l1FeeWei,
    payer
  })
  const noticeFeeRaw = payer === 'station' ? stationFeeRaw : walletFeeRaw
  const balanceNotice = catalog.supported
    ? resolveGasPayerBalanceNotice(
        {
          payer,
          nativeSymbol,
          nativeAvailableRaw,
          feeRaw: noticeFeeRaw,
          l1FeeWei: fee?.l1FeeWei,
          stationAvailable: stationFee.available,
          stationFreezeUsd: stationFee.freezeUsd
        },
        t
      )
    : stationOnly && !catalog.loading
      ? t('gasStation.inactiveAccountUnavailable')
      : resolveGasPayerBalanceNotice(
          {
            payer: 'token',
            nativeSymbol,
            nativeAvailableRaw,
            feeRaw: walletFeeRaw,
            l1FeeWei: fee?.l1FeeWei,
            stationAvailable: null,
            stationFreezeUsd: null
          },
          t
        )
  // Resuming a kept task never pays again, so balances and quotes must not block it.
  const resumable = session.fundingTaskId !== null && session.fundingPhase === null
  const notice = resumable ? null : balanceNotice
  const blocked = !resumable && (Boolean(notice) || catalog.loading || nearFunding.loading)
  const reserveGas = catalog.loading ? true : !catalog.supported
  const native = { symbol: nativeSymbol, decimals: nativeDecimals }
  const nativeRef = useRef(native)
  nativeRef.current = native
  const submission = gasStationSubmission(session, native, t)
  const state: NetworkFeeState = {
    blocked,
    notice,
    ...(submission ? { submission } : {}),
    reserveGas
  }
  const stateRef = useRef(state)
  stateRef.current = state
  const translateRef = useRef(t)
  translateRef.current = t
  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const feeRef = useRef(fee)
  feeRef.current = fee
  const transactionRef = useRef(transaction)
  transactionRef.current = transaction
  const sourceAddressRef = useRef(sourceAddress)
  sourceAddressRef.current = sourceAddress
  const nativeAvailableRawRef = useRef(nativeAvailableRaw)
  nativeAvailableRawRef.current = nativeAvailableRaw
  const walletSource = activeAccount?.walletSource
  const walletSourceRef = useRef(walletSource)
  walletSourceRef.current = walletSource
  const priorityScope = walletId ? gasStationNetworkScope(network) : null
  const payerScope = priorityScope
    ? `${priorityScope}:${walletId}:${accountId ?? ''}:${transaction.chainId}`
    : null
  // The page's state setter outlives this row, which unmounts during submission and quote refreshes.
  const fallbackOwner = useRef({})
  const payerOwner = onStateChange ?? fallbackOwner.current
  const priorityUse = useSettingsStore(store =>
    Boolean(priorityScope && store.gasStationPriorityUseScopes[priorityScope])
  )
  const settingsHydrated = useSettingsStore.persist.hasHydrated()

  useEffect(() => {
    bindNetworkFeeFunding(sessionKey, {
      owner: onStateChangeRef.current,
      notify: snapshot => {
        onStateChangeRef.current?.({
          ...stateRef.current,
          submission: gasStationSubmission(snapshot, nativeRef.current, translateRef.current)
        })
      }
    })
    return () => {
      if (!networkFeeSessionFrozen(sessionKey)) {
        bindNetworkFeeFunding(sessionKey, null)
        dismissNetworkFeeSession(sessionKey)
      }
    }
  }, [sessionKey])

  useEffect(() => {
    onStateChangeRef.current?.(state)
  }, [
    sessionKey,
    state.blocked,
    state.notice,
    state.reserveGas,
    state.submission?.submissionTitle,
    state.submission?.submissionDescription,
    state.submission?.submissionAmount?.value,
    state.submission?.submissionAmount?.symbol
  ])

  useEffect(() => {
    if (
      !settingsHydrated ||
      !payerScope ||
      catalog.loading ||
      catalogLoading ||
      !transaction.chainId
    )
      return
    if (session.review || session.fundingPhase) return
    initializeNetworkFeePayer(sessionKey, {
      owner: payerOwner,
      scope: payerScope,
      requestedPayer: transaction.requestedPayer,
      defaultPayer: defaultGasPayer({ priority: priorityUse, supported: catalog.supported })
    })
  }, [
    catalog.loading,
    catalog.supported,
    catalogLoading,
    payerOwner,
    payerScope,
    priorityUse,
    session.fundingPhase,
    session.review,
    sessionKey,
    settingsHydrated,
    transaction.chainId,
    transaction.requestedPayer
  ])

  useEffect(() => {
    if (!catalog.supported || catalog.loading || loading || session.fundingPhase) return
    if (stationOnly || nearFunding.loading) return
    if (stationFee.freezeUsd === null && stationFee.available !== '0') return
    const next = resolveContinueGasPayer({
      supported: catalog.supported,
      userSelected: session.userPayer !== null,
      payer: session.payer,
      nativeAvailableRaw,
      feeRaw: session.payer === 'station' ? stationFeeRaw : walletFeeRaw,
      l1FeeWei: fee?.l1FeeWei,
      stationAvailable: stationFee.available,
      stationFreezeUsd: stationFee.freezeUsd
    })
    if (next !== session.payer) setNetworkFeePayer(sessionKey, next)
  }, [
    catalog.loading,
    catalog.supported,
    fee?.l1FeeWei,
    loading,
    nativeAvailableRaw,
    nearFunding.loading,
    session.fundingPhase,
    session.payer,
    session.userPayer,
    sessionKey,
    stationOnly,
    stationFee.available,
    stationFee.freezeUsd,
    stationFeeRaw,
    walletFeeRaw
  ])

  const openReview = async (): Promise<
    { ok: true; review: GasStationReview } | { ok: false; error: string }
  > => {
    const current = transactionRef.current
    const currentFee = feeRef.current
    const address = sourceAddressRef.current
    const chains = currentGasStationChains()
    if (
      catalogLoading ||
      !supportsGasStationAccount(
        { chainId: current.chainId, family: current.family, sourceDomain: current.sourceDomain },
        chains,
        walletSourceRef.current
      )
    ) {
      return { ok: false, error: t('gasStation.unavailableOnChain') }
    }
    if (!currentFee || !address) return { ok: false, error: t('gasStation.unavailableOnChain') }
    const feeKey = networkFeeReviewKey(current.intentKey, currentFee)
    const scope = JSON.stringify([network, walletId, accountId, current.chainId, address])
    const opened = current.chainId.startsWith('near:')
      ? current.action
        ? await openNearGasStationReview({
            intentKey: current.intentKey,
            sourceAddress: address,
            action: current.action,
            scope,
            chainId: current.chainId,
            feeKey,
            chains
          })
        : { ok: false as const, error: t('gasStation.unavailableOnChain') }
      : openEvmGasStationReview({
          intentKey: current.intentKey,
          sourceAddress: address,
          nativeBalance: transactionRef.current.nativeAvailableRaw ?? '0',
          nativePrincipal: resolveNativePrincipalRaw(current),
          maximumNetworkFee: currentFee.raw,
          l1FeeWei: currentFee.l1FeeWei,
          chainId: current.chainId,
          feeKey,
          chains
        })
    if (opened.ok) {
      setNetworkFeeReview(sessionKey, opened.review)
      return opened
    }
    return {
      ok: false,
      error: t('gasStation.unavailableOnChain')
    }
  }

  const fund = async (request: {
    readonly review: GasStationReview
    readonly feeKey: string
    readonly continuation: GasStationFundingContinuation
    readonly activity?: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
    readonly describeCompletedError?: (cause: unknown) => string
  }) => {
    if (request.review.feeKey !== request.feeKey) {
      return { error: t('gasStation.quoteRefresh') }
    }
    return runGasStationFunding({
      sessionKey,
      start: {
        chainId: request.review.chainId,
        chain: request.review.chain,
        recipient: request.review.sourceAddress,
        amount: request.review.feeRaw,
        intentKey: request.review.intentKey,
        expiresAt: request.expiresAt,
        continuation: request.continuation,
        activity: request.activity
      },
      continue: request.continue,
      describeError: request.describeError,
      describeCompletedError: request.describeCompletedError,
      t
    })
  }

  useImperativeHandle(ref, () => ({
    dismiss: () => {
      forgetNetworkFeePayer(payerOwner)
      dismissNetworkFeeSession(sessionKey)
    },
    confirm: async input => {
      const current = readNetworkFeeSession(sessionKey)
      const resuming = current.fundingTaskId !== null
      if (current.payer !== 'station' && !stationOnly && !resuming) {
        await input.payWithWallet()
        return { error: null }
      }
      if (!input.station) return { error: t('gasStation.unavailableOnChain') }
      const currentFee = feeRef.current
      const currentTx = transactionRef.current
      if (!currentFee) return { error: t('gasStation.unavailableOnChain') }
      const feeKey = networkFeeReviewKey(currentTx.intentKey, currentFee)
      const address = sourceAddressRef.current
      const scope = JSON.stringify([network, walletId, accountId, currentTx.chainId, address])
      const draft = currentTx.chainId.startsWith('near:')
        ? currentTx.action
          ? {
              intentKey: currentTx.intentKey,
              sourceAddress: address,
              action: currentTx.action,
              scope,
              chainId: currentTx.chainId,
              feeKey
            }
          : undefined
        : {
            intentKey: currentTx.intentKey,
            sourceAddress: address,
            nativeBalance: currentTx.nativeAvailableRaw ?? '0',
            nativePrincipal: resolveNativePrincipalRaw(currentTx),
            maximumNetworkFee: currentFee.raw,
            l1FeeWei: currentFee.l1FeeWei,
            scope,
            chainId: currentTx.chainId,
            feeKey
          }
      const continueTask = async (task?: GasStationFundingTask) => {
        await input.station?.onComplete?.(task)
      }
      const describeError =
        input.station.describeError ??
        ((cause: unknown) => gasStationFeedback(cause, t, t('gasStation.gasRequestIncomplete')))
      const describeCompletedError =
        input.station.describeCompletedError ??
        ((cause: unknown) => (cause instanceof Error ? cause.message : t('dapp.gasReadyRetry')))
      // Show the submission view before preparing funding, which can wait on the network.
      // A kept task already has its amount; otherwise drop one left by an earlier attempt.
      setNetworkFeeFunding(sessionKey, {
        phase: 'funding',
        status: 'PENDING',
        ...(resuming ? {} : { amount: null })
      })
      try {
        return await confirmWithGasStation({
          payer: 'station',
          chainId: currentTx.chainId,
          walletSource: walletSourceRef.current,
          review: current.review,
          resume: resuming
            ? () =>
                runGasStationFunding({
                  sessionKey,
                  continue: continueTask,
                  describeError,
                  describeCompletedError,
                  t
                })
            : undefined,
          openReview: async () => openReview(),
          draft,
          beforeFund: input.station.beforeFund,
          onFundFailed: input.station.onFundFailed,
          fund,
          feeKey,
          continuation: input.station.continuation,
          activity: input.station.activity,
          expiresAt: input.station.expiresAt,
          continue: continueTask,
          describeError,
          describeCompletedError,
          t
        })
      } finally {
        if (networkFeeSessionFrozen(sessionKey)) {
          setNetworkFeeFunding(sessionKey, { phase: null, status: null })
        }
      }
    }
  }))

  if (catalog.supported && fee) {
    const preview = createGasStationPreview({
      walletId,
      accountId,
      networkMode: network,
      chainId: transaction.chainId,
      feeSelection,
      feePreview: {
        amountRaw: walletFeeRaw,
        fundingAmountRaw: nearChain ? nearFunding.amountRaw : undefined,
        tokenAmountRaw: tokenFeeRaw,
        loading: loading || nearFunding.loading,
        details: fee.details
          ? { ...fee.details, tierMaximumFeeWei: tierAmounts, l1FeeWei: fee.l1FeeWei }
          : null
      },
      nativeDecimals,
      nativeSymbol,
      payer,
      stationOnly,
      onPayerChange: next =>
        setNetworkFeePayer(
          sessionKey,
          next,
          payerScope ? { owner: payerOwner, scope: payerScope } : undefined
        ),
      onSelectSpeed: tier => void onFeeSelectionChange?.({ kind: 'tier', tier }),
      onFeeSelectionChange: next => void onFeeSelectionChange?.(next)
    })
    return (
      <GasStationNetworkFee
        preview={preview}
        usd={stationFee.displayUsd}
        loading={loading || nearFunding.loading}
        disabled={interactionDisabled}
        amount={formatBaseUnitAmount(fee.raw, fee.decimals)}
        symbol={formatSymbol(fee.symbol)}
        feeSelection={feeSelection}
        details={fee.details}
        onTierChange={tier => void onFeeSelectionChange?.({ kind: 'tier', tier })}
        onSelectionChange={onFeeSelectionChange}
        loadTierPreviews={loadTierPreviews}
        onDeposit={onDeposit}
        appearance={appearance}
      />
    )
  }
  return (
    fallback ?? (
      <AmountDisplay
        value={fee ? formatBaseUnitAmount(fee.raw, fee.decimals) : null}
        symbol={fee ? formatSymbol(fee.symbol) : ''}
        profile="fee"
      />
    )
  )
})

/** Review-page network fee. Support, payer, funding, and confirm stay inside Gas Station. */
export const NetworkFee = forwardRef<NetworkFeeHandle, NetworkFeeProps>(
  function NetworkFee(props, ref) {
    if (props.transaction) {
      return <ManagedNetworkFee {...props} transaction={props.transaction} ref={ref} />
    }
    return props.fallback ?? null
  }
)
