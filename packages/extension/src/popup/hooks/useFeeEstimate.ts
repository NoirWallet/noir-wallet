import { getChainAdapter } from '@/services/chains'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { getNu8SendQuoteFailure } from '@/services/send/zcash-send-validation'
import { marginalFeeForTier, type DepositEstimate } from '@/core/zcash/fee-policy'
import { ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'
import type { FeeQuote, FeeTier } from '@/config/fee'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSource, Nu8PaymentReview } from '@/types'
import { classifyError } from '@/lib/errors'
import {
  isZcashSendSyncRequired,
  useZcashSendSyncRecovery,
  type ZcashSendEstimateOutcome,
  type ZcashSendSyncRecoveryOptions
} from './useZcashSendSyncRecovery'

const zcashAdapter = getChainAdapter('zcash')

interface TierEstimate {
  insufficientBalance: boolean
  feeZats: number | null
  feeQuote: FeeQuote | null
  nu8?: Nu8PaymentReview
  amountZats?: string
  retryable?: boolean
  loading: boolean
  error: boolean
  errorMessage: string | null
  retry: () => void
}

export interface FeeEstimateState extends TierEstimate {
  feeTier: FeeTier
  fastAvailable: boolean
  feeByTier: Record<FeeTier, number | null>
  loadingByTier: Record<FeeTier, boolean>
  waitingForSync: boolean
}

interface UseFeeEstimateArgs {
  type: 'send' | 'shield'
  to?: string
  amount?: string
  memo?: string
  fundingSource?: FundingSource
  sourceAddress?: string
  feeTier?: FeeTier
  enabled?: boolean
  debounceMs?: number
  estimate?: (tier: FeeTier) => Promise<DepositEstimate>
  scopeKey?: string
  refreshOnExpiry?: boolean
  syncRecovery?: ZcashSendSyncRecoveryOptions
}

type EstimateState = Omit<TierEstimate, 'retry'> & {
  key: string
  syncRequiredAtHeight?: number | null
  retryAutomatically?: boolean
}
type Recovery = ReturnType<typeof useZcashSendSyncRecovery>
const emptyEstimate = {
  insufficientBalance: false,
  feeZats: null,
  feeQuote: null,
  loading: false,
  error: false,
  errorMessage: null
}

