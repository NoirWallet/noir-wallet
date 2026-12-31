import { signingFailureMessage } from '@/services/hardware/signing-error'
import { USER_REJECTED_SIGNATURE_MESSAGE } from '@/lib/signing-rejection'
import { english, type Translator } from '@/i18n/translator'
import { formatSymbol, formatInsufficientNativeAndGasStationBalance } from '@/lib/format'
import { exceedsGasStationBalance } from '@/services/gas-station/fee-display'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import { InsufficientBalanceError } from '@/lib/errors'
import type {
  EvmTransferPrepareOptions,
  EvmTransferReview
} from '@/services/chains/evm/evm-wallet-client'
import { getChainAdapter } from '@/services/chains'
import { isTransferAmountSpendable } from '@/core/transactions/transfer-maximum'

const evmAdapter = getChainAdapter('evm')

export function getEvmSendBalanceState(input: {
  readonly availableRaw: string | null
  readonly amountRaw: string | null
  readonly coversFee: boolean
  readonly coverDebitExceedsBalance: boolean
}) {
  const available = input.availableRaw === null ? null : BigInt(input.availableRaw)
  return {
    hasBalance: available !== null && available > 0n,
    insufficientBalance:
      input.coverDebitExceedsBalance ||
      (!input.coversFee &&
        available !== null &&
        input.amountRaw !== null &&
        BigInt(input.amountRaw) > available)
  }
}

export function getEvmSendReviewError(
  review: EvmTransferReview,
  sourceAddress: string,
  balance?: Omit<Parameters<typeof getEvmTransferBalanceError>[0], 'maximumFeeRaw'>,
  t: Translator = english
): { kind: 'review' | 'balance'; message: string } | null {
  const summary = review.review.summary
  const fee = evmAdapter.transaction.reviewFee(review)
  if (
    !fee ||
    summary.schema !== 'evm.transaction.v1' ||
    summary.fields.from.toLowerCase() !== sourceAddress.toLowerCase()
  ) {
    return { kind: 'review', message: t('send.reviewSender') }
  }
  if (!balance) return null
  const message = getEvmTransferBalanceError({ ...balance, maximumFeeRaw: fee.amountRaw }, t)
  return message ? { kind: 'balance', message } : null
}

export function getEvmSendAmountState(input: {
  readonly amountRaw: string | null
  readonly spendableRaw: string
  readonly balanceKnown: boolean
  readonly coversFee: boolean
  readonly maxSelected: boolean
  readonly maximumKnown: boolean
}) {
  const positive = input.amountRaw !== null && BigInt(input.amountRaw) > 0n
  return {
    maxHighlighted:
      input.maxSelected ||
      (positive && input.amountRaw === input.spendableRaw && input.maximumKnown),
    validAmount:
      input.balanceKnown &&
      (input.coversFee ? positive : isTransferAmountSpendable(input.amountRaw, input.spendableRaw))
  }
}

export async function estimateRepricedEvmMaximum(input: {
  readonly assetId: string
  readonly recipient: string
  readonly availableRaw: string
  readonly nativeSymbol?: string
  readonly options: Pick<EvmTransferPrepareOptions, 'feeSelection' | 'executionMode'>
}) {
  const half = BigInt(input.availableRaw) / 2n
  const fee = await evmAdapter.transaction.estimateReviewedTransferFee(
    {
      assetId: input.assetId,
      recipient: input.recipient,
      amountRaw: half > 0n ? half.toString() : input.availableRaw
    },
    input.options
  )
  if (!fee) throw new Error('The wallet returned an invalid EVM review.')
  return resolveEvmNativeMaximumAmount(input.availableRaw, fee.amountRaw, input.nativeSymbol)
}

function insufficientBalance(nativeSymbol: string | undefined, t: Translator) {
  const symbol = formatSymbol(nativeSymbol)
  return symbol ? t('errors.asset', { symbol }) : t('swap.insufficient')
}

