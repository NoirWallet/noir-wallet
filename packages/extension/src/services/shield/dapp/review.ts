import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  confidentialQuoteAppFeeBps,
  type ConfidentialFundingReview,
  type ExternalShieldDeposit
} from '@/services/confidential'
import { shieldSameDecimalsQuoteDifferenceRaw } from '@/services/confidential/shield-dapp-projection'
import type { buildShieldDepositFunding, ShieldReceiveRoute, ShieldTransferRoute } from './routes'

type DepositRoute = Extract<ShieldReceiveRoute, { kind: 'zcash' }>
type ReceiveRoute = Extract<ShieldReceiveRoute, { kind: 'receive' }>

function reviewFields(
  route: ShieldReceiveRoute | ShieldTransferRoute,
  chainName: string,
  sourceAmountRaw: string,
  expectedOutputRaw: string,
  feeBps: number
) {
  const { source, amountRaw } = route
  const destination = route.kind === 'transfer' ? route.destination : source
  const differenceRaw = shieldSameDecimalsQuoteDifferenceRaw(
    sourceAmountRaw,
    expectedOutputRaw,
    source.decimals === destination.decimals
  )
  return {
    amount: formatBaseUnitDecimalAmount(amountRaw, source.decimals),
    symbol: source.symbol,
    chainName,
    assetId: source.assetId,
    expectedReceive: formatBaseUnitDecimalAmount(expectedOutputRaw, destination.decimals),
    expectedSymbol: destination.symbol,
    feeSourceAmountRaw: sourceAmountRaw,
    feeSourceDecimals: String(source.decimals),
    feeBps: String(feeBps),
    ...(differenceRaw
      ? { quoteDifference: formatBaseUnitDecimalAmount(differenceRaw, source.decimals) }
      : {})
  }
}

function transferFields(route: ShieldTransferRoute) {
  return {
    destinationAddress: route.recipient,
    destinationChainName:
      route.funding.operation === 'confidential-transfer'
        ? 'NEAR Confidential'
        : route.chains.resolve(route.destination.chainId).displayName,
    destinationSymbol: route.destination.symbol,
    destinationAssetId: route.destination.assetId
  }
}

export function buildShieldDepositReview(
  route: DepositRoute,
  deposit: ExternalShieldDeposit,
  funding: ReturnType<typeof buildShieldDepositFunding>
) {
  return Object.freeze({
    planId: deposit.depositId,
    phase: deposit.phase,
    payloadFingerprint: funding.requestId,
    sourceAddress: funding.refundAddress,
    ...reviewFields(
      route,
      funding.source.chainName,
      route.amountRaw,
      deposit.expectedOutputRaw,
      confidentialQuoteAppFeeBps(deposit.quote)
    )
  })
}

function planFields(route: ReceiveRoute | ShieldTransferRoute, review: ConfidentialFundingReview) {
  const chainName =
    route.kind === 'transfer'
      ? route.chains.resolve(route.source.chainId).displayName
      : route.chainName
  const networkFee = review.sourceNetworkFee
  return {
    planId: review.planId,
    phase: review.phase,
    payloadFingerprint: review.payloadFingerprint,
    sourceAddress: review.sourceAddress,
    ...reviewFields(
      route,
      chainName,
      review.sourceAmountRaw,
      review.expectedOutputRaw,
      review.quoteAppFeeBps ?? 0
    ),
    ...(networkFee
      ? {
          networkFee: formatBaseUnitDecimalAmount(networkFee.raw, networkFee.decimals),
          networkFeeSymbol: networkFee.symbol
        }
      : {})
  }
}

export function buildShieldPlanReview(route: ReceiveRoute, review: ConfidentialFundingReview) {
  return Object.freeze(planFields(route, review))
}

export function buildShieldTransferReview(
  route: ShieldTransferRoute,
  review: ConfidentialFundingReview
) {
  return Object.freeze({ ...planFields(route, review), ...transferFields(route) })
}

export type ShieldReceiveReview =
  | ReturnType<typeof buildShieldDepositReview>
  | ReturnType<typeof buildShieldPlanReview>
export type ShieldTransferReview = ReturnType<typeof buildShieldTransferReview>