function useEstimateForTier(
  {
    type,
    to,
    amount,
    memo,
    fundingSource = 'shielded',
    sourceAddress,
    feeTier = 'standard',
    enabled = true,
    debounceMs = 500,
    estimate,
    scopeKey,
    refreshOnExpiry = true
  }: UseFeeEstimateArgs,
  draftKey: string,
  selected: boolean,
  recovery: Recovery
) {
  const { t } = useTranslation()
  const [generation, setGeneration] = useState(0)
  const [state, setState] = useState<EstimateState>({ ...emptyEstimate, key: '' })
  const sequence = useRef(0)
  const { canEstimateNormally, getPersistedHeight, markSyncRequired } = recovery
  const retry = useCallback(() => {
    if (canEstimateNormally()) setGeneration(value => value + 1)
  }, [canEstimateNormally])
  const active =
    enabled &&
    (type === 'shield' ||
      (!!to && (Number(amount) > 0 || (!!sourceAddress && amount === undefined)))) &&
    (!sourceAddress || selected)
  const key = JSON.stringify([draftKey, feeTier, active, scopeKey, generation])

  const request = useCallback(
    async (recovering: boolean, retrying = false): Promise<ZcashSendEstimateOutcome> => {
      if (!active || (!recovering && !canEstimateNormally())) return 'discarded'
      const current = ++sequence.current
      const startedAtHeight = getPersistedHeight()
      if (!retrying) setState({ ...emptyEstimate, loading: true, key })
      try {
        let expectedQuoteId: string | undefined
        let result: DepositEstimate & { amountZats?: string }
        if (estimate) result = await estimate(feeTier)
        else if (sourceAddress && to) {
          result = await zcashWalletRuntimeClient.quoteReceiverTransfer({
            intent: 'payment',
            sourceAddress,
            fundingSource,
            to,
            amount,
            feeTier
          })
        } else {
          const quote = await zcashWalletRuntimeClient.getFeeQuote()
          expectedQuoteId = quote.id
          const marginalFeeZats = marginalFeeForTier(feeTier, quote.standardMarginalFeeZats)
          result =
            type === 'shield'
              ? await zcashWalletRuntimeClient.estimateShieldFee(marginalFeeZats, quote.id)
              : await zcashAdapter.transaction.estimateFee({
                  to: to!,
                  amount: amount!,
                  memo,
                  fundingSource,
                  marginalFeeZats,
                  feeQuoteId: quote.id
                })
        }
        if (current !== sequence.current) return 'discarded'
        const feeZats = Number(result.feeZats)
        if (
          !Number.isSafeInteger(feeZats) ||
          feeZats <= 0 ||
          ('feeQuote' in result &&
            ((expectedQuoteId !== undefined && result.feeQuote.id !== expectedQuoteId) ||
              result.feeQuote.expiresAt <= Date.now() ||
              Number(result.marginalFeeZats) !==
                marginalFeeForTier(feeTier, result.feeQuote.standardMarginalFeeZats)))
        )
          throw new Error('Invalid network fee estimate')
        setState({
          insufficientBalance: false,
          feeZats,
          feeQuote: 'feeQuote' in result ? result.feeQuote : null,
          nu8: result.nu8,
          amountZats: result.amountZats,
          loading: false,
          error: false,
          errorMessage: null,
          key
        })
        return 'success'
      } catch (error) {
        if (current !== sequence.current) return 'discarded'
        const failure = sourceAddress
          ? getNu8SendQuoteFailure(error, false, t)
          : classifyError(error, undefined, t, t('send.feeUnavailable'))
        const syncRequired = isZcashSendSyncRequired(error)
        const insufficientBalance =
          'amountError' in failure ? failure.amountError : !!failure.balanceAsset
        setState({
          ...emptyEstimate,
          error: true,
          retryAutomatically:
            !retrying && !recovering && !syncRequired && !insufficientBalance && failure.retryable,
          retryable: failure.retryable,
          errorMessage: 'userMessage' in failure ? failure.userMessage : failure.message,
          insufficientBalance,
          ...(!recovering && syncRequired ? { syncRequiredAtHeight: startedAtHeight } : {}),
          key
        })
        return syncRequired ? 'sync-required' : 'error'
      }
    },
    [
      active,
      amount,
      canEstimateNormally,
      estimate,
      feeTier,
      fundingSource,
      getPersistedHeight,
      key,
      memo,
      sourceAddress,
      t,
      to,
      type
    ]
  )

  useEffect(() => {
    setState({ ...emptyEstimate, loading: active, key })
    if (!active) return
    const timer = setTimeout(() => void request(false), debounceMs)
    return () => {
      clearTimeout(timer)
      sequence.current += 1
    }
  }, [active, debounceMs, key, request])

  const currentState = state.key === key ? state : null
  const retryAutomatically = currentState?.retryAutomatically
  useEffect(() => {
    if (!selected || !retryAutomatically) return
    const timer = setTimeout(() => void request(false, true), 1_000)
    return () => clearTimeout(timer)
  }, [request, retryAutomatically, selected])
  const syncRequiredAtHeight = currentState?.syncRequiredAtHeight
  useEffect(() => {
    if (selected && syncRequiredAtHeight !== undefined) {
      markSyncRequired(ZCASH_SYNC_REQUIRED, syncRequiredAtHeight)
    }
  }, [markSyncRequired, selected, syncRequiredAtHeight])
  const quote = currentState?.feeQuote
  useEffect(() => {
    if (!quote || refreshOnExpiry === false) return
    const timer = setTimeout(retry, Math.max(0, quote.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [quote, refreshOnExpiry, retry])

  const {
    key: _key,
    syncRequiredAtHeight: _height,
    retryAutomatically: _retryAutomatically,
    ...estimateState
  }: EstimateState = currentState ?? { ...emptyEstimate, key, loading: active }
  return { ...estimateState, retry, request }
}

/** Each tier keeps the fee produced by its own WASM proposal. */
export function useSwapDepositFee(
  enabled: boolean,
  source: { readonly address: string } | null | undefined,
  fundingSource: FundingSource,
  feeTier: FeeTier,
  { amountIn, depositAddress }: { amountIn: string; depositAddress: string },
  options?: Pick<UseFeeEstimateArgs, 'scopeKey' | 'refreshOnExpiry'>
) {
  const sourceAddress = source?.address
  const estimateDeposit = useCallback(
    (tier: FeeTier, to = depositAddress) => {
      if (sourceAddress === undefined) throw new Error('Select a Zcash funding source.')
      return zcashWalletRuntimeClient.estimateDeposit({
        sourceAddress,
        fundingSource,
        amount: amountIn,
        to,
        feeTier: tier
      })
    },
    [sourceAddress, fundingSource, amountIn, depositAddress]
  )
  const feeEstimate = useFeeEstimate({
    type: 'send',
    to: depositAddress,
    amount: amountIn,
    fundingSource,
    feeTier,
    enabled: enabled && Boolean(sourceAddress && depositAddress),
    estimate: estimateDeposit,
    scopeKey: options?.scopeKey,
    refreshOnExpiry: options?.refreshOnExpiry
  })
  return { estimateDeposit, feeEstimate }
}

export function useFeeEstimate(args: UseFeeEstimateArgs): FeeEstimateState {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const rpcPreference = useSettingsStore(state => state.rpcEndpointPreferences.zcash)
  const rpcScope = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const draftKey = JSON.stringify([
    network,
    walletId,
    accountId,
    args.type,
    args.to,
    args.amount,
    args.memo,
    args.fundingSource,
    args.sourceAddress,
    rpcPreference,
    rpcScope,
    args.syncRecovery?.draftKey
  ])
  const fastAvailable = args.fundingSource !== 'bonsai'
  const fastSelected = fastAvailable && args.feeTier === 'fast'
  const recovery = useZcashSendSyncRecovery({
    options: args.type === 'send' ? args.syncRecovery : undefined,
    draftKey,
    retryKey: JSON.stringify([fastSelected, args.scopeKey]),
    canRetry: args.enabled !== false && !!args.to && Number(args.amount) > 0,
    retry: () => requestSelected(true)
  })
  const standard = useEstimateForTier(
    { ...args, feeTier: 'standard' },
    draftKey,
    !fastSelected,
    recovery
  )
  const fast = useEstimateForTier(
    { ...args, enabled: fastAvailable && args.enabled !== false, feeTier: 'fast' },
    draftKey,
    fastSelected,
    recovery
  )
  const { request: requestSelected, ...selected } = fastSelected ? fast : standard
  const retry = useCallback(() => {
    standard.retry()
    fast.retry()
  }, [standard.retry, fast.retry])
  return {
    ...selected,
    feeTier: fastSelected ? 'fast' : 'standard',
    fastAvailable,
    retry,
    waitingForSync: recovery.waitingForSync,
    feeByTier: { standard: standard.feeZats, fast: fast.feeZats },
    loadingByTier: { standard: standard.loading, fast: fast.loading }
  }
}
