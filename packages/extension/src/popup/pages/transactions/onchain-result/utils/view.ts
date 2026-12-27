import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransactionGraph } from '@/core/transactions/domain'
import { mapTransactionGraphToActivityItem } from '@/core/activity'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { Translator } from '@/i18n'
import { buildActivityTransactionView } from '@/services/activity/activity-transaction-model'
import type { OnchainTransferActivity } from '@/services/activity/onchain-transfer-activity'
import {
  getOnchainResultAction,
  getOnchainResultTotal,
  getOnchainTransactionStatusPresentation,
  resolveVisibleTransactionStatus
} from '@/services/activity/onchain-transaction-result'
import type { OnchainTransferSubmission } from '@/services/activity/onchain-result-adapters'
import type { Network } from '@/types'

export function originChainId(graph: TransactionGraph): string | null {
  const target = graph.segments.find(
    segment => segment.role === 'origin' && segment.target.kind === 'onchain'
  )?.target
  return target?.kind === 'onchain' ? target.chainId : null
}

export function buildOnchainResultView(input: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly submission: OnchainTransferSubmission
  readonly graph: TransactionGraph
  readonly activity: OnchainTransferActivity | null
  readonly feeDecimals: number
  readonly feeSymbol: string
  readonly feeLabel?: string
  readonly showTotal: boolean
  readonly network: Network
  readonly t: Translator
}) {
  const initialStatus =
    input.submission.status === 'signed-pending-broadcast'
      ? 'signed'
      : input.submission.graph.root.status
  const status = resolveVisibleTransactionStatus(input.activity?.status ?? initialStatus)
  const reconfirming = input.activity
    ? input.activity.reconfirming === true
    : input.submission.graph.root.reconfirming === true
  const segmentEvidence = input.graph.segments[0]?.evidence
  const presentation = getOnchainTransactionStatusPresentation(
    status,
    reconfirming,
    {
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
  const amountRaw = input.graph.root.intent?.primaryAmount?.amountRaw ?? '0'
  const feeRaw =
    input.graph.root.intent?.networkFee?.amountRaw ??
    input.graph.root.intent?.feeLimit?.amountRaw ??
    '0'
  const fee = formatBaseUnitAmount(feeRaw, input.feeDecimals)
  const total = getOnchainResultTotal(
    amountRaw,
    feeRaw,
    input.asset.metadata.decimals,
    input.showTotal
  )
  const transactionHash = input.activity?.transactionHash ?? segmentEvidence?.transactionHash
  const replacementTransactionHash =
    input.activity?.replacementTransactionHash ?? segmentEvidence?.replacementTransactionHash
  const chainId = originChainId(input.graph)
  const graphItem = mapTransactionGraphToActivityItem(input.graph)
  const observedItem = {
    ...graphItem,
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
      assetMetadata: new Map(
        [...input.chain.assets, input.asset].map(entry => [entry.asset.id, entry] as const)
      ),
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
      ]),
      fallback: { fee: { value: fee, symbol: input.feeSymbol, label: input.feeLabel } }
    },
    input.t
  )
  const explorerUrl =
    transactionHash && chainId
      ? formatExplorerUrl(chainId, transactionHash, 'transaction', input.network)
      : ''
  const compactDetails = reconfirming || replacementTransactionHash !== undefined
  const resultAction = getOnchainResultAction(status, explorerUrl)

  return {
    status,
    presentation,
    activityView,
    explorerUrl,
    compactDetails,
    resultAction,
    total,
    failureCode: input.activity?.failureCode ?? input.graph.root.failure?.code
  }
}
