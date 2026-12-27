import {
  confidentialQuoteAppFeeBps,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval,
  type ConfidentialFundingPlan,
  type ConfidentialFundingReview,
  type ConfidentialQuote
} from './confidential-funding-model'
import { readConfidentialQuoteAppFees } from './confidential-funding-api'
import { quoteDeadline, validQuoteTimeEstimateSeconds } from './confidential-funding-quotes'
import {
  keepsFrozenConfidentialQuote,
  type PrepareConfidentialFundingInput
} from './confidential-funding-route'
import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import { parsePreparedEvmTransfer } from '@/infrastructure/chains/evm'
import { parsePreparedNearConfidentialDeposit } from '@/infrastructure/chains/near'

export function isNearConfidentialDeposit(transfer: unknown): boolean {
  if (!transfer || typeof transfer !== 'object') return false
  const kind = (transfer as { kind?: unknown }).kind
  return kind === 'intents-deposit' || kind === 'confidential-ft-deposit'
}

function reviewNearPreparedDeposit(plan: ConfidentialFundingPlan) {
  const transfer = plan.preparedDeposit?.preparedTransfer
  if (!isNearConfidentialDeposit(transfer)) return null
  try {
    return parsePreparedNearConfidentialDeposit(transfer)
  } catch {
    return null
  }
}

export function reviewFromPlan(
  plan: ConfidentialFundingPlan,
  assets: AssetRegistry
): ConfidentialFundingReview {
  const nearKind =
    reviewNearPreparedDeposit(plan) !== null ||
    isNearConfidentialDeposit(plan.preparedDeposit?.preparedTransfer)
  const nearPrepared = nearKind ? reviewNearPreparedDeposit(plan) : null
  const prepared =
    nearKind || !plan.preparedDeposit
      ? null
      : parsePreparedEvmTransfer(plan.preparedDeposit.preparedTransfer)
  const sourceFeeAsset = nearPrepared
    ? assets.list(parseChainId('near:mainnet').id).find(entry => entry.asset.kind === 'native')
    : prepared
      ? assets
          .list(parseChainId(plan.source.chainId).id)
          .find(entry => entry.asset.kind === 'native')
      : undefined
  const quoteTimeEstimateSeconds =
    plan.operation === 'deposit'
      ? plan.depositQuote?.quote.timeEstimate
      : keepsFrozenConfidentialQuote(plan)
        ? plan.swapQuote?.quote.timeEstimate
        : plan.operation === 'withdraw'
          ? plan.quoteTimeEstimateSeconds
          : undefined
  const quoteAppFeeBps =
    plan.reviewedAppFeeBps ?? confidentialQuoteAppFeeBps(plan.swapQuote ?? plan.depositQuote)
  return Object.freeze({
    planId: plan.planId,
    ...(plan.purpose ? { purpose: plan.purpose } : {}),
    ...(plan.operation ? { operation: plan.operation } : {}),
    ...(plan.sourceDomain ? { sourceDomain: plan.sourceDomain } : {}),
    ...(plan.destinationDomain ? { destinationDomain: plan.destinationDomain } : {}),
    network: plan.network,
    keyDomainId: plan.keyDomainId,
    accountId: plan.accountId,
    transactionId: plan.transactionId,
    phase: plan.phase,
    payloadFingerprint: plan.approvalFingerprint,
    expiresAt: plan.approvalExpiresAt,
    requiresDeposit: plan.requiresDeposit,
    ...(plan.depositQuote?.quote.depositAddress
      ? { depositAddress: plan.depositQuote.quote.depositAddress }
      : {}),
    sourceAmountRaw: plan.source.amountRaw,
    expectedOutputRaw: plan.expectedOutputRaw,
    minimumOutputRaw: plan.minimumOutputRaw,
    sourceAddress: plan.source.address,
    destinationAddress: plan.destination.address,
    ...(plan.externalRecipient ? { externalRecipient: plan.externalRecipient } : {}),
    withdrawCount: plan.withdraws.length,
    ...(validQuoteTimeEstimateSeconds(quoteTimeEstimateSeconds)
      ? { quoteTimeEstimateSeconds }
      : {}),
    ...(quoteAppFeeBps > 0 || plan.operation === 'swap' || plan.purpose === 'native-zec-swap'
      ? { quoteAppFeeBps }
      : {}),
    ...(plan.operation === 'swap' || plan.purpose === 'native-zec-swap'
      ? {
          slippageBps: plan.slippageBps,
          ...(plan.swapQuote?.quote.withdrawFee !== undefined
            ? { quoteWithdrawFeeRaw: plan.swapQuote.quote.withdrawFee }
            : {}),
          ...(plan.swapQuote?.quote.refundFee !== undefined
            ? { quoteRefundFeeRaw: plan.swapQuote.quote.refundFee }
            : {})
        }
      : {}),
    ...(nearPrepared && sourceFeeAsset
      ? {
          sourceNetworkFee: Object.freeze({
            raw: nearPrepared.maximumFeeYocto,
            symbol: sourceFeeAsset.metadata.symbol,
            decimals: sourceFeeAsset.metadata.decimals,
            storageReserveRaw: nearPrepared.storageReserveYocto,
            attachedDepositsRaw:
              'wrapAmountYocto' in nearPrepared && 'storageFeeYocto' in nearPrepared
                ? (
                    BigInt(nearPrepared.wrapAmountYocto) + BigInt(nearPrepared.storageFeeYocto)
                  ).toString()
                : 'storageFeeYocto' in nearPrepared
                  ? (BigInt(nearPrepared.storageFeeYocto) + 1n).toString()
                  : '0'
          })
        }
      : {}),
    ...(prepared && sourceFeeAsset
      ? {
          sourceNetworkFee: Object.freeze({
            raw: (
              BigInt(prepared.transaction.gasLimit) *
              BigInt(
                prepared.transaction.type === 'legacy'
                  ? prepared.transaction.gasPrice
                  : prepared.transaction.maxFeePerGas
              )
            ).toString(),
            symbol: sourceFeeAsset.metadata.symbol,
            decimals: sourceFeeAsset.metadata.decimals
          }),
          sourceEvmFee: Object.freeze({
            transactionType: prepared.transaction.type,
            gasLimit: prepared.transaction.gasLimit,
            ...(prepared.transaction.type === 'legacy'
              ? { gasPriceWei: prepared.transaction.gasPrice }
              : {
                  maxFeePerGasWei: prepared.transaction.maxFeePerGas,
                  maxPriorityFeePerGasWei: prepared.transaction.maxPriorityFeePerGas
                })
          })
        }
      : {})
  })
}

