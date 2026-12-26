import { useCallback, useLayoutEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useSettingsStore } from '@/store/settings-store'
import { isFundingSource } from '@/core/zcash/address'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import type { FeeTier, QuotedFeeEstimate } from '@/config/fee'
import type { AddressType } from '@/types/wallet'
import { getResponseErrorMessage } from '@/lib/errors'
import { hasEnoughTransparentBalanceToShield } from '@/core/zcash/shielding'
import {
  readBonsaiApprovalFee,
  readShieldDepositFee,
  renewShieldDepositFee
} from '@/popup/services/dapp-approval-request'
import {
  estimateNetworkFeeTierPreviews,
  type NetworkFeePreviews
} from '@/popup/services/network-fee-presentation'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import {
  readDappEvmFeeSelection,
  readDappNetworkFeeTier,
  readFeePreviewRaw,
  readNativeCurrency
} from '../utils/fees'

export function useFees(input: {
  readonly requestId: string | null
  readonly requestAction: string | undefined
  readonly requestData: unknown
  readonly data: any
  readonly setData: (value: any | ((previous: any) => any)) => void
  readonly isLoading: boolean
  readonly setIsLoading: (value: boolean) => void
  readonly error: string | { key: string }
  readonly walletReady: boolean
  readonly isSend: boolean
  readonly isShield: boolean
}) {
  const { t } = useTranslation()
  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const shieldFeeSubscription = useRef<AbortController | null>(null)
  const hasShieldDepositFee =
    input.requestAction === 'shieldReceive' &&
    typeof input.requestData === 'object' &&
    input.requestData !== null &&
    'networkFeeExpiresAt' in input.requestData
  const shieldFeeDeadline = hasShieldDepositFee ? Number(input.data.networkFeeExpiresAt) || 0 : null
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

  const fundingSource: AddressType = isFundingSource(input.data.fundingSource)
    ? input.data.fundingSource
    : 'shielded'
  const isBonsai = (input.isSend || input.isShield) && fundingSource === 'bonsai'
  const bonsaiFee = isBonsai ? readBonsaiApprovalFee(input.data.bonsaiFeeZats) : null
  const usesFeeTiers = (input.isSend || input.isShield) && !isBonsai
  const hasEnoughShieldingBalance =
    !input.isShield || isBonsai || hasEnoughTransparentBalanceToShield(input.data.amount)

  const estimateApprovalFee = useCallback(
    async (tier: FeeTier): Promise<QuotedFeeEstimate> => {
      if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
      const response = await chrome.runtime.sendMessage({
        type: 'ESTIMATE_APPROVAL_FEE',
        requestId: input.requestId,
        feeTier: tier
      })
      if (
        response?.error ||
        typeof response?.fee !== 'string' ||
        typeof response?.marginalFeeZats !== 'string' ||
        !response.feeQuote
      ) {
        throw new Error(getResponseErrorMessage(response) || t('dapp.feeEstimateFailed'))
      }
      return {
        feeZats: response.fee,
        marginalFeeZats: response.marginalFeeZats,
        feeQuote: response.feeQuote
      }
    },
    [input.requestId, t]
  )

  const feeEstimate = useFeeEstimate({
    type: input.isShield ? 'shield' : 'send',
    to: input.data.to,
    amount: input.data.amount,
    memo: input.data.memo,
    fundingSource,
    feeTier,
    estimate: usesFeeTiers ? estimateApprovalFee : undefined,
    enabled: usesFeeTiers && input.walletReady && hasEnoughShieldingBalance
  })
  const retryFee = usesFeeTiers && feeEstimate.error
  const preparationError = retryFee && !feeEstimate.retryable ? feeEstimate.errorMessage : null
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
    const marginalFeeZats = marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats)
    const approvalFee = await chrome.runtime.sendMessage({
      type: 'ESTIMATE_APPROVAL_FEE',
      requestId: input.requestId,
      marginalFeeZats,
      feeQuoteId: feeQuote.id
    })
    if (
      latestFee.current.feeQuote?.id !== feeQuote.id ||
      latestFee.current.feeZats !== feeZats ||
      latestFee.current.feeTier !== feeTier ||
      approvalFee?.error ||
      approvalFee?.marginalFeeZats !== String(marginalFeeZats) ||
      approvalFee?.feeQuote?.id !== feeQuote.id ||
      approvalFee?.fee !== String(feeZats)
    ) {
      return null
    }
    return { marginalFeeZats, feeQuoteId: feeQuote.id, feeTier, feeZats }
  }

  const handleNetworkFeeTierChange = async (nextTier: NetworkFeeTier) => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    input.setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_NETWORK_FEE_TIER_CHANGE',
        requestId: input.requestId,
        feeTier: nextTier
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('send.updateFeeFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidFeeReview'))
      }
      input.setData(updatedData)
    } finally {
      input.setIsLoading(false)
    }
  }

  const handleEvmApprovalAmountChange = async (amountRaw: string) => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    input.setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_APPROVAL_AMOUNT_CHANGE',
        requestId: input.requestId,
        amountRaw
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('dapp.capUpdateFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidCapReview'))
      }
      input.setData(updatedData)
    } finally {
      input.setIsLoading(false)
    }
  }

  const handleEvmFeeSelectionChange = async (feeSelection: EvmFeeSelection) => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    input.setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_FEE_SELECTION_CHANGE',
        requestId: input.requestId,
        feeSelection
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('send.updateFeeFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidFeeReview'))
      }
      input.setData(updatedData)
    } finally {
      input.setIsLoading(false)
    }
  }

  const dappNetworkFeeTier = readDappNetworkFeeTier(input.data)
  const dappEvmFeeSelection = readDappEvmFeeSelection(input.data)
  const loadEvmFeeTierPreviews = useCallback(async (): Promise<NetworkFeePreviews> => {
    if (!input.requestId) throw new Error(t('dapp.approvalUnavailable'))
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'DAPP_EVM_FEE_TIER_PREVIEWS',
      requestId: input.requestId
    })
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
      throw new Error(t('dapp.feePreviewUnavailable'))
    }
    const error = Reflect.get(response, 'error')
    if (typeof error === 'string') throw new Error(error)
    const values = Reflect.get(response, 'previews')
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new Error(t('dapp.invalidFeePreview'))
    }
    const { symbol, decimals } = readNativeCurrency(input.data)
    return estimateNetworkFeeTierPreviews(
      async tier => readFeePreviewRaw(values, tier),
      { symbol, decimals },
      dappEvmFeeSelection.kind === 'tier' ? dappEvmFeeSelection.tier : undefined
    )
  }, [
    input.requestId,
    input.data.nativeCurrency?.decimals,
    input.data.nativeCurrency?.symbol,
    input.data.feeSelection,
    input.data.feeTier,
    t
  ])

  const abortShieldFeeSubscription = () => {
    shieldFeeSubscription.current?.abort()
  }

  return {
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
