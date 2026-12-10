export type OneClickChainFamily = 'evm' | 'solana' | 'near' | 'btc' | 'zcash'

export interface NearIntentsViewer {
  readonly chainFamily: OneClickChainFamily
  readonly walletAddress: string
  readonly signingMode?: 'derived' | 'transparent' | 'public' | 'private'
}

export interface NearIntentsOrder {
  readonly depositAddress: string
  readonly depositMemo?: string
  readonly viewer?: NearIntentsViewer
}