export function directApprovalIntent(plan: ConfidentialFundingPlan): unknown {
  return {
    dappSiteFingerprint: plan.dappSiteFingerprint,
    network: plan.network,
    keyDomainId: plan.keyDomainId,
    accountId: plan.accountId,
    operation: plan.operation,
    sourceDomain: plan.sourceDomain,
    destinationDomain: plan.destinationDomain,
    source: plan.source,
    destination: plan.destination,
    signerId: plan.signerId,
    externalRecipient: plan.externalRecipient,
    purpose: plan.purpose,
    addressIndex: plan.addressIndex,
    slippageBps: plan.slippageBps,
    expectedOutputRaw: plan.expectedOutputRaw,
    minimumOutputRaw: plan.minimumOutputRaw,
    expiresAt: plan.approvalExpiresAt,
    depositQuote: plan.depositQuote,
    swapQuote: plan.swapQuote,
    reviewedAppFeesFingerprint: plan.reviewedAppFeesFingerprint,
    preparedDeposit: plan.preparedDeposit,
    withdraws: plan.withdraws
  }
}

type PreparedDeposit = ConfidentialFundingPlan['preparedDeposit']
type WithdrawPreviews = Readonly<{
  amounts: readonly string[]
  quotes: readonly ConfidentialQuote[]
}>

type FundingPlanScope = Pick<ConfidentialFundingPlan, 'network' | 'keyDomainId' | 'accountId'>

type PreparedFundingPlanInput = {
  input: PrepareConfidentialFundingInput
  planId: string
  createdAt: number
  dedupKey: string
  destinationAddress: string
  sourceAddress: string
  baseline: string
  preparedDeposit?: PreparedDeposit
}

