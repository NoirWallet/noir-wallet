import type { Network, QuoteBinding } from '@/types/wallet'
import type { NearIntentsOrder } from '@/services/clients/near-intents/types'

export interface PrepareNativeZecNearIntentsSwapInput {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly amountZats: string
  readonly destination: Readonly<{
    chainId: string
    assetId: string
    protocolAssetId: string
    recipient?: string
  }>
  readonly refundAddress: string
  readonly recipientType?: 'DESTINATION_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly userAction?: 'swap'
  readonly fundingSource?: 'transparent' | 'shielded'
  readonly slippageBps: number
  readonly requestId?: string
}

export interface NativeZecNearIntentsSwapReview {
  readonly quoteId: string
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly amountZats: string
  readonly amountZec: string
  readonly depositAddress: string
  readonly destination: PrepareNativeZecNearIntentsSwapInput['destination']
  readonly destinationBlockchain: string
  readonly destinationSymbol: string
  readonly destinationDecimals: number
  readonly refundAddress: string
  readonly recipientType?: 'CONFIDENTIAL_INTENTS'
  readonly fundingSource?: 'transparent' | 'shielded'
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly appFeeBps?: number
  readonly expiresAt: number
  readonly quoteBinding: QuoteBinding
}

export interface NativeZecNearIntentsSwapRecord extends NativeZecNearIntentsSwapReview {
  readonly schemaVersion: 1 | 2
  readonly requestId?: string
  readonly slippageBps: number
  readonly createdAt: number
  readonly claimedTransactionId?: string
  readonly terminalStatus?: 'SUCCESS' | 'REFUNDED' | 'FAILED'
  readonly terminalAt?: number
}

const NATIVE_ZEC_REVIEW_EXPIRY_SKEW_MS = 5_000

export function sameNativeZecDestination(
  left: NativeZecNearIntentsSwapReview['destination'],
  right: NativeZecNearIntentsSwapReview['destination']
): boolean {
  return (
    left.chainId === right.chainId &&
    left.assetId === right.assetId &&
    left.protocolAssetId === right.protocolAssetId &&
    left.recipient === right.recipient
  )
}

export function nativeZecNearIntentsReviewChanged(input: {
  readonly current: NativeZecNearIntentsSwapReview
  readonly reviewed: NativeZecNearIntentsSwapReview
  readonly walletId: string
  readonly accountId: string
  readonly now?: number
  readonly checkRefundAddress?: boolean
}): boolean {
  const now = input.now ?? Date.now()
  const { current, reviewed } = input
  return (
    current.quoteId !== reviewed.quoteId ||
    current.walletId !== input.walletId ||
    current.accountId !== input.accountId ||
    current.amountZats !== reviewed.amountZats ||
    current.depositAddress !== reviewed.depositAddress ||
    (input.checkRefundAddress === true && current.refundAddress !== reviewed.refundAddress) ||
    !sameNativeZecDestination(current.destination, reviewed.destination) ||
    !sameNativeZecQuoteBinding(current.quoteBinding, reviewed.quoteBinding) ||
    current.expiresAt <= now + NATIVE_ZEC_REVIEW_EXPIRY_SKEW_MS
  )
}

export function sameNativeZecQuoteBinding(left: QuoteBinding, right: QuoteBinding): boolean {
  return (
    Boolean(left && right) &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(
      ([key, value]) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        (key === 'oneClickOrder'
          ? sameNativeZecNearIntentsOrder(left.oneClickOrder, right.oneClickOrder)
          : right[key as keyof QuoteBinding] === value)
    )
  )
}

function sameNativeZecNearIntentsOrder(
  left: NearIntentsOrder | undefined,
  right: NearIntentsOrder | undefined
): boolean {
  if (!left || !right) return left === right
  return (
    left.depositAddress === right.depositAddress &&
    left.depositMemo === right.depositMemo &&
    Boolean(left.viewer) === Boolean(right.viewer) &&
    left.viewer?.chainFamily === right.viewer?.chainFamily &&
    left.viewer?.walletAddress === right.viewer?.walletAddress &&
    left.viewer?.signingMode === right.viewer?.signingMode
  )
}

export function zatsToZec(amountZats: string): string {
  if (!/^[1-9][0-9]{0,77}$/.test(amountZats)) {
    throw new Error('Native ZEC swap amount is invalid')
  }
  const whole = BigInt(amountZats) / 100_000_000n
  const fraction = (BigInt(amountZats) % 100_000_000n).toString().padStart(8, '0')
  return `${whole}.${fraction}`.replace(/\.?0+$/, '')
}

export function zecToZats(amountZec: string): string {
  if (!/^(0|[1-9][0-9]{0,69})(\.[0-9]{1,8})?$/.test(amountZec)) {
    throw new Error('Native ZEC swap amount is invalid')
  }
  const [whole, fraction = ''] = amountZec.split('.')
  return (BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, '0') || '0')).toString()
}
