import type { ChainAccountId } from '@/core/accounts/domain'
import type { AssetId, ChainId } from '@/core/chains/domain'
import {
  bindNearIntentsTransactionGraph,
  parseTransactionGraph,
  type NearIntentsGraphSegmentIds,
  type NearIntentsTransactionBinding,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionId,
  type TransactionSegmentId
} from '@/core/transactions/domain'

interface PendingTransactionReference {
  readonly transactionId: TransactionId
  readonly segmentId: TransactionSegmentId
}

interface ScopedTransactionReference extends PendingTransactionReference {
  readonly scope: TransactionAccountScope
}

export interface PreparedTransferGraphReference extends ScopedTransactionReference {
  readonly createdAt: number
  readonly chainAccountId?: ChainAccountId
  readonly nearIntents?: Readonly<{
    binding: NearIntentsTransactionBinding
    segmentIds: NearIntentsGraphSegmentIds
  }>
}

export function createPreparedTransferGraph(
  reference: PreparedTransferGraphReference,
  transfer: {
    readonly chainId: ChainId
    readonly sender: string
    readonly recipient: string
    readonly primaryAmount: { readonly assetId: AssetId; readonly amountRaw: string }
    readonly feeLimit: { readonly assetId: AssetId; readonly amountRaw: string }
    readonly networkFee?: { readonly assetId: AssetId; readonly amountRaw: string }
  }
): TransactionGraph {
  const { transactionId, segmentId, scope, createdAt, chainAccountId, nearIntents } = reference
  const { chainId, sender, recipient, primaryAmount, feeLimit, networkFee } = transfer
  const graph = parseTransactionGraph({
    root: {
      id: transactionId,
      scope,
      kind: 'transfer',
      status: 'prepared',
      segmentIds: [segmentId],
      createdAt,
      updatedAt: createdAt,
      revision: 0,
      intent: {
        schemaVersion: 1,
        direction: sender === recipient ? 'self' : 'outgoing',
        primaryAmount,
        feeLimit,
        ...(networkFee === undefined ? {} : { networkFee }),
        sender: { chainId, address: sender },
        recipient: { chainId, address: recipient }
      }
    },
    segments: [
      {
        id: segmentId,
        transactionId,
        role: 'origin',
        target: {
          kind: 'onchain',
          chainId,
          ...(chainAccountId === undefined ? {} : { chainAccountId })
        },
        status: 'prepared',
        requiredForFinality: true,
        dependsOn: [],
        evidence: { requiredConfirmations: 1 },
        createdAt,
        updatedAt: createdAt,
        revision: 0
      }
    ]
  })
  return nearIntents
    ? bindNearIntentsTransactionGraph({
        graph,
        binding: nearIntents.binding,
        segmentIds: nearIntents.segmentIds,
        now: createdAt
      })
    : graph
}