export async function buildDirectFundingPlan(
  details: PreparedFundingPlanInput & {
    input: PrepareConfidentialFundingInput & FundingPlanScope
    isDeposit: boolean
    quote: ConfidentialQuote
    spendRaw: string
    signerId: string
    addressIndex: number
    dappSiteFingerprint?: string
    now: () => number
  }
): Promise<ConfidentialFundingPlan> {
  const {
    input,
    planId,
    createdAt,
    dedupKey,
    destinationAddress,
    sourceAddress,
    baseline,
    preparedDeposit,
    isDeposit,
    quote,
    spendRaw,
    signerId,
    addressIndex,
    dappSiteFingerprint,
    now
  } = details
  const approvalExpiresAt = Math.min(
    quoteDeadline(quote),
    isDeposit ? Number.MAX_SAFE_INTEGER : Date.parse(String(quote.quoteRequest.deadline ?? '')),
    preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER
  )
  if (!Number.isSafeInteger(approvalExpiresAt) || approvalExpiresAt <= now()) {
    throw new Error('Shield quote has expired')
  }
  const draft: ConfidentialFundingPlan = Object.freeze({
    schemaVersion: 1,
    planId,
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    operation: input.operation,
    sourceDomain: input.sourceDomain,
    destinationDomain: input.destinationDomain,
    ...(dappSiteFingerprint ? { dappSiteFingerprint } : {}),
    transactionId: `tx:confidential:${planId}`,
    phase: 'prepared',
    source: Object.freeze({
      ...input.source,
      address: sourceAddress,
      amountRaw: spendRaw
    }),
    destination: Object.freeze({ ...input.destination, address: destinationAddress }),
    signerId: signerId,
    ...(input.externalRecipient ? { externalRecipient: input.externalRecipient } : {}),
    ...(input.purpose ? { purpose: input.purpose } : {}),
    addressIndex: addressIndex,
    slippageBps: input.slippageBps,
    requiresDeposit: isDeposit,
    confidentialBaselineRaw: baseline,
    ...(isDeposit ? { depositQuote: quote, preparedDeposit } : { swapQuote: quote }),
    approvalFingerprint: '0'.repeat(64),
    approvalExpiresAt,
    expectedOutputRaw: quote.quote.amountOut,
    minimumOutputRaw: quote.quote.minAmountOut,
    splitSourceAmounts: Object.freeze(isDeposit ? [] : [spendRaw]),
    withdraws: Object.freeze(
      isDeposit
        ? []
        : [
            {
              sequence: 0,
              sourceAmountRaw: spendRaw,
              amountRaw: quote.quote.amountOut,
              depositAddress: '',
              destinationAddress,
              destinationChain: input.destination.chainName,
              token: input.destination.protocolAssetId,
              deadline: quoteDeadline(quote),
              status: 'PREPARED'
            }
          ]
    ),
    dedupKey,
    createdAt,
    updatedAt: createdAt
  })
  return Object.freeze({
    ...draft,
    approvalFingerprint: await fingerprintDirectConfidentialApproval(directApprovalIntent(draft))
  })
}

