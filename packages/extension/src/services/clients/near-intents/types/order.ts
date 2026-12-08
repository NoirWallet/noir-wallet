export type OneClickChainFamily = 'evm' | 'solana' | 'near' | 'btc' | 'zcash'

export interface OneClickViewer {
  readonly chainFamily: OneClickChainFamily
  readonly walletAddress: string
  readonly signingMode?: 'derived' | 'transparent' | 'public' | 'private'
}

export interface OneClickOrder {
  readonly depositAddress: string
  readonly depositMemo?: string
  readonly viewer?: OneClickViewer
}
