import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useSettingsStore } from '@/store/settings-store'
import type { FeeTier } from '@/config/fee'
import {
  estimateApprovalFee,
  loadEvmApprovalFeeTierPreviews,
  readShieldDepositFee,
  readShieldDepositFeeDeadline,
  readZcashApprovalFeePolicy,
  recheckTieredApprovalFee,
  renewShieldDepositFee
} from '@/services/dapp/dapp-approval-request'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import type { parseApprovalReview } from '../utils/review'
import type { useScope } from './use-scope'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { readDappEvmFeeSelection, readDappNetworkFeeTier, readNativeCurrency } from '../utils/fees'
import type { ApprovalActionFlags } from '../utils/actions'
import type { ApprovalRequestState } from './use-request'

export function useFees(
  input: ApprovalRequestState,
  { isSend, isShield }: ApprovalActionFlags,
  currentNetwork: ReturnType<typeof useScope>['currentNetwork'],
  review: ReturnType<typeof parseApprovalReview>
) {
  const { t } = useTranslation()
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const chainId = review.evmMessageSummary?.chainId ?? review.evmTransactionSummary?.chainId
  const catalogCurrency = chainId
    ? resolveEvmNetworkCatalog(currentNetwork, endpointSettings).find(
        network => network.chainId === chainId
      )?.nativeCurrency
    : undefined
  const nativeCurrency = readNativeCurrency(input.data, catalogCurrency)
  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const [feeReviewUpdating, setFeeReviewUpdating] = useState(false)
  const shieldFeeSubscription = useRef<AbortController | null>(null)
  const shieldFeeDeadline = readShieldDepositFeeDeadline(input.request, input.data)
  const hasShieldDepositFee = shieldFeeDeadline !== null
  const applyShieldFee = useCallback(
    (fee: ReturnType<typeof readShieldDepositFee>) => {
      input.setData((previous: Record<string, unknown>) => ({
        ...previous,
        networkFee: fee.networkFee,
        networkFeeExpiresAt: String(fee.expiresAt)
      }))
    },
    [input.setData]
  )

  useLayoutEffect(() => {
    if (!input.requestId || shieldFeeDeadline === null || input.isLoading || input.error) return
    const controller = new AbortController()
    shieldFeeSubscription.current = controller
    void renewShieldDepositFee(input.requestId, shieldFeeDeadline, controller.signal).then(fee => {
      if (fee && !controller.signal.aborted) applyShieldFee(fee)
    })
    return () => {
      controller.abort()
      shieldFeeSubscription.current = null
    }
  }, [input.requestId, shieldFeeDeadline, input.isLoading, input.error, applyShieldFee])

  const { fundingSource, isBonsai, bonsaiFee, usesFeeTiers, hasEnoughShieldingBalance } =
    readZcashApprovalFeePolicy(input.data, { isSend, isShield })

  const estimate = useCallback(
    async (tier: FeeTier) => {
      if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
      return estimateApprovalFee(input.requestId, tier, t('dapp.feeEstimateFailed'))
    },
    [input.requestId, t]
  )

  const feeEstimate = useFeeEstimate({
    type: isShield ? 'shield' : 'send',
    to: input.data.to,
    amount: input.data.amount,
    memo: input.data.memo,
    fundingSource,
    feeTier,
    estimate: usesFeeTiers ? estimate : undefined,
    enabled: usesFeeTiers && input.walletReady && hasEnoughShieldingBalance
  })
  const feeFailed = usesFeeTiers && hasEnoughShieldingBalance && feeEstimate.error
  const retryFee = feeFailed && feeEstimate.retryable
  const preparationError = feeFailed
    ? (feeEstimate.errorMessage ?? t('dapp.feeEstimateFailed'))
    : null
  const tieredFeeReady =
    !!feeEstimate.feeQuote &&
    feeEstimate.feeQuote.expiresAt > Date.now() &&
    feeEstimate.feeZats !== null &&
    !feeEstimate.loading &&
    !feeEstimate.error
  const latestFee = useRef({
    feeQuote: feeEstimate.feeQuote,
    feeZats: feeEstimate.feeZats,
    feeTier
  })
  latestFee.current = { feeQuote: feeEstimate.feeQuote, feeZats: feeEstimate.feeZats, feeTier }

  const recheckTieredFee = async () => {
    const { feeQuote, feeZats } = feeEstimate
    if (!tieredFeeReady || !feeQuote || feeZats === null) return null
    const approvalFee = await recheckTieredApprovalFee(input.requestId, {
      feeQuote,
      feeZats,
      feeTier
    })
    if (
      latestFee.current.feeQuote?.id !== feeQuote.id ||
      latestFee.current.feeZats !== feeZats ||
      latestFee.current.feeTier !== feeTier
    ) {
      return null
    }
    return approvalFee
  }

  const updateFeeReview = async (...args: Parameters<ApprovalRequestState['updateReview']>) => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    input.setIsLoading(true)
    setFeeReviewUpdating(true)
    try {
      await input.updateReview(...args)
    } finally {
      setFeeReviewUpdating(false)
      input.setIsLoading(false)
    }
  }

  const handleNetworkFeeTierChange = (feeTier: NetworkFeeTier) =>
    updateFeeReview(
      { kind: 'network-fee-tier', feeTier },
      'send.updateFeeFailed',
      'dapp.invalidFeeReview'
    )

  const handleEvmApprovalAmountChange = (amountRaw: string) =>
    updateFeeReview(
      { kind: 'evm-approval-amount', amountRaw },
      'dapp.capUpdateFailed',
      'dapp.invalidCapReview'
    )

  const handleEvmFeeSelectionChange = (feeSelection: EvmFeeSelection) =>
    updateFeeReview(
      { kind: 'evm-fee-selection', feeSelection },
      'send.updateFeeFailed',
      'dapp.invalidFeeReview'
    )

  const dappNetworkFeeTier = readDappNetworkFeeTier(input.data)
  const dappEvmFeeSelection = readDappEvmFeeSelection(
    input.data.feeSelection ?? { kind: 'tier', tier: dappNetworkFeeTier }
  )
  const loadEvmFeeTierPreviews = useCallback(async () => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    return loadEvmApprovalFeeTierPreviews(input.requestId, nativeCurrency, dappEvmFeeSelection, {
      unavailable: t('dapp.feePreviewUnavailable'),
      invalid: t('dapp.invalidFeePreview')
    })
  }, [
    input.requestId,
    nativeCurrency.decimals,
    nativeCurrency.symbol,
    input.data.feeSelection,
    input.data.feeTier,
    t
  ])

  const abortShieldFeeSubscription = () => {
    shieldFeeSubscription.current?.abort()
  }

  return {
    nativeCurrency,
    feeReviewUpdating,
    feeTier,
    setFeeTier,
    hasShieldDepositFee,
    applyShieldFee,
    abortShieldFeeSubscription,
    fundingSource,
    isBonsai,
    bonsaiFee,
    usesFeeTiers,
    hasEnoughShieldingBalance,
    feeEstimate,
    retryFee,
    preparationError,
    tieredFeeReady,
    recheckTieredFee,
    handleNetworkFeeTierChange,
    handleEvmApprovalAmountChange,
    handleEvmFeeSelectionChange,
    dappNetworkFeeTier,
    dappEvmFeeSelection,
    loadEvmFeeTierPreviews
  }
}
