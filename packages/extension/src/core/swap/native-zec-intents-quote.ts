import { parseZcashAddress } from '@/core/address-book/address-book'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/transactions/native-zec-intents-swap'

const AMOUNT_PATTERN = /^[1-9][0-9]{0,77}$/

export function isNativeZecIntentsAmount(amount: string): boolean {
  return AMOUNT_PATTERN.test(amount)
}

export function validateNativeZecIntentsQuote(
  input: Pick<
    PrepareNativeZecIntentsSwapInput,
    'amountZats' | 'network' | 'recipientType' | 'fundingSource' | 'sourceAddress'
  >,
  quote: Readonly<{
    amountIn: string
    amountOut: string
    minAmountOut: string
    deadline: string
    depositAddress: string
    depositMemo?: string
  }>,
  hardwareViewer: boolean,
  now: number
): number {
  const expiresAt = Date.parse(quote.deadline)
  if (
    quote.amountIn !== input.amountZats ||
    !isNativeZecIntentsAmount(quote.amountOut) ||
    !isNativeZecIntentsAmount(quote.minAmountOut) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now
  ) {
    throw new Error('Native ZEC Intents quote changed its amount or deadline')
  }
  const deposit = parseZcashAddress(quote.depositAddress, input.network)
  if (
    input.fundingSource === 'bonsai' &&
    (quote.depositMemo !== undefined || quote.depositAddress === input.sourceAddress)
  ) {
    throw new Error('Native ZEC Intents Bonsai deposit is unsupported')
  }
  if (
    input.recipientType === 'CONFIDENTIAL_INTENTS' &&
    input.fundingSource === 'transparent' &&
    !deposit.scheme.startsWith('zcash-transparent-')
  ) {
    throw new Error('Native ZEC Confidential quote requires a transparent deposit address')
  }
  if (hardwareViewer && quote.depositMemo !== undefined) {
    throw new Error('Confidential swap requires a deposit without a memo')
  }
  return expiresAt
}