export async function buildClusterFundingPlan(
  details: PreparedFundingPlanInput & {
    input: PrepareConfidentialFundingInput & FundingPlanScope
    depositQuote?: ConfidentialQuote
    previews: WithdrawPreviews
    withdrawSigner: string
    addressIndex: number
    requiresDeposit: boolean
  }
): Promise<ConfidentialFundingPlan> {
  const {
    input,
    planId,
    createdAt,
    dedupKey,
    destinationAddress,
    sourceAddress,
    baseline,
    preparedDeposit,
    depositQuote,
    previews,
    withdrawSigner,
    addressIndex,
    requiresDeposit
  } = details
  const expectedOutputRaw = previews.quotes
    .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
    .toString()
  const minimumOutputRaw = previews.quotes
    .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
    .toString()
  const approvalExpiresAt = Math.min(
    preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER,
    depositQuote ? quoteDeadline(depositQuote) : Number.MAX_SAFE_INTEGER,
    ...previews.quotes.map(quoteDeadline)
  )
  const draft: ConfidentialFundingPlan = Object.freeze({
    schemaVersion: 1,
    operation: 'cluster',
    sourceDomain: input.sourceDomain,
    destinationDomain: input.destinationDomain,
    planId,
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    transactionId: `tx:confidential:${planId}`,
    phase: 'prepared',
    source: Object.freeze({ ...input.source, address: sourceAddress }),
    destination: Object.freeze({ ...input.destination, address: destinationAddress }),
    signerId: withdrawSigner,
    addressIndex: addressIndex,
    slippageBps: input.slippageBps,
    requiresDeposit,
    confidentialBaselineRaw: baseline,
    ...(depositQuote && preparedDeposit ? { depositQuote, preparedDeposit } : {}),
    reviewedAppFeesFingerprint: await fingerprintDirectConfidentialApproval(
      previews.quotes.map(readConfidentialQuoteAppFees)
    ),
    approvalFingerprint: '0'.repeat(64),
    approvalExpiresAt,
    expectedOutputRaw,
    minimumOutputRaw,
    splitSourceAmounts: previews.amounts,
    withdraws: Object.freeze(
      previews.quotes.map((quote, sequence) =>
        Object.freeze({
          sequence,
          sourceAmountRaw: previews.amounts[sequence],
          amountRaw: quote.quote.amountOut,
          depositAddress: '',
          destinationAddress,
          destinationChain: input.destination.chainName,
          token: input.destination.protocolAssetId,
          deadline: quoteDeadline(quote),
          status: 'PREPARED'
        })
      )
    ),
    dedupKey,
    createdAt,
    updatedAt: createdAt
  })
  return Object.freeze({
    ...draft,
    approvalFingerprint: await fingerprintDirectConfidentialApproval(directApprovalIntent(draft))
  })
}

export async function buildLegacyFundingPlan(
  details: PreparedFundingPlanInput & {
    preparedDeposit: NonNullable<PreparedDeposit>
    depositQuote: ConfidentialQuote
    previews: WithdrawPreviews
    signerId: string
    addressIndex: number
    requiresDeposit: boolean
    scope: FundingPlanScope
  }
): Promise<ConfidentialFundingPlan> {
  const {
    input,
    planId,
    createdAt,
    dedupKey,
    destinationAddress,
    sourceAddress,
    baseline,
    preparedDeposit,
    depositQuote,
    previews,
    signerId,
    addressIndex,
    requiresDeposit,
    scope
  } = details
  const expectedOutputRaw = previews.quotes
    .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
    .toString()
  const minimumOutputRaw = previews.quotes
    .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
    .toString()
  const approvalExpiresAt = Math.min(
    preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER,
    quoteDeadline(depositQuote),
    ...previews.quotes.map(quoteDeadline)
  )
  const approvalFingerprint = await fingerprintConfidentialValue({
    network: scope.network,
    source: input.source,
    destination: { ...input.destination, address: destinationAddress },
    signerId: signerId,
    splitSourceAmounts: previews.amounts,
    expectedOutputRaw,
    minimumOutputRaw,
    depositAddress: depositQuote.quote.depositAddress,
    depositFingerprint: preparedDeposit.payloadFingerprint,
    expiresAt: approvalExpiresAt
  })
  return Object.freeze({
    schemaVersion: 1,
    planId,
    network: scope.network,
    keyDomainId: scope.keyDomainId,
    accountId: scope.accountId,
    transactionId: `tx:confidential:${planId}`,
    phase: 'prepared',
    source: Object.freeze({ ...input.source, address: sourceAddress }),
    destination: Object.freeze({
      ...input.destination,
      address: destinationAddress
    }),
    signerId: signerId,
    addressIndex: addressIndex,
    slippageBps: input.slippageBps,
    requiresDeposit,
    confidentialBaselineRaw: baseline,
    depositQuote,
    preparedDeposit,
    approvalFingerprint,
    approvalExpiresAt,
    expectedOutputRaw,
    minimumOutputRaw,
    splitSourceAmounts: previews.amounts,
    withdraws: Object.freeze(
      previews.quotes.map((quote, sequence) =>
        Object.freeze({
          sequence,
          sourceAmountRaw: previews.amounts[sequence],
          amountRaw: quote.quote.amountOut,
          depositAddress: '',
          destinationAddress: destinationAddress,
          destinationChain: input.destination.chainName,
          token: input.destination.protocolAssetId,
          deadline: quoteDeadline(quote),
          status: 'PREPARED'
        })
      )
    ),
    dedupKey,
    createdAt,
    updatedAt: createdAt
  })
}
