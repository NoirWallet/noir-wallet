import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransactionGraph, TransactionLifecycleStatus } from '@/core/transactions/domain'
import { isActivityTransactionHash } from '@/services/activity/activity-transaction-references'
import { mapTransactionGraphToActivityItem } from '@/core/activity'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { Translator } from '@/i18n'
import type { ActivityAssetMetadata } from '@/services/activity/activity-presentation-catalog'
import {
  buildActivityTransactionView,
  isActivityMaximumNetworkFee
} from '@/services/activity/activity-transaction-model'
import type { OnchainTransferActivity } from '@/services/activity/onchain-transfer-activity'
import {
  getOnchainResultAction,
  getOnchainResultTotal,
  getOnchainTransactionStatusPresentation
} from '@/services/activity/onchain-transaction-result'
import type { Network } from '@/types'

export function buildOnchainResultView(input: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly status: TransactionLifecycleStatus
  readonly retryEnabled: boolean
  readonly graph: TransactionGraph
  readonly activity: OnchainTransferActivity | null
  readonly assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
  readonly network: Network
  readonly t: Translator
}) {
  const { status } = input
  const reconfirming = input.activity
    ? input.activity.reconfirming === true
    : input.graph.root.reconfirming === true
  const origin = input.graph.segments.find(
    segment => segment.role === 'origin' && segment.target.kind === 'onchain'
  )
  const segmentEvidence = origin?.evidence
  const presentation = getOnchainTransactionStatusPresentation(
    status,
    reconfirming,
    {
      target: origin?.target,
      code: input.activity?.failureCode ?? input.graph.root.failure?.code,
      evidence: {
        replacementTransactionHash:
          input.activity?.replacementTransactionHash ?? segmentEvidence?.replacementTransactionHash,
        confirmations: input.activity?.confirmations ?? segmentEvidence?.confirmations,
        requiredConfirmations:
          input.activity?.requiredConfirmations ?? segmentEvidence?.requiredConfirmations
      }
    },
    input.t
  )
  const graphItem = mapTransactionGraphToActivityItem(input.graph)
  const snapshot =
    graphItem.snapshot && input.activity?.replacementFeeLimit
      ? { ...graphItem.snapshot, feeLimit: input.activity.replacementFeeLimit }
      : graphItem.snapshot
  const total = getOnchainResultTotal(snapshot, {
    id: input.asset.asset.id,
    decimals: input.asset.metadata.decimals
  })
  const transactionHash = input.activity?.transactionHash ?? segmentEvidence?.transactionHash
  const replacementTransactionHash =
    input.activity?.replacementTransactionHash ?? segmentEvidence?.replacementTransactionHash
  const chainId = origin?.target.kind === 'onchain' ? origin.target.chainId : null
  const observedItem = {
    ...graphItem,
    snapshot,
    status,
    updatedAt: input.activity?.updatedAt ?? graphItem.updatedAt,
    ...(input.activity?.failureCode ? { failureCode: input.activity.failureCode } : {}),
    ...(input.activity?.reconfirming ? { reconfirming: true as const } : {}),
    segments: graphItem.segments.map(segment =>
      segment.role === 'origin' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId &&
      input.activity
        ? {
            ...segment,
            status: input.activity.status,
            evidence: {
              ...segment.evidence,
              ...(input.activity.transactionHash
                ? { transactionHash: input.activity.transactionHash }
                : {}),
              ...(input.activity.replacementTransactionHash
                ? { replacementTransactionHash: input.activity.replacementTransactionHash }
                : {}),
              ...(input.activity.confirmations === undefined
                ? {}
                : { confirmations: input.activity.confirmations }),
              ...(input.activity.requiredConfirmations === undefined
                ? {}
                : { requiredConfirmations: input.activity.requiredConfirmations })
            }
          }
        : segment
    )
  }
  const activityView = buildActivityTransactionView(
    {
      item: observedItem,
      network: input.network,
      assetMetadata: new Map([
        ...input.assetMetadata,
        ...[...input.chain.assets, input.asset].map(entry => [entry.asset.id, entry] as const)
      ]),
      chainMetadata: new Map([
        [
          input.chain.chain.id,
          {
            displayName: input.chain.chain.displayName,
            iconAlias: resolveChainIconAlias(
              input.chain.chain.family,
              input.chain.chain.displayName,
              input.chain.chain.id
            )
          }
        ]
      ])
    },
    input.t
  )
  const explorerUrl =
    transactionHash && chainId && isActivityTransactionHash(transactionHash, chainId)
      ? formatExplorerUrl(chainId, transactionHash, 'transaction', input.network)
      : ''
  const compactDetails = reconfirming || replacementTransactionHash !== undefined
  const resultAction = getOnchainResultAction(status, explorerUrl, input.retryEnabled)

  return {
    status,
    presentation,
    activityView,
    explorerUrl,
    compactDetails,
    resultAction,
    total,
    totalLabel: input.t(
      isActivityMaximumNetworkFee(snapshot) ? 'send.maximumTotal' : 'portfolio.total'
    ),
    failureCode: input.activity?.failureCode ?? input.graph.root.failure?.code
  }
}
