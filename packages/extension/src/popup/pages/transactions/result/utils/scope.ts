import { parseAccountId } from '@/core/accounts/domain'
import type { ActivityItem } from '@/core/activity'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { ConfidentialFundingPlan } from '@/core/services/confidential-funding'
import type { SwapStatus } from '@/core/services/intents-api'
import { getZcashRheaSwapProgress } from '@/core/services/swap-progress'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { isWalletSnapshotRecoveryError } from '@/lib/errors'
import { resolveZcashResultView } from '@/lib/transaction-result-model'
import {
  getTransactionRecoveryAction,
  resolveWalletSnapshotRecoveryTarget
} from '@/lib/transaction-replacement'
import { mapZcashV1TransactionToActivityItem } from '@/infrastructure/activity/zcash-v1-activity-source'
import { buildActivityPresentationCatalog } from '@/popup/services/activity-presentation-catalog'
import { buildActivityTransactionView } from '@/popup/services/activity-transaction-model'
import { resolveSwapStatusPollingProvider } from '@/popup/services/swap-page-model'
import { waitsForSwapZcashDestination } from '@/popup/services/swap-status-model'
import { buildAccountKey } from '@/store/account-data-store'
import type { TransactionResultData } from '@/store/transaction-result-store'
import type { Network, Transaction, WalletItem } from '@/types'

export function resolveResultAccountKey(data: TransactionResultData | null): string | undefined {
  return data?.type === 'swap' ? data.zcashAccountKey : data?.accountKey
}

export function resolveResultTransactionId(data: TransactionResultData | null): string | undefined {
  return data?.type === 'swap' ? data.zcashTransactionId : data?.transactionId
}

export function isResultTransactionInScope(input: {
  readonly resultAccountKey: string | undefined
  readonly resultTransactionId: string | undefined
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly currentNetwork: Network
}): boolean {
  return Boolean(
    input.resultAccountKey &&
    input.resultTransactionId &&
    input.effectiveWalletId &&
    input.effectiveAccountId &&
    input.resultAccountKey ===
      buildAccountKey(input.currentNetwork, input.effectiveWalletId, input.effectiveAccountId)
  )
}

export function buildResultActivityView(input: {
  readonly resultTransaction: Transaction | undefined
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly currentNetwork: Network
  readonly endpointSettings: ChainEndpointSettings
}) {
  const {
    resultTransaction,
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    endpointSettings
  } = input
  if (!resultTransaction || !effectiveWalletId || !effectiveAccountId) return null
  try {
    const item = mapZcashV1TransactionToActivityItem(
      resultTransaction,
      {
        keyDomainId: parseKeyDomainId(effectiveWalletId),
        accountId: parseAccountId(effectiveAccountId)
      },
      undefined,
      true
    )
    const catalog = buildActivityPresentationCatalog({
      network: currentNetwork,
      endpointSettings,
      userEvmAssets: []
    })
    return buildActivityTransactionView({
      item,
      network: currentNetwork,
      assetMetadata: catalog.assetMetadata,
      chainMetadata: catalog.chainMetadata,
      replacementHash: resultTransaction.replacedByTxHash,
      fallback: resultTransaction.fee
        ? { fee: { value: resultTransaction.fee, symbol: 'ZEC' } }
        : undefined
    })
  } catch {
    return null
  }
}

export function resolveZcashResultViewForData(
  data: TransactionResultData | null,
  resultTransaction: Transaction | undefined
) {
  return data?.type === 'zcash' ? resolveZcashResultView(data, resultTransaction) : undefined
}

export function resolveScopedOriginActivity(input: {
  readonly originActivity: ActivityItem | null
  readonly originActivityNetwork: string | null
  readonly activityTransactionId: string | undefined
  readonly currentNetwork: Network
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly data: TransactionResultData | null
}): ActivityItem | null {
  const {
    originActivity,
    originActivityNetwork,
    activityTransactionId,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    data
  } = input
  if (
    originActivity &&
    originActivityNetwork === currentNetwork &&
    originActivity.id === activityTransactionId &&
    originActivity.scope.keyDomainId === effectiveWalletId &&
    originActivity.scope.accountId === effectiveAccountId
  ) {
    return originActivity
  }
  if (
    data?.type === 'swap' &&
    data.initialActivityNetwork === currentNetwork &&
    data.initialActivity !== undefined &&
    data.initialActivity.id === activityTransactionId &&
    data.initialActivity.scope.keyDomainId === effectiveWalletId &&
    data.initialActivity.scope.accountId === effectiveAccountId &&
    data.initialActivity.snapshot?.protocol?.provider === 'rhea-cross-chain-dex'
  ) {
    return data.initialActivity
  }
  return null
}

