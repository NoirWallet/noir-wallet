import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import { getQuoteFeeCapabilities } from '@/services/chains/quote-transfers'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import type { RheaExecutionReview } from './rhea/rhea-swap-client'
import { getNearBatchNetworkFee } from './swap-page-model'
import {
  getQuoteDepositReviewFee,
  loadQuoteDepositEvmFeePreviews,
  type PreparedQuoteDepositTransfer
} from './quote-deposit-transfer-client'

export function swapFeeControls(family: unknown) {
  const capabilities = getQuoteFeeCapabilities(family)
  const picker = capabilities?.tiers ?? null
  return {
    picker,
    customGas: picker !== null && liveFeePolicy[picker].customGas,
    gasStation: capabilities?.gasStation === true
  }
}

export function signingNetworkFee(
  review: RheaExecutionReview | null,
  source: WalletOwnedQuoteAsset | null
) {
  return (review?.kind === 'batch' || review?.kind === 'exchange') && source
    ? getNearBatchNetworkFee(review.review.networkFeeYocto, source.networkFeeAsset.metadata)
    : null
}

export function publicSendFeeAmount({
  source,
  prepared,
  signing,
  crossChain
}: {
  source: WalletOwnedQuoteAsset | null
  prepared: PreparedQuoteDepositTransfer | null
  signing: RheaExecutionReview | null
  crossChain?: { reviewedRaw?: string }
}): string | null {
  if (!source) return null
  if (signing?.kind === 'batch') {
    const batch = signing.review
    if (!crossChain) return batch.networkFeeYocto
    return nearGasStationPreviewFundingAmount({
      nativeBalance: source.networkFeeAsset.balance.availableRaw,
      nativePrincipal: source.asset.asset.kind === 'native' ? (crossChain.reviewedRaw ?? '0') : '0',
      maximumNetworkFee: batch.networkFeeYocto,
      storageReserve: batch.storageReserveYocto,
      attachedDeposits: batch.attachedDepositsYocto
    })
  }
  if (
    !prepared ||
    !getQuoteFeeCapabilities(source.family)?.gasStation ||
    prepared.family !== source.family ||
    prepared.source.sourceAssetId !== source.sourceAssetId ||
    prepared.source.refundAddress !== source.refundAddress
  )
    return null
  return getQuoteDepositReviewFee(prepared)?.amountRaw ?? null
}

export function reviewFeeControls(
  prepared: PreparedQuoteDepositTransfer | null,
  tier: NetworkFeeTier | undefined,
  executionMode: QuoteDepositExecutionMode = 'main'
) {
  const { picker, customGas } = swapFeeControls(prepared?.family)
  if (!customGas || prepared?.family !== 'evm') return { picker }
  const summary = prepared.review.review.summary
  const fields = summary.schema === 'evm.transaction.v1' ? summary.fields : null
  return {
    picker,
    amountRaw: fields?.maximumFeeWei,
    details: fields
      ? {
          gasLimit: fields.gasLimit,
          maxFeePerGasWei: fields.maxFeePerGasWei ?? null,
          maxPriorityFeePerGasWei: fields.maxPriorityFeePerGasWei ?? null,
          gasPriceWei: fields.gasPriceWei,
          transactionType:
            fields.transactionType === 'legacy' ? ('legacy' as const) : ('eip1559' as const)
        }
      : undefined,
    loadTierPreviews: () => loadQuoteDepositEvmFeePreviews(prepared, executionMode, tier)
  }
}
