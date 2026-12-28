import { formatInsufficientBalance } from '@/lib/format'
import { InsufficientBalanceError } from '@/lib/errors'
import type { EvmTransferReview } from '@/services/chains/evm/evm-wallet-client'
import { getChainAdapter } from '@/services/chains'
import { isTransferAmountSpendable } from '@/core/transactions/transfer-maximum'

const evmAdapter = getChainAdapter('evm')

export type EvmSendSourceMode = 'main' | 'private'

export function getEvmSendReviewError(
  review: EvmTransferReview,
  sourceAddress: string,
  balance: Omit<Parameters<typeof getEvmTransferBalanceError>[0], 'maximumFeeRaw'>
): { kind: 'review' | 'balance'; message: string } | null {
  const summary = review.review.summary
  const fee = evmAdapter.transaction.reviewFee(review)
  if (
    !fee ||
    summary.schema !== 'evm.transaction.v1' ||
    summary.fields.from.toLowerCase() !== sourceAddress.toLowerCase()
  ) {
    return { kind: 'review', message: 'Check the sending account and review the transfer again.' }
  }
  const message = getEvmTransferBalanceError({ ...balance, maximumFeeRaw: fee.amountRaw })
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

export function getEvmPreviewFeeRaw(preview: {
  readonly loading: boolean
  readonly amountRaw: string | null
  readonly details: { readonly l1FeeWei?: string | null } | null
}) {
  if (preview.loading || preview.amountRaw === null) return null
  return preview.details?.l1FeeWei
    ? (BigInt(preview.amountRaw) + BigInt(preview.details.l1FeeWei)).toString()
    : preview.amountRaw
}

export async function estimateRepricedEvmMaximum(input: {
  readonly assetId: string
  readonly recipient: string
  readonly availableRaw: string
  readonly nativeSymbol?: string
  readonly options: Parameters<typeof evmAdapter.transaction.buildTransaction>[1]
}) {
  const half = BigInt(input.availableRaw) / 2n
  return evmAdapter.transaction.probe(
    [
      {
        assetId: input.assetId,
        recipient: input.recipient,
        amountRaw: half > 0n ? half.toString() : input.availableRaw
      },
      input.options
    ],
    review => {
      const fee = evmAdapter.transaction.reviewFee(review)
      if (!fee) throw new Error('The wallet returned an invalid EVM review.')
      return resolveEvmNativeMaximumAmount(input.availableRaw, fee.amountRaw, input.nativeSymbol)
    },
    true
  )
}

export function getEvmTokenFeeBalanceError(
  assetKind: 'native' | 'token',
  nativeAvailableRaw: string | undefined,
  nativeSymbol?: string
): string | null {
  if (
    assetKind !== 'token' ||
    (nativeAvailableRaw !== undefined && BigInt(nativeAvailableRaw) > 0n)
  ) {
    return null
  }
  return formatInsufficientBalance(nativeSymbol)
}

export function getEvmTransferBalanceError(input: {
  readonly assetKind: 'native' | 'token'
  readonly transferAmountRaw: string
  readonly maximumFeeRaw: string
  readonly assetAvailableRaw: string
  readonly nativeAvailableRaw: string
  readonly nativeSymbol?: string
}): string | null {
  if (
    input.assetKind === 'native' &&
    BigInt(input.transferAmountRaw) + BigInt(input.maximumFeeRaw) > BigInt(input.assetAvailableRaw)
  ) {
    return formatInsufficientBalance(input.nativeSymbol)
  }
  if (
    input.assetKind === 'token' &&
    BigInt(input.nativeAvailableRaw) < BigInt(input.maximumFeeRaw)
  ) {
    return formatInsufficientBalance(input.nativeSymbol)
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