export function resolveScopedConfidentialPlan(input: {
  readonly confidentialPlan: ConfidentialFundingPlan | null
  readonly confidentialFundingPlanId: string | undefined
  readonly scopedOriginActivity: ActivityItem | null
  readonly currentNetwork: Network
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
}): ConfidentialFundingPlan | null {
  const {
    confidentialPlan,
    confidentialFundingPlanId,
    scopedOriginActivity,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId
  } = input
  return confidentialPlan &&
    confidentialPlan.planId === confidentialFundingPlanId &&
    scopedOriginActivity &&
    confidentialPlan.transactionId === scopedOriginActivity.id &&
    confidentialPlan.network === currentNetwork &&
    confidentialPlan.keyDomainId === effectiveWalletId &&
    confidentialPlan.accountId === effectiveAccountId
    ? confidentialPlan
    : null
}

export function resolveSnapshotRecoveryTarget(input: {
  readonly data: TransactionResultData | null
  readonly resultStep: string
  readonly resultAccountKey: string | undefined
  readonly resultTransactionId: string | undefined
  readonly resultTransaction: Transaction | undefined
  readonly wallets: readonly WalletItem[]
  readonly currentNetwork: Network
}) {
  const { data, resultStep } = input
  return data?.type === 'zcash' &&
    resultStep === 'failed' &&
    isWalletSnapshotRecoveryError(data.error)
    ? resolveWalletSnapshotRecoveryTarget(
        input.resultAccountKey,
        input.resultTransactionId,
        input.resultTransaction,
        input.wallets,
        input.currentNetwork
      )
    : null
}

export function resolveSwapProgress(input: {
  readonly data: TransactionResultData | null
  readonly resultTransaction: Transaction | undefined
}) {
  const { data, resultTransaction } = input
  const swapZcashTransaction = data?.type === 'swap' ? resultTransaction : undefined
  const swapDepositAddress = data?.type === 'swap' ? data.depositAddress : undefined
  const rheaQuoteHandle = data?.type === 'swap' ? data.rheaQuoteHandle : undefined
  const reportedStatus = data?.type === 'swap' ? data.status : null
  const zcashRheaProgress = getZcashRheaSwapProgress(
    swapZcashTransaction,
    rheaQuoteHandle,
    reportedStatus
  )
  const swapStatus: SwapStatus | null = zcashRheaProgress ?? reportedStatus
  const providerSettlesDestination = Boolean(
    zcashRheaProgress &&
    swapZcashTransaction?.fromType === 'transparent' &&
    swapZcashTransaction.quoteBinding?.userAction === 'transfer'
  )
  const nativeIntentsInternalDestination =
    data?.type === 'swap' && data.nativeIntentsInternalDestination === true
  const nativeIntentsQuoteHandle =
    nativeIntentsInternalDestination && data.type === 'swap'
      ? data.nativeIntentsQuoteHandle
      : undefined
  const waitsForZcashDestination =
    data?.type === 'swap' &&
    waitsForSwapZcashDestination(
      swapStatus,
      data.destinationChain,
      nativeIntentsInternalDestination,
      providerSettlesDestination
    )
  const destinationZcashTxHash =
    waitsForZcashDestination && swapStatus?.swapDetails?.destinationChainTxHashes?.length
      ? swapStatus.swapDetails.destinationChainTxHashes[0].hash
      : undefined
  const swapStatusPollingProvider = resolveSwapStatusPollingProvider({
    depositAddress: swapDepositAddress,
    rheaQuoteHandle
  })

  return {
    swapZcashTransaction,
    activityTransactionId: data?.type === 'swap' ? data.activityTransactionId : undefined,
    confidentialFundingPlanId: data?.type === 'swap' ? data.confidentialFunding?.planId : undefined,
    sourceExecutionMode: data?.type === 'swap' ? (data.sourceExecutionMode ?? 'main') : 'main',
    swapDepositAddress,
    rheaQuoteHandle,
    reportedStatus,
    zcashRheaProgress,
    swapStatus,
    providerSettlesDestination,
    nativeIntentsInternalDestination,
    nativeIntentsQuoteHandle,
    waitsForZcashDestination,
    destinationZcashTxHash,
    swapStatusPollingProvider,
    recoveryAction: getTransactionRecoveryAction(resultTransaction)
  }
}
