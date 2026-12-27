import { ZEC_DECIMALS } from '@/config/wallet'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { ReviewedShieldZcashDeposit } from '@/services/confidential/confidential-external-deposit'
import { NEAR_CONFIDENTIAL_LAYER } from './requests'

export function shieldDepositFee(payment: ReviewedShieldZcashDeposit) {
  return {
    networkFee: formatBaseUnitDecimalAmount(payment.feeZats, ZEC_DECIMALS),
    networkFeeExpiresAt: String(payment.submissionDeadline)
  }
}

const SHIELD_APPROVAL_FIELDS = [
  'amount',
  'symbol',
  'chainName',
  'assetId',
  'sourceAddress',
  'expectedReceive',
  'expectedSymbol',
  'quoteDifference',
  'feeSourceAmountRaw',
  'feeSourceDecimals',
  'feeBps',
  'networkFee',
  'networkFeeSymbol',
  'networkFeeExpiresAt',
  'destinationAddress',
  'destinationChainName',
  'destinationSymbol',
  'destinationAssetId'
] as const

export function shieldApprovalSummary(prepared: object): Readonly<Record<string, string>> {
  const record = prepared as Record<string, unknown>
  const summary: Record<string, string> = { layer: NEAR_CONFIDENTIAL_LAYER }
  for (const key of SHIELD_APPROVAL_FIELDS) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) summary[key] = value
  }
  return Object.freeze(summary)
}