export function getEvmTokenFeeBalanceError(
  assetKind: 'native' | 'token',
  nativeAvailableRaw: string | undefined,
  nativeSymbol?: string,
  t: Translator = english
): string | null {
  if (
    assetKind !== 'token' ||
    (nativeAvailableRaw !== undefined && BigInt(nativeAvailableRaw) > 0n)
  ) {
    return null
  }
  return insufficientBalance(nativeSymbol, t)
}

export function getEvmTransferBalanceError(
  input: {
    readonly assetKind: 'native' | 'token'
    readonly transferAmountRaw: string
    readonly maximumFeeRaw: string
    readonly assetAvailableRaw: string
    readonly nativeAvailableRaw: string
    readonly nativeSymbol?: string
  },
  t: Translator = english
): string | null {
  if (
    input.assetKind === 'native' &&
    BigInt(input.transferAmountRaw) + BigInt(input.maximumFeeRaw) > BigInt(input.assetAvailableRaw)
  ) {
    return insufficientBalance(input.nativeSymbol, t)
  }
  if (
    input.assetKind === 'token' &&
    BigInt(input.nativeAvailableRaw) < BigInt(input.maximumFeeRaw)
  ) {
    return insufficientBalance(input.nativeSymbol, t)
  }
  return null
}

/** Token sends pay gas from the native asset, so a fee shortfall is not a send-asset error. */
export function getEvmSendNativeFeeError(input: {
  readonly assetKind: 'native' | 'token'
  readonly payer: 'token' | 'station'
  readonly tokenFeeBalanceError: string | null
  readonly previewBalanceError: string | null
}): string | null {
  if (input.assetKind !== 'token' || input.payer === 'station') return null
  return input.tokenFeeBalanceError ?? input.previewBalanceError
}

export function resolveEvmNativeMaximumAmount(
  availableRaw: string,
  maximumFeeRaw: string,
  nativeSymbol?: string
): string {
  if (!/^(0|[1-9][0-9]*)$/.test(availableRaw) || !/^(0|[1-9][0-9]*)$/.test(maximumFeeRaw)) {
    throw new Error('Invalid EVM maximum amount input')
  }
  const maximum = BigInt(availableRaw) - BigInt(maximumFeeRaw)
  if (maximum <= 0n) throw new InsufficientBalanceError(nativeSymbol)
  return maximum.toString()
}

export function resolveEvmSendNetworkFeeNotice(
  input: {
    readonly nativeFeeError: string | null
    readonly nativeSymbol?: string
    readonly gasStationSupported: boolean
    readonly stationAvailable: string | null
    readonly stationFreezeUsd: string | null
  },
  t: Translator = english
): string | null {
  if (!input.nativeFeeError) return null
  if (!input.gasStationSupported) return input.nativeFeeError
  const stationInsufficient =
    input.stationAvailable === '0' ||
    (input.stationAvailable !== null &&
      input.stationFreezeUsd !== null &&
      exceedsGasStationBalance(input.stationFreezeUsd, input.stationAvailable))
  if (!stationInsufficient) return null
  return formatInsufficientNativeAndGasStationBalance(input.nativeSymbol, t)
}

export function getEvmSendPrepareError(
  error: unknown,
  nativeSymbol?: string,
  t: Translator = english
): string {
  if (signingFailureMessage(error) === USER_REJECTED_SIGNATURE_MESSAGE) {
    return t('signing.rejected')
  }
  if (!(error instanceof EvmWalletClientError)) {
    return t('send.preparationFailed')
  }
  if (error.code === 'network-unavailable') {
    return t('send.networkUnavailable')
  }
  if (error.code === 'nonce-queue-unavailable') {
    return t('send.pendingQueue')
  }
  if (error.code === 'account-unavailable') return t('send.accountMissing', { network: 'EVM' })
  if (error.code === 'expired') return t('send.reviewExpired')
  if (error.code === 'review-unavailable') {
    return t('send.reviewUnavailable')
  }
  if (error.code === 'asset-unavailable') return t('send.assetUnavailable')
  if (error.code === 'invalid-request') return t('send.checkRecipient')
  if (error.code === 'insufficient-funds') {
    return insufficientBalance(nativeSymbol, t)
  }
  return t('send.preparationFailed')
}
