import { parseZcashRecipient } from '@/core/zcash/address'
import { WALLET_CONFIG, ZEC_DECIMALS } from '@/config/wallet'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  getFundingAmountError,
  getFundingAmountErrorCopy,
  getFundingBalance,
  type FundingBalance
} from '@/core/wallet/funding-balance'
import {
  getShieldableTransparentBalance,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import { safeBig } from '@/lib/big'
import { classifyError, isUnmappedError } from '@/lib/errors'
import { isZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import type { AccountAddresses, Network, ZcashBalance } from '@/types/wallet'

export type ZcashPrivateSendFunding =
  | { fundingSource: 'bonsai'; sourceAddress: string }
  | { fundingSource: 'transparent'; sourceAddress?: never }

export function resolveZcashPrivateSendFunding(
  network: Network,
  fundingSource: string | undefined,
  sourceAddress: string | undefined
): ZcashPrivateSendFunding | null {
  if (fundingSource === undefined || fundingSource === 'transparent') {
    return sourceAddress === undefined ? { fundingSource: 'transparent' } : null
  }
  return fundingSource === 'bonsai' &&
    network === 'mainnet' &&
    typeof sourceAddress === 'string' &&
    sourceAddress.length > 0 &&
    sourceAddress.length <= 4096 &&
    !/[\s\u0000-\u001f\u007f]/.test(sourceAddress)
    ? { fundingSource, sourceAddress }
    : null
}

const NU8_AMOUNT_AND_FEE_MESSAGE = 'Not enough spendable ZEC to cover the amount and network fee.'

export function getNu8SendQuoteFailure(
  error: unknown,
  quoteExceedsBalance: boolean
): { message: string; amountError: boolean; retryable: boolean } {
  const message = error instanceof Error ? error.message : ''
  if (
    quoteExceedsBalance ||
    message === 'Bonsai balance does not cover the payment and fee' ||
    /\bInsufficientFunds\s*\{/.test(message)
  ) {
    return { message: NU8_AMOUNT_AND_FEE_MESSAGE, amountError: true, retryable: false }
  }
  if (isZcashPreBroadcastError(error)) {
    return { message: error.message, amountError: false, retryable: true }
  }
  if (!isUnmappedError(error)) {
    const failure = classifyError(error)
    if (!failure.balanceAsset) {
      return { message: failure.userMessage, amountError: false, retryable: failure.retryable }
    }
  }
  return {
    message: 'Could not quote this Quantum-Safe transfer.',
    amountError: false,
    retryable: true
  }
}

export function getBonsaiSendReceivers(account: ZcashBalance['bonsaiAccount']) {
  return (account?.receivers ?? [])
    .filter(receiver => receiver.confirmedZats !== '0' || receiver.pendingZats !== '0')
    .map(receiver => ({
      address: receiver.address,
      available: formatBaseUnitDecimalAmount(receiver.confirmedZats, ZEC_DECIMALS),
      pending: formatBaseUnitDecimalAmount(receiver.pendingZats, ZEC_DECIMALS)
    }))
}

export function getZcashFundingReceivers(
  option: FundingSourceOption,
  balance: ZcashBalance | null
) {
  if (option.disabledReason || !option.address) return []
  if (option.type !== 'bonsai') return [option]
  const receivers = getBonsaiSendReceivers(balance?.bonsaiAccount)
  return receivers.length ? receivers.map(receiver => ({ ...option, ...receiver })) : [option]
}

export function resolveZcashSendRecipientInput(input: string, network: Network) {
  const trimmed = input.trim()
  if (!trimmed) {
    return { recipient: null, formatError: null }
  }
  try {
    return { recipient: parseZcashRecipient(trimmed, network, true), formatError: null }
  } catch {
    return { recipient: null, formatError: 'Enter a valid Zcash address.' }
  }
}

export function shouldRetainZcashSendRecipient(
  recipient: string,
  accountAddresses: AccountAddresses | undefined
): boolean {
  const trimmed = recipient.trim()
  return !trimmed || !accountAddresses || !Object.values(accountAddresses).includes(trimmed)
}

export function isZcashSendRecipientReady(
  resolvedAddress: string,
  formatError: string | null,
  znsLoading: boolean
): boolean {
  return Boolean(resolvedAddress) && formatError === null && !znsLoading
}

/** Cap transparent sends at shieldable confirmed funds when locked UTXOs are present. */
export function resolveZcashTransparentShieldFundingBalance(
  balance: ZcashBalance | null | undefined
): FundingBalance {
  const funding = getFundingBalance(balance, 'transparent')
  const shieldable = getShieldableTransparentBalance(balance)
  return safeBig(funding.available).gt(shieldable)
    ? { available: shieldable, pending: funding.pending }
    : funding
}

export function resolveZcashTransparentShieldMaximum(
  balance: ZcashBalance | null | undefined,
  amount: string | null,
  fee: string | null
): string | null {
  if (amount === null || fee === null) return null
  const { available } = resolveZcashTransparentShieldFundingBalance(balance)
  return safeBig(amount).plus(fee).lte(available) ? amount : null
}

export function getZcashTransparentToShieldMoveAmountError(
  amount: string,
  balance: ZcashBalance | null | undefined,
  maximumAmount?: string | null
): string | undefined {
  const fundingError = getFundingAmountError(
    amount,
    resolveZcashTransparentShieldFundingBalance(balance),
    maximumAmount
  )
  if (fundingError) return getFundingAmountErrorCopy(fundingError)
  const value = safeBig(amount || '0')
  if (value.gt(0) && value.lt(WALLET_CONFIG.SHIELDING_THRESHOLD)) {
    return MIN_SHIELDING_BALANCE_MESSAGE
  }
  return undefined
}
