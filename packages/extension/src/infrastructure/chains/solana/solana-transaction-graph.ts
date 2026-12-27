import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import type { TransactionGraph } from '@/core/transactions/domain'

import {
  createPreparedTransferGraph,
  type PreparedTransferGraphReference
} from '../pending-transaction-graph'
import type { PreparedSolanaTransfer } from './solana-transfer-preparer'

export interface CreateSolanaTransferGraphInput extends PreparedTransferGraphReference {
  readonly prepared: PreparedSolanaTransfer
  readonly assets: AssetRegistry
}

function parseCanonicalAmount(value: string, label: string): string {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error(`Invalid Solana ${label}`)
  return value
}

export function createSolanaTransferGraph(input: CreateSolanaTransferGraphInput): TransactionGraph {
  const chainId = parseChainId(input.prepared.chainId)
  if (chainId.namespace !== 'solana')
    throw new Error('Solana transfer graph requires a Solana chain')
  const amountRaw = parseCanonicalAmount(
    'kind' in input.prepared ? input.prepared.amountRaw : input.prepared.lamports,
    'amount'
  )
  const feeRaw = parseCanonicalAmount(input.prepared.feeLamports, 'fee')
  const nativeAsset = input.assets.get(`${chainId.id}/slip44:501`)
  if (
    !nativeAsset ||
    nativeAsset.asset.chainId !== chainId.id ||
    nativeAsset.asset.kind !== 'native' ||
    nativeAsset.metadata.decimals !== 9
  ) {
    throw new Error('Invalid Solana native asset definition')
  }
  const primaryAsset =
    'kind' in input.prepared ? input.assets.get(input.prepared.assetId) : nativeAsset
  if (
    !primaryAsset ||
    primaryAsset.asset.chainId !== chainId.id ||
    ('kind' in input.prepared &&
      (primaryAsset.asset.kind !== 'token' ||
        primaryAsset.asset.namespace !== 'token' ||
        primaryAsset.asset.reference !== input.prepared.mint ||
        primaryAsset.metadata.decimals !== input.prepared.decimals))
  ) {
    throw new Error('Invalid Solana transfer asset definition')
  }

  return createPreparedTransferGraph(input, {
    chainId: chainId.id,
    sender: input.prepared.sender,
    recipient: input.prepared.recipient,
    primaryAmount: { assetId: primaryAsset.asset.id, amountRaw },
    feeLimit: { assetId: nativeAsset.asset.id, amountRaw: feeRaw }
  })
}
