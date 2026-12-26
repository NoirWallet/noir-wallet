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
