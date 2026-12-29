import { type EvmFeeSelection, parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'

export function readTransferFeeState(state: unknown): {
  readonly gasPayer: 'token' | 'station' | null
  readonly feeSelection: EvmFeeSelection | null
} {
  if (!state || typeof state !== 'object') return { gasPayer: null, feeSelection: null }
  const record = state as { gasPayer?: unknown; feeSelection?: unknown }
  const gasPayer =
    record.gasPayer === 'token' || record.gasPayer === 'station' ? record.gasPayer : null
  if (record.feeSelection === undefined) return { gasPayer, feeSelection: null }
  try {
    return { gasPayer, feeSelection: parseEvmFeeSelection(record.feeSelection) }
  } catch {
    return { gasPayer, feeSelection: null }
  }
}

export function readIncognitoTransferRoute(params: URLSearchParams): {
  readonly privateTransfer: boolean
  readonly crossChainWithdraw: boolean
  readonly privateDestination: boolean
  readonly privateFundingRequestId: string | null
  readonly balanceTransfer: boolean
  readonly destinationChain: string | null
  readonly destinationAsset: string | null
  readonly sourceAssetId: string | null
  readonly recipient: string | null
  readonly amount: string
  readonly autoReview: boolean
  readonly maximum: boolean
  readonly minimumOutputRaw: string | null
} {
  return {
    privateTransfer: params.get('privateTransfer') === '1',
    crossChainWithdraw: params.has('crossChainWithdraw'),
    privateDestination: params.get('privateDestination') === '1',
    privateFundingRequestId: params.get('privateFundingRequestId'),
    balanceTransfer: params.get('balanceTransfer') === '1',
    destinationChain: params.get('destinationChain'),
    destinationAsset: params.get('destinationAsset') ?? params.get('destination'),
    sourceAssetId: params.get('source'),
    recipient: params.get('recipient'),
    amount: params.get('amount') ?? '',
    autoReview: params.get('review') === '1',
    maximum: params.get('maximum') === '1',
    minimumOutputRaw: params.get('minimumOutputRaw')
  }
}
