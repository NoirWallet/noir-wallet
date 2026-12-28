import type { FundingSource, Network, QuoteBinding } from '@/types/wallet'
import type { OneClickOrder } from '@/core/transactions/one-click-order'

export interface PrepareNativeZecIntentsSwapInput {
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
  readonly fundingSource?: FundingSource
  readonly sourceAddress?: string
  readonly slippageBps: number
  readonly requestId?: string
}

export interface NativeZecIntentsSwapReview {
  readonly quoteId: string
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly amountZats: string
  readonly amountZec: string
  readonly depositAddress: string
  readonly destination: PrepareNativeZecIntentsSwapInput['destination']
  readonly destinationBlockchain: string
  readonly destinationSymbol: string
  readonly destinationDecimals: number
  readonly refundAddress: string
  readonly recipientType?: 'CONFIDENTIAL_INTENTS'
  readonly fundingSource?: FundingSource
  readonly sourceAddress?: string
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly appFeeBps?: number
  readonly expiresAt: number
  readonly quoteBinding: QuoteBinding
}

export interface NativeZecIntentsSwapRecord extends NativeZecIntentsSwapReview {
  readonly schemaVersion: 1 | 2
  readonly requestId?: string
  readonly slippageBps: number
  readonly createdAt: number
  readonly claimedTransactionId?: string
  readonly terminalStatus?: 'SUCCESS' | 'REFUNDED' | 'FAILED'
  readonly terminalAt?: number
}

/** Native ZEC Intents quotes persist a coordinator handle; 1Click deposits do not. */
export function isNativeZecIntentsSwapBinding(
  binding: QuoteBinding | undefined
): binding is QuoteBinding & { quoteHandle: string } {
  return (
    binding?.provider === 'near-intents' &&
    typeof binding.quoteHandle === 'string' &&
    binding.quoteHandle.length > 0
  )
}

/** Deadline for a reviewed 1Click ZEC deposit that is not a native Intents quote. */
export function readNearIntentsZcashDepositDeadline(
  binding: QuoteBinding | undefined,
  to: string | undefined
): number {
  if (
    !binding ||
    binding.provider !== 'near-intents' ||
    isNativeZecIntentsSwapBinding(binding) ||
    binding.recipientType === 'CONFIDENTIAL_INTENTS' ||
    !to ||
    binding.depositAddress !== to ||
    binding.oneClickOrder?.depositAddress !== to ||
    !binding.refundTo ||
    !Number.isSafeInteger(binding.deadline) ||
    binding.deadline! <= Date.now()
  ) {
    throw new Error('Swap quote changed. Review again.')
  }
  return binding.deadline!
}

export function isBonsaiNativeZecIntentsSwap(binding: QuoteBinding): boolean {
  return (
    binding.provider === 'near-intents' &&
    binding.recipientType === 'CONFIDENTIAL_INTENTS' &&
    binding.userAction === 'swap' &&
    binding.fundingSource === 'bonsai' &&
    binding.isCrossChain === true &&
    typeof binding.sourceAddress === 'string' &&
    binding.sourceAddress.length > 0 &&
    binding.refundTo === binding.sourceAddress
  )
}

function sameNativeZecDestination(
  left: NativeZecIntentsSwapReview['destination'],
  right: NativeZecIntentsSwapReview['destination']
): boolean {
  return (
    left.chainId === right.chainId &&
    left.assetId === right.assetId &&
    left.protocolAssetId === right.protocolAssetId &&
    left.recipient === right.recipient
  )
}

export function matchesNativeZecSwapReview(
  current: NativeZecIntentsSwapReview,
  reviewed: NativeZecIntentsSwapReview,
  scope: Pick<NativeZecIntentsSwapReview, 'network' | 'walletId' | 'accountId'>
): boolean {
  return (
    current.quoteId === reviewed.quoteId &&
    current.network === scope.network &&
    reviewed.network === scope.network &&
    current.walletId === scope.walletId &&
    reviewed.walletId === scope.walletId &&
    current.accountId === scope.accountId &&
    reviewed.accountId === scope.accountId &&
    current.amountZats === reviewed.amountZats &&
    current.depositAddress === reviewed.depositAddress &&
    sameNativeZecDestination(current.destination, reviewed.destination) &&
    sameNativeZecQuoteBinding(current.quoteBinding, reviewed.quoteBinding)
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
          ? sameNativeZecOneClickOrder(left.oneClickOrder, right.oneClickOrder)
          : right[key as keyof QuoteBinding] === value)
    )
  )
}

function sameNativeZecOneClickOrder(
  left: OneClickOrder | undefined,
  right: OneClickOrder | undefined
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
