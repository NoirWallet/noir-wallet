import { NOIR_SEND_REFERRAL, NOIR_SWAP_REFERRAL } from '@/config/intents'
import type { ChainId } from '@/core/chains/domain'
import {
  assertDirectConfidentialWithdrawIntentBinding,
  fingerprintDirectConfidentialApproval,
  type ConfidentialFundingPlan,
  type ConfidentialQuote,
  type ConfidentialQuoteBinding,
  type ConfidentialSignedPayload,
  type ConfidentialWithdrawRow
} from '@/core/transactions/confidential-funding'
import type { OneClickViewer } from '@/core/transactions/domain/one-click-order'
import {
  readConfidentialQuoteAppFees,
  type ConfidentialFundingApi
} from '@/services/clients/near-intents/confidential/client'
import type { ConfidentialQuoteInput } from '@/services/clients/near-intents/confidential/types'
import { confidentialPrivateTokenId } from '@/services/clients/near-intents/confidential/token-id'

export function assertNearConfidentialWithdrawIntentBinding(
  input: Omit<Parameters<typeof assertDirectConfidentialWithdrawIntentBinding>[0], 'sourceTokenId'>
) {
  return assertDirectConfidentialWithdrawIntentBinding({
    ...input,
    sourceTokenId: confidentialPrivateTokenId(input.sourceAsset)
  })
}

export function withdrawalReferral(input: Pick<ConfidentialFundingPlan, 'operation' | 'purpose'>) {
  return input.operation === 'swap' || input.purpose === 'native-zec-swap'
    ? NOIR_SWAP_REFERRAL
    : NOIR_SEND_REFERRAL
}

export function directConfidentialRecipientType(
  operation: string | undefined
): 'CONFIDENTIAL_INTENTS' | 'DESTINATION_CHAIN' {
  return operation === 'swap' || operation === 'confidential-transfer'
    ? 'CONFIDENTIAL_INTENTS'
    : 'DESTINATION_CHAIN'
}

export function keepsFrozenConfidentialQuote(
  plan: Pick<ConfidentialFundingPlan, 'operation' | 'purpose' | 'swapQuote'>
): boolean {
  return (
    plan.operation === 'swap' ||
    plan.operation === 'confidential-transfer' ||
    plan.purpose === 'native-zec-swap' ||
    (plan.operation === 'withdraw' && plan.swapQuote !== undefined)
  )
}

export function confidentialOwnerOrderMatches(
  quote: ConfidentialQuote,
  viewer: OneClickViewer
): boolean {
  const order = quote.oneClickOrder
  return (
    order?.depositAddress === quote.quote.depositAddress &&
    order.viewer?.chainFamily === viewer.chainFamily &&
    order.viewer.walletAddress === viewer.walletAddress &&
    order.viewer.signingMode === viewer.signingMode
  )
}

export function directSpendQuoteInput(
  plan: ConfidentialFundingPlan,
  viewer: OneClickViewer
): ConfidentialQuoteInput {
  return {
    referral: withdrawalReferral(plan),
    originAsset: plan.source.protocolAssetId,
    destinationAsset: plan.destination.protocolAssetId,
    amountRaw: plan.source.amountRaw,
    signerId: plan.signerId,
    recipient: plan.destination.address,
    depositType: 'CONFIDENTIAL_INTENTS',
    refundType: 'CONFIDENTIAL_INTENTS',
    recipientType: directConfidentialRecipientType(
      plan.purpose === 'native-zec-swap' ? 'withdraw' : plan.operation
    ),
    slippageBps: plan.slippageBps,
    dry: false,
    viewer
  }
}

export async function signDirectConfidentialWithdraw(input: {
  readonly plan: ConfidentialFundingPlan
  readonly row: ConfidentialWithdrawRow
  readonly viewer: OneClickViewer
  readonly approvalExpiresAt?: number
  readonly quote: (input: ConfidentialQuoteInput) => Promise<ConfidentialQuote>
  readonly assertQuoteBinding: (quote: ConfidentialQuote, binding: ConfidentialQuoteBinding) => void
  readonly resolveSigning: () => { chainId: ChainId; standard: 'erc191' | 'nep413' }
  readonly generateIntent: ConfidentialFundingApi['generateIntent']
  readonly sign: (input: {
    chainId: ChainId
    payload: string
    expiresAt: number
  }) => Promise<ConfidentialSignedPayload>
  readonly now: () => number
}) {
  const { plan, row, viewer } = input
  const frozenQuote =
    keepsFrozenConfidentialQuote(plan) && plan.swapQuote?.quoteRequest.dry === false
      ? plan.swapQuote
      : undefined
  if (plan.purpose === 'native-zec-swap' && !frozenQuote) {
    throw new Error('Native ZEC swap quote is unavailable')
  }
  const quoteInput = directSpendQuoteInput(plan, viewer)
  // A frozen review quote without this signer's owner order cannot be signed.
  const quote =
    frozenQuote && confidentialOwnerOrderMatches(frozenQuote, viewer)
      ? frozenQuote
      : await input.quote(quoteInput)
  if (!confidentialOwnerOrderMatches(quote, viewer)) {
    throw new Error('Cluster withdraw quote is missing its owner-scoped status order')
  }
  input.assertQuoteBinding(quote, quoteInput)
  if (
    keepsFrozenConfidentialQuote(plan) &&
    (await fingerprintDirectConfidentialApproval(readConfidentialQuoteAppFees(plan.swapQuote))) !==
      (await fingerprintDirectConfidentialApproval(readConfidentialQuoteAppFees(quote)))
  ) {
    throw new Error('Shield swap fees changed. Review the transfer again.')
  }
  if (
    plan.operation === 'withdraw' &&
    plan.reviewedAppFeesFingerprint &&
    plan.reviewedAppFeesFingerprint !==
      (await fingerprintDirectConfidentialApproval([readConfidentialQuoteAppFees(quote)]))
  ) {
    throw new Error('Shield withdraw fees changed. Review the transfer again.')
  }
  if (
    !quote.quote.depositAddress ||
    BigInt(quote.quote.amountOut) < BigInt(plan.minimumOutputRaw) ||
    BigInt(quote.quote.minAmountOut) < BigInt(plan.minimumOutputRaw)
  ) {
    throw new Error('Shield withdraw quote changed. Review the transfer again.')
  }
  const { chainId, standard } = input.resolveSigning()
  const generated = await input.generateIntent({
    signerId: plan.signerId,
    depositAddress: quote.quote.depositAddress,
    standard
  })
  const binding = assertNearConfidentialWithdrawIntentBinding({
    intent: generated.intent,
    quote,
    signerId: plan.signerId,
    sourceAsset: plan.source.protocolAssetId,
    sourceAmountRaw: plan.source.amountRaw,
    destinationAsset: plan.destination.protocolAssetId,
    destinationAddress: plan.destination.address,
    now: input.now()
  })
  const signedPayload = await input.sign({
    chainId,
    payload: binding.payload,
    expiresAt: Math.min(binding.deadline, input.approvalExpiresAt ?? Infinity)
  })
  const signedRow = Object.freeze({
    ...row,
    amountRaw: quote.quote.amountOut,
    depositAddress: quote.quote.depositAddress,
    ...(quote.oneClickOrder ? { oneClickOrder: quote.oneClickOrder } : {}),
    deadline: binding.deadline,
    status: 'SIGNED',
    signedPayload
  }) satisfies ConfidentialWithdrawRow
  return {
    row: signedRow,
    expectedOutputRaw: quote.quote.amountOut,
    minimumOutputRaw: quote.quote.minAmountOut
  }
}
